import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAuthenticatedDevelopmentRelay } from '../../apps/relay/src/authenticated.ts';
import { AuthenticatedRelayClient, RelayRoutingIdentity } from '../../packages/relay-client/src/client.ts';

const serverToken = 'e'.repeat(64);
const adminUser = 'admin@tokenfly.dev';
const adminPass = 'CorrectHorseBatteryStaple123!';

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
  assert.match(await home.text(), /TokenFly Relay/);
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
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: adminUser, password: adminPass }),
  });
  assert.equal(loginRes.status, 200);
  const loginBody = await loginRes.json() as { token: string; account: { id: string; role: string } };
  assert.equal(loginBody.account.role, 'admin');
  const setCookie = loginRes.headers.get('set-cookie') ?? '';
  assert.match(setCookie, /tokenfly_session=/);
  assert.match(setCookie, /HttpOnly/i);
  const adminBearer = `Bearer ${loginBody.token}`;

  // Cannot delete active self or disable sole active admin.
  const disableSoleAdmin = await fetch(`${root}/api/v1/admin/accounts/${loginBody.account.id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', authorization: adminBearer },
    body: JSON.stringify({ disabled: true }),
  });
  assert.equal(disableSoleAdmin.status, 400);

  // Admin creates a standard user account.
  const alicePass = 'AliceSecurePassword123!';
  const createAlice = await fetch(`${root}/api/v1/admin/accounts`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: adminBearer },
    body: JSON.stringify({ username: 'alice', displayName: 'Alice Dev', password: alicePass, role: 'user' }),
  });
  assert.equal(createAlice.status, 201);
  const aliceId = ((await createAlice.json()) as { account: { id: string; role: string } }).account.id;

  // Verify plaintext password is never written to SQLite.
  const dbBytes = await readFile(join(dir, 'relay.sqlite'));
  assert.equal(dbBytes.includes(Buffer.from(adminPass)), false);
  assert.equal(dbBytes.includes(Buffer.from(alicePass)), false);

  // Alice logs in and is blocked from admin routes (403).
  const aliceLogin = await fetch(`${root}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'alice', password: alicePass }),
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

  const adminEndpoints = await (await fetch(`${root}/api/v1/admin/endpoints`, { headers: { authorization: adminBearer } })).json() as { items: Array<{ id: string; online: boolean }> };
  assert.equal(adminEndpoints.items.find((e) => e.id === aliceDaemon.endpointId)?.online, true);

  const wsClosed = once(daemonWs, 'close');
  const disableAlice = await fetch(`${root}/api/v1/admin/accounts/${aliceId}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', authorization: adminBearer },
    body: JSON.stringify({ disabled: true }),
  });
  assert.equal(disableAlice.status, 200);
  await wsClosed;

  await assert.rejects(() => phoneClient.connect(room, 'b'), /401/);

  // Admin can delete Alice permanently.
  const delAlice = await fetch(`${root}/api/v1/admin/accounts/${aliceId}`, {
    method: 'DELETE',
    headers: { authorization: adminBearer },
  });
  assert.equal(delAlice.status, 200);
  const listAfter = await (await fetch(`${root}/api/v1/admin/accounts`, { headers: { authorization: adminBearer } })).json() as { items: Array<{ id: string }> };
  assert.equal(listAfter.items.length, 1);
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
