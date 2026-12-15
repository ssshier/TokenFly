import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { get as httpGet } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createAuthenticatedDevelopmentRelay } from '../../apps/relay/src/authenticated.ts';
import { DEFAULT_RELAY_ADMIN_EMAIL, RelayIdentityStore } from '../../apps/relay/src/identity-store.ts';
import { AuthenticatedRelayClient, RelayRoutingIdentity } from '../../packages/relay-client/src/client.ts';

const serverToken = 'e'.repeat(64);
const adminUser = 'admin@tokenfly.dev';
const adminPass = 'CorrectHorseBatteryStaple123!';
const aliceEmail = 'alice+relay@example.com';

async function startServer(t: import('node:test').TestContext, dataDir?: string) {
  const relay = createAuthenticatedDevelopmentRelay({
    adminToken: serverToken,
    adminAccount: { username: adminUser, password: adminPass, displayName: '主管理员' },
    dataDir,
  });
  relay.server.listen(0, '127.0.0.1');
  await once(relay.server, 'listening');
  t.after(() => relay.close());
  const addr = relay.server.address();
  assert.ok(addr && typeof addr !== 'string');
  return { relay, root: `http://127.0.0.1:${addr.port}` };
}

test('admin bootstraps, manages accounts, enforces RBAC, enrollment tokens, and cascading revocation', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'tokenfly-relay-admin-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { relay, root } = await startServer(t, dir);

  // Web console served with strict CSP (no unsafe-inline).
  const home = await fetch(`${root}/`);
  assert.equal(home.status, 200);
  const csp = home.headers.get('content-security-policy') ?? '';
  assert.match(csp, /script-src 'self'/);
  assert.equal(csp.includes('unsafe-inline'), false);
  const consoleHtml = await home.text();
  assert.match(consoleHtml, /TokenFly Relay/);
  assert.match(consoleHtml, /href="\/app\.css"/);
  assert.match(consoleHtml, /src="\/app\.js"/);
  const navigationStatus = await new Promise<number | undefined>((resolve, reject) => {
    const request = httpGet(`${root}/`, { headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' } }, (response) => { response.resume(); resolve(response.statusCode); });
    request.on('error', reject);
  });
  assert.equal(navigationStatus, 200);
  assert.equal((await fetch(`${root}/api/v1/auth/me`, { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
  assert.equal((await fetch(`${root}/app.js`)).status, 200);
  assert.equal((await fetch(`${root}/app.css`)).status, 200);

  // Wrong password rejected; correct admin login returns cookie + bearer token.
  const badLogin = await fetch(`${root}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: adminUser, password: 'wrong-password' }),
  });
  assert.equal(badLogin.status, 401);

  const loginRes = await fetch(`${root}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: root },
    body: JSON.stringify({ username: adminUser, password: adminPass }),
  });
  assert.equal(loginRes.status, 200);
  const loginBody = await loginRes.json() as { token: string; account: { id: string; role: string } };
  assert.equal(loginBody.account.role, 'admin');
  const setCookie = loginRes.headers.get('set-cookie') ?? '';
  assert.match(setCookie, /tokenfly_session=/);
  assert.match(setCookie, /HttpOnly/i);
  const adminBearer = `Bearer ${loginBody.token}`;
  const foreignOrigin = await fetch(`${root}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://elsewhere.example' },
    body: JSON.stringify({ username: adminUser, password: adminPass }),
  });
  assert.equal(foreignOrigin.status, 403);

  // Cannot delete active self or disable sole active admin.
  const disableSoleAdmin = await fetch(`${root}/api/v1/admin/accounts/${loginBody.account.id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', authorization: adminBearer },
    body: JSON.stringify({ disabled: true }),
  });
  assert.equal(disableSoleAdmin.status, 400);

  // Admin creates a standard user account.
  const alicePass = 'AliceSecurePassword123!';
  for (const username of ['alice', 'alice@example', 'alice@@example.com', 'alice..test@example.com', 'alice@-example.com']) {
    const invalidEmail = await fetch(`${root}/api/v1/admin/accounts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: adminBearer },
      body: JSON.stringify({ username, password: alicePass }),
    });
    assert.equal(invalidEmail.status, 400);
    assert.deepEqual(await invalidEmail.json(), { error: 'Invalid email address' });
  }
  const createAlice = await fetch(`${root}/api/v1/admin/accounts`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: adminBearer },
    body: JSON.stringify({ username: ` ${aliceEmail.toUpperCase()} `, displayName: 'Alice Dev', password: alicePass, role: 'user' }),
  });
  assert.equal(createAlice.status, 201);
  const createdAlice = (await createAlice.json()) as { account: { id: string; username: string } };
  assert.equal(createdAlice.account.username, aliceEmail);
  const aliceId = createdAlice.account.id;
  const duplicateEmail = await fetch(`${root}/api/v1/admin/accounts`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: adminBearer },
    body: JSON.stringify({ username: aliceEmail, password: alicePass }),
  });
  assert.equal(duplicateEmail.status, 400);

  // Verify plaintext password is never written to SQLite.
  const dbBytes = await readFile(join(dir, 'relay.sqlite'));
  assert.equal(dbBytes.includes(Buffer.from(adminPass)), false);
  assert.equal(dbBytes.includes(Buffer.from(alicePass)), false);

  // Alice logs in and is blocked from admin routes (403).
  const aliceLogin = await fetch(`${root}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: aliceEmail.toUpperCase(), password: alicePass }),
  });
  assert.equal(aliceLogin.status, 200);
  const aliceToken = ((await aliceLogin.json()) as { token: string }).token;
  const aliceBearer = `Bearer ${aliceToken}`;

  const forbidden = await fetch(`${root}/api/v1/admin/accounts`, {
    headers: { authorization: aliceBearer },
  });
  assert.equal(forbidden.status, 403);

  // Admin registers an admin-owned endpoint; Alice creates an enrollment token (maxUses = 2) for her Daemon & Phone.
  const adminEndpoint = RelayRoutingIdentity.temporary();
  await new AuthenticatedRelayClient(root, relay.relayId, adminEndpoint).register(loginBody.token);

  const mintRes = await fetch(`${root}/api/v1/account/enrollment-tokens`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: aliceBearer },
    body: JSON.stringify({ maxUses: 2 }),
  });
  assert.equal(mintRes.status, 201);
  const { token: enrollToken } = await mintRes.json() as { token: string; remainingUses: number };
  assert.match(enrollToken, /^[0-9a-f]{64}$/);

  const aliceDaemon = RelayRoutingIdentity.temporary();
  const alicePhone = RelayRoutingIdentity.temporary();
  const daemonClient = new AuthenticatedRelayClient(root, relay.relayId, aliceDaemon);
  const phoneClient = new AuthenticatedRelayClient(root, relay.relayId, alicePhone);
  await daemonClient.register(enrollToken);
  await phoneClient.register(enrollToken);

  // Enrollment token is exhausted after 2 uses.
  const thirdDevice = RelayRoutingIdentity.temporary();
  await assert.rejects(() => new AuthenticatedRelayClient(root, relay.relayId, thirdDevice).register(enrollToken), /401/);

  // Alice sees only her 2 endpoints and cannot revoke admin's endpoint.
  const aliceEndpoints = await (await fetch(`${root}/api/v1/account/endpoints`, { headers: { authorization: aliceBearer } })).json() as { items: Array<{ id: string }> };
  assert.equal(aliceEndpoints.items.length, 2);
  const crossRevoke = await fetch(`${root}/api/v1/account/endpoints/${adminEndpoint.endpointId}/revoke`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: aliceBearer },
    body: '{}',
  });
  assert.equal(crossRevoke.status, 403);

  // Connect Alice's live WS room, confirm online status in admin view, then verify disabling Alice kills her WS & rejects reconnects.
  const room = 'f'.repeat(32);
  const daemonWs = await daemonClient.connect(room, 'a');
  daemonWs.on('error', () => {});
  await once(daemonWs, 'open');

  const adminEndpoints = await (await fetch(`${root}/api/v1/admin/endpoints`, { headers: { authorization: adminBearer } })).json() as { items: Array<{ id: string; online: boolean }>; activeRooms: number };
  assert.equal(adminEndpoints.items.find((e) => e.id === aliceDaemon.endpointId)?.online, true);
  assert.equal(adminEndpoints.activeRooms, 1);

  const wsClosed = once(daemonWs, 'close');
  const disableAlice = await fetch(`${root}/api/v1/admin/accounts/${aliceId}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', authorization: adminBearer },
    body: JSON.stringify({ disabled: true }),
  });
  assert.equal(disableAlice.status, 200);
  await wsClosed;

  const disabledWs = await phoneClient.connect(room, 'b');
  disabledWs.on('error', () => {});
  const [, disabledRes] = await once(disabledWs, 'unexpected-response') as [unknown, { statusCode: number }];
  disabledWs.terminate();
  assert.equal(disabledRes.statusCode, 401);

  // Admin can delete Alice permanently.
  const delAlice = await fetch(`${root}/api/v1/admin/accounts/${aliceId}`, {
    method: 'DELETE',
    headers: { authorization: adminBearer },
  });
  assert.equal(delAlice.status, 200);
  const listAfter = await (await fetch(`${root}/api/v1/admin/accounts`, { headers: { authorization: adminBearer } })).json() as { items: Array<{ id: string }> };
  assert.equal(listAfter.items.length, 1);
});

test('VPS restart preserves a replacement admin and does not recreate a deleted bootstrap account', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'tokenfly-relay-admin-restart-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const initial = new RelayIdentityStore(directory);
  const original = initial.ensureAdminAccount(adminUser, adminPass);
  const replacement = initial.createAccount({ username: aliceEmail, password: adminPass, role: 'admin' });
  initial.updateAccount(original.id, { role: 'user' });
  initial.close();

  const restarted = new RelayIdentityStore(directory);
  t.after(() => restarted.close());
  assert.equal(restarted.ensureAdminAccount(adminUser, 'changed-password').id, replacement.id);
  assert.equal(restarted.authenticateAccount(adminUser, adminPass)?.role, 'user');
  restarted.deleteAccount(original.id, replacement.id);
  assert.equal(restarted.ensureAdminAccount(adminUser, adminPass).id, replacement.id);
  assert.equal(restarted.getAccountByUsername(adminUser), undefined);
});

test('upgrading the legacy default admin preserves its password, session and device ownership', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'tokenfly-relay-admin-email-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const initial = new RelayIdentityStore(directory);
  const legacyAdmin = initial.ensureAdminAccount(DEFAULT_RELAY_ADMIN_EMAIL, adminPass);
  const legacyMember = initial.createAccount({ username: aliceEmail, password: adminPass });
  const token = initial.createSession(legacyAdmin.id).token;
  const device = RelayRoutingIdentity.temporary();
  initial.register(device.endpointId, Buffer.from(device.publicKey, 'hex'), { accountId: legacyAdmin.id });
  const relayId = initial.relayId;
  initial.close();

  const database = new DatabaseSync(join(directory, 'relay.sqlite'));
  const rename = database.prepare('UPDATE accounts SET username = ? WHERE id = ?');
  rename.run('admin', legacyAdmin.id);
  rename.run('alice', legacyMember.id);
  database.close();

  const upgraded = new RelayIdentityStore(directory);
  t.after(() => upgraded.close());
  const migrated = upgraded.ensureAdminAccount(DEFAULT_RELAY_ADMIN_EMAIL, 'different-bootstrap-password');
  assert.equal(migrated.id, legacyAdmin.id);
  assert.equal(upgraded.relayId, relayId);
  assert.equal(upgraded.authenticateAccount(DEFAULT_RELAY_ADMIN_EMAIL, adminPass)?.id, legacyAdmin.id);
  assert.equal(upgraded.authenticateAccount('admin', adminPass), undefined);
  assert.equal(upgraded.authenticateSession(token)?.account.username, DEFAULT_RELAY_ADMIN_EMAIL);
  assert.equal(upgraded.get(device.endpointId)?.accountId, legacyAdmin.id);
  assert.equal(upgraded.authenticateAccount('alice', adminPass)?.id, legacyMember.id);
  assert.equal(upgraded.ensureAdminAccount(DEFAULT_RELAY_ADMIN_EMAIL, adminPass).id, legacyAdmin.id);
  assert.equal(upgraded.listAccounts().length, 2);
});

test('upgrading a version 3 relay preserves accounts, sessions and registered endpoints', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'tokenfly-relay-v3-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const initial = new RelayIdentityStore(directory);
  const admin = initial.ensureAdminAccount(adminUser, adminPass);
  const member = initial.createAccount({ username: aliceEmail, password: adminPass });
  const token = initial.createSession(member.id).token;
  const device = RelayRoutingIdentity.temporary();
  initial.register(device.endpointId, Buffer.from(device.publicKey, 'hex'), { accountId: member.id, label: 'Existing phone' });
  const relayId = initial.relayId;
  initial.close();

  // Recreate the previous production schema, which had no device metadata columns.
  const database = new DatabaseSync(join(directory, 'relay.sqlite'));
  database.exec('ALTER TABLE endpoints DROP COLUMN device_id; ALTER TABLE endpoints DROP COLUMN device_role; PRAGMA user_version=3;');
  database.close();

  const upgraded = new RelayIdentityStore(directory);
  t.after(() => upgraded.close());
  assert.equal(upgraded.relayId, relayId);
  assert.equal(upgraded.authenticateAccount(adminUser, adminPass)?.id, admin.id);
  assert.equal(upgraded.authenticateSession(token)?.account.id, member.id);
  const existing = upgraded.get(device.endpointId);
  assert.equal(existing?.accountId, member.id);
  assert.equal(existing?.label, 'Existing phone');
  assert.equal(existing?.publicKey.toString('hex'), device.publicKey);
  assert.equal(existing?.deviceId, '');
  assert.equal(existing?.deviceRole, '');
  upgraded.register(device.endpointId, Buffer.from(device.publicKey, 'hex'), {
    accountId: member.id, deviceId: 'f'.repeat(32), deviceRole: 'client', label: 'Updated phone',
  });
  assert.equal(upgraded.get(device.endpointId)?.deviceId, 'f'.repeat(32));
  assert.equal(upgraded.get(device.endpointId)?.deviceRole, 'client');
});

test('login endpoint rate-limits brute force attempts cleanly', async (t) => {
  const { root } = await startServer(t);
  for (let i = 0; i < 20; i += 1) {
    const res = await fetch(`${root}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: adminUser, password: 'bad-password-guess' }),
    });
    assert.equal(res.status, 401);
  }
  const limited = await fetch(`${root}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: adminUser, password: adminPass }),
  });
  assert.equal(limited.status, 429);
});

test('supports endpoint deletion, revoked cleanup, enrollment token management, ICE reset, and maintenance cleanup', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'tokenfly-relay-delete-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { relay, root } = await startServer(t, dir);

  const login = async (username: string, password: string) => {
    const res = await fetch(`${root}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    assert.equal(res.status, 200);
    return (await res.json() as { token: string }).token;
  };

  const adminToken = await login(adminUser, adminPass);
  const adminHeaders = { authorization: `Bearer ${adminToken}`, 'content-type': 'application/json' };
  const memberPass = 'MemberPassword!987654';
  const createAcc = await fetch(`${root}/api/v1/admin/accounts`, {
    method: 'POST',
    headers: adminHeaders,
    body: JSON.stringify({ username: aliceEmail, password: memberPass, role: 'user' }),
  });
  assert.equal(createAcc.status, 201);
  const { account: aliceAcc } = await createAcc.json() as { account: { id: string } };
  const aliceToken = await login(aliceEmail, memberPass);
  const aliceHeaders = { authorization: `Bearer ${aliceToken}`, 'content-type': 'application/json' };

  // Enrollment token create -> list -> delete + block registration
  const tokCreate = await fetch(`${root}/api/v1/account/enrollment-tokens`, {
    method: 'POST',
    headers: aliceHeaders,
    body: JSON.stringify({ maxUses: 2, ttlMs: 120_000 }),
  });
  assert.equal(tokCreate.status, 201);
  const tokIssued = await tokCreate.json() as { token: string; tokenId: string };
  const tokList1 = await (await fetch(`${root}/api/v1/account/enrollment-tokens`, { headers: aliceHeaders })).json() as {
    items: Array<{ tokenId: string; remainingUses: number }>;
  };
  assert.equal(tokList1.items.length, 1);
  assert.equal(tokList1.items[0].tokenId, tokIssued.tokenId);

  // Admin (different user) cannot delete Alice's account-scoped enrollment token via /account endpoint
  const wrongOwnerDel = await fetch(`${root}/api/v1/account/enrollment-tokens/${tokIssued.tokenId}`, {
    method: 'DELETE',
    headers: adminHeaders,
  });
  assert.equal(wrongOwnerDel.status, 403);

  const delTok = await fetch(`${root}/api/v1/account/enrollment-tokens/${tokIssued.tokenId}`, {
    method: 'DELETE',
    headers: aliceHeaders,
  });
  assert.equal(delTok.status, 200);
  const tokList2 = await (await fetch(`${root}/api/v1/account/enrollment-tokens`, { headers: aliceHeaders })).json() as {
    items: Array<{ tokenId: string }>;
  };
  assert.equal(tokList2.items.length, 0);
  const unauthEp = RelayRoutingIdentity.temporary();
  await assert.rejects(() => new AuthenticatedRelayClient(root, relay.relayId, unauthEp).register(tokIssued.token), /401/);

  // Register two endpoints for Alice and one for Admin
  const aliceEp1 = RelayRoutingIdentity.temporary();
  const aliceEp2 = RelayRoutingIdentity.temporary();
  const adminEp1 = RelayRoutingIdentity.temporary();
  const aliceClient2 = new AuthenticatedRelayClient(root, relay.relayId, aliceEp2);
  await new AuthenticatedRelayClient(root, relay.relayId, aliceEp1).register(aliceToken, 'Alice 1');
  await aliceClient2.register(aliceToken, 'Alice 2');
  await new AuthenticatedRelayClient(root, relay.relayId, adminEp1).register(adminToken, 'Admin 1');

  // Open live WS for aliceEp2 to verify active deletion disconnects & rejects reconnect
  const liveWs = await aliceClient2.connect('c'.repeat(32), 'a');
  liveWs.on('error', () => {});
  const closedPromise = once(liveWs, 'close');

  // Revoke aliceEp1 then clear-revoked for Alice -> only aliceEp1 deleted
  assert.equal((await fetch(`${root}/api/v1/account/endpoints/${aliceEp1.endpointId}/revoke`, {
    method: 'POST', headers: aliceHeaders, body: '{}',
  })).status, 200);
  const aliceCleared = await (await fetch(`${root}/api/v1/account/endpoints/clear-revoked`, {
    method: 'POST', headers: aliceHeaders, body: '{}',
  })).json() as { deletedCount: number };
  assert.equal(aliceCleared.deletedCount, 1);
  const aliceListAfterClear = await (await fetch(`${root}/api/v1/account/endpoints`, { headers: aliceHeaders })).json() as {
    items: Array<{ id: string }>;
  };
  assert.deepEqual(aliceListAfterClear.items.map((e) => e.id), [aliceEp2.endpointId]);

  // Alice cannot delete Admin's endpoint via /account/endpoints
  assert.equal((await fetch(`${root}/api/v1/account/endpoints/${adminEp1.endpointId}`, {
    method: 'DELETE', headers: aliceHeaders,
  })).status, 403);

  // Alice deletes active aliceEp2 -> terminates WS & removes endpoint permanently
  assert.equal((await fetch(`${root}/api/v1/account/endpoints/${aliceEp2.endpointId}`, {
    method: 'DELETE', headers: aliceHeaders,
  })).status, 200);
  await closedPromise;
  const rejectedWs = await aliceClient2.connect('c'.repeat(32), 'a');
  const [wsErr] = await once(rejectedWs, 'error');
  assert.match(String(wsErr), /401|Unexpected server response/i);
  await assert.rejects(() => aliceClient2.connect('c'.repeat(32), 'a', { useLegacyChallenge: true }), /401/);
  const aliceListAfterDel = await (await fetch(`${root}/api/v1/account/endpoints`, { headers: aliceHeaders })).json() as {
    items: Array<{ id: string }>;
  };
  assert.equal(aliceListAfterDel.items.length, 0);

  // Admin revokes adminEp1 and clears all revoked across site
  assert.equal((await fetch(`${root}/api/v1/admin/endpoints/${adminEp1.endpointId}/revoke`, {
    method: 'POST', headers: adminHeaders, body: '{}',
  })).status, 200);
  const adminCleared = await (await fetch(`${root}/api/v1/admin/endpoints/clear-revoked`, {
    method: 'POST', headers: adminHeaders, body: '{}',
  })).json() as { deletedCount: number };
  assert.equal(adminCleared.deletedCount, 1);
  const adminListAfterClear = await (await fetch(`${root}/api/v1/admin/endpoints`, { headers: adminHeaders })).json() as {
    items: Array<{ id: string }>;
  };
  assert.equal(adminListAfterClear.items.length, 0);

  // ICE config set & delete reset
  assert.equal((await fetch(`${root}/api/v1/admin/ice-config`, {
    method: 'PUT',
    headers: adminHeaders,
    body: JSON.stringify({
      stunUrls: ['stun:custom.example.com:3478'],
      enableDefaultStun: false,
      turn: { mode: 'static', urls: ['turn:turn.example.com:3478'], username: 'u', credential: 'p' },
    }),
  })).status, 200);
  const iceDeleted = await (await fetch(`${root}/api/v1/admin/ice-config`, {
    method: 'DELETE', headers: adminHeaders,
  })).json() as { deleted: boolean; config: { stunUrls: string[]; turn: { mode: string } } };
  assert.equal(iceDeleted.deleted, true);
  assert.equal(iceDeleted.config.turn.mode, 'none');
  const iceAfterReset = await (await fetch(`${root}/api/v1/admin/ice-config`, { headers: adminHeaders })).json() as {
    config: { stunUrls: string[]; turn: { mode: string } };
  };
  assert.equal(iceAfterReset.config.turn.mode, 'none');

  // Maintenance cleanup HTTP endpoint returns structured removal counters
  const cleanupRes = await (await fetch(`${root}/api/v1/admin/maintenance/cleanup`, {
    method: 'POST', headers: adminHeaders, body: '{}',
  })).json() as { cleaned: { sessionsRemoved: number; enrollmentTokensRemoved: number; replayNoncesRemoved: number } };
  assert.equal(typeof cleanupRes.cleaned.sessionsRemoved, 'number');
  assert.equal(typeof cleanupRes.cleaned.enrollmentTokensRemoved, 'number');
  assert.equal(typeof cleanupRes.cleaned.replayNoncesRemoved, 'number');

  // Verify RelayIdentityStore.cleanupExpiredData removes expired sessions, enrollment tokens, and replay nonces
  await relay.close();
  const db = new DatabaseSync(join(dir, 'relay.sqlite'));
  db.prepare('INSERT INTO account_sessions(token_hash, account_id, expires_at) VALUES (?, ?, ?)').run('expired_sess_hash', aliceAcc.id, Date.now() - 10_000);
  db.prepare('INSERT INTO enrollment_tokens(token_hash, token_id, account_id, remaining_uses, expires_at) VALUES (?, ?, ?, ?, ?)').run('expired_tok_hash', '1'.repeat(16), aliceAcc.id, 1, Date.now() - 10_000);
  db.prepare('INSERT INTO replay_nonces(cache_key, expires_at) VALUES (?, ?)').run('ep:expired_nonce', Date.now() - 10_000);
  db.close();

  const storeCheck = new RelayIdentityStore(dir);
  t.after(() => storeCheck.close());
  const cleaned = storeCheck.cleanupExpiredData();
  assert.ok(cleaned.sessionsRemoved >= 1);
  assert.ok(cleaned.enrollmentTokensRemoved >= 1);
  assert.ok(cleaned.replayNoncesRemoved >= 1);
});
