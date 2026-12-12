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
