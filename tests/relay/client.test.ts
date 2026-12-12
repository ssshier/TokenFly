import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createAuthenticatedDevelopmentRelay } from '../../apps/relay/src/authenticated.ts';
import { AuthenticatedDevelopmentRelayClient, AuthenticatedRelayClient, RelayRoutingIdentity } from '../../packages/relay-client/src/client.ts';

test('relay clients pin the relay identity and authenticate an opaque two-endpoint exchange', async (t) => {
  const token = 'b'.repeat(64);
  const relay = createAuthenticatedDevelopmentRelay({ adminToken: token });
  relay.server.listen(0, '127.0.0.1');
  await once(relay.server, 'listening');
  t.after(() => relay.close());
  const address = relay.server.address();
  assert.ok(address && typeof address !== 'string');
  const root = `http://127.0.0.1:${address.port}`;
  const a = RelayRoutingIdentity.temporary();
  const b = RelayRoutingIdentity.temporary();
  const badPin = relay.relayId === '0'.repeat(32) ? '1'.repeat(32) : '0'.repeat(32);
  const untrusted = new AuthenticatedDevelopmentRelayClient(root, badPin, a);
  await assert.rejects(untrusted.register(token), /identity does not match/);
  const aClient = new AuthenticatedDevelopmentRelayClient(root, relay.relayId, a);
  const bClient = new AuthenticatedDevelopmentRelayClient(root, relay.relayId, b);
  const unregisteredWs = await aClient.connect('a'.repeat(32), 'a');
  unregisteredWs.on('error', () => {});
  const [, unregisteredRes] = await once(unregisteredWs, 'unexpected-response') as [unknown, { statusCode: number }];
  unregisteredWs.terminate();
  assert.equal(unregisteredRes.statusCode, 401);
  await assert.rejects(aClient.connect('a'.repeat(32), 'a', { useLegacyChallenge: true }), /401/);
  await aClient.register(token);
  await bClient.register(token);
  await aClient.register(token); // Re-registration with the same key is idempotent.
  const aSocket = await aClient.connect('a'.repeat(32), 'a');
  aSocket.on('error', () => {});
  const aReady = once(aSocket, 'message');
  await once(aSocket, 'open');
  const bSocket = await bClient.connect('a'.repeat(32), 'b');
  bSocket.on('error', () => {});
  const bReady = once(bSocket, 'message');
  await once(bSocket, 'open');
  assert.equal(JSON.parse(String((await aReady)[0])).type, 'peer-online');
  assert.equal(JSON.parse(String((await bReady)[0])).type, 'peer-online');
  const incoming = once(bSocket, 'message');
  const frame = Buffer.from([1, 2, 3, 255]);
  aSocket.send(frame);
  assert.deepEqual((await incoming)[0], frame);
  aSocket.close();
  bSocket.close();
});

test('the development client rejects external URLs, wrong key types and oversized responses', async (t) => {
  const identity = RelayRoutingIdentity.temporary();
  assert.throws(() => new AuthenticatedDevelopmentRelayClient('https://example.com', 'a'.repeat(32), identity), /loopback/);
  assert.throws(() => new RelayRoutingIdentity('a'.repeat(32), generateKeyPairSync('ed25519').privateKey), /P-256/);
  const server = createServer((_request, response) => response.end('x'.repeat(9_000)));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const client = new AuthenticatedDevelopmentRelayClient(`http://127.0.0.1:${address.port}`, 'a'.repeat(32), identity);
  await assert.rejects(client.register('b'.repeat(64)), /response too large/);
});

test('relay login refuses redirects, bounds responses and redacts reflected passwords', async (t) => {
  let mode: 'redirect' | 'oversized' | 'reflected' = 'redirect';
  let redirectedRequests = 0;
  const password = 'fixture-password';
  const server = createServer((request, response) => {
    if (request.url !== '/api/v1/auth/login') { redirectedRequests++; response.end('{}'); return; }
    if (mode === 'redirect') response.writeHead(307, { location: '/redirected' }).end();
    else if (mode === 'oversized') response.end('x'.repeat(9_000));
    else response.writeHead(401, { 'content-type': 'application/json' }).end(JSON.stringify({ error: `Rejected ${password}` }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const root = `http://127.0.0.1:${address.port}`;
  await assert.rejects(() => AuthenticatedRelayClient.login(root, 'alice', password));
  assert.equal(redirectedRequests, 0);
  mode = 'oversized';
  await assert.rejects(() => AuthenticatedRelayClient.login(root, 'alice', password), /response too large/);
  mode = 'reflected';
  await assert.rejects(() => AuthenticatedRelayClient.login(root, 'alice', password), (error: Error) => !error.message.includes(password) && error.message.includes('[redacted]'));
});
