import test from 'node:test';
import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import { generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { connectionProof, createAuthenticatedDevelopmentRelay, registrationProof, SERVER_SHUTDOWN_CLOSE_CODE } from '../../apps/relay/src/authenticated.ts';
import { RelayIdentityStore } from '../../apps/relay/src/identity-store.ts';
import { DatabaseSync } from 'node:sqlite';

type Identity = { id: string; publicKey: string; privateKey: KeyObject };
type Challenge = { relayId: string; challengeId: string; nonce: string; expiresInMs: number };
type Role = 'a' | 'b';
const token = 'b'.repeat(64);
const room = 'c'.repeat(32);

function identity(): Identity {
  const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const der = pair.publicKey.export({ format: 'der', type: 'spki' });
  return { id: randomBytes(16).toString('hex'), publicKey: der.subarray(-65).toString('hex'), privateKey: pair.privateKey };
}

function signature(key: KeyObject, message: Buffer): string { return sign('sha256', message, key).toString('hex'); }

async function post(root: string, path: string, body: Record<string, unknown>, admin = false): Promise<Response> {
  return fetch(root + path, { method: 'POST', headers: { 'content-type': 'application/json', ...(admin ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
}

async function registration(root: string, device: Identity, signingKey = device.privateKey): Promise<Response> {
  const response = await post(root, '/v1/registrations/challenge', { endpointId: device.id, publicKey: device.publicKey }, true);
  assert.equal(response.status, 200);
  const challenge = await response.json() as Challenge;
  return post(root, '/v1/registrations/complete', {
    challengeId: challenge.challengeId,
    signature: signature(signingKey, registrationProof(challenge.relayId, device.id, device.publicKey, challenge.challengeId, challenge.nonce)),
  }, true);
}

async function connectionChallenge(root: string, device: Identity, role: Role, roomId = room): Promise<Challenge> {
  const response = await post(root, '/v1/connections/challenge', { endpointId: device.id, roomId, role });
  assert.equal(response.status, 200);
  return response.json() as Promise<Challenge>;
}

function peer(root: string, device: Identity, role: Role, challenge: Challenge, options: { pathRole?: Role; proofRoom?: string; roomId?: string; proofRelayId?: string; autoPong?: boolean } = {}): WebSocket {
  const roomId = options.roomId ?? room;
  const proof = connectionProof(options.proofRelayId ?? challenge.relayId, device.id, options.proofRoom ?? roomId, role, challenge.challengeId, challenge.nonce);
  const socket = new WebSocket(`${root.replace('http:', 'ws:')}/v1/rooms/${roomId}/${options.pathRole ?? role}`, {
    headers: { 'x-tokenfly-endpoint': device.id, 'x-tokenfly-challenge': challenge.challengeId, 'x-tokenfly-signature': signature(device.privateKey, proof) },
    autoPong: options.autoPong ?? true,
  });
  socket.on('error', () => {});
  return socket;
}

async function rejected(socket: WebSocket): Promise<number> {
  const [, response] = await once(socket, 'unexpected-response') as [unknown, { statusCode: number }];
  socket.terminate();
  return response.statusCode;
}

async function start(t: import('node:test').TestContext, options: Omit<Parameters<typeof createAuthenticatedDevelopmentRelay>[0], 'adminToken'> = {}) {
  const relay = createAuthenticatedDevelopmentRelay({ adminToken: token, ...options });
  relay.server.listen(0, '127.0.0.1');
  await once(relay.server, 'listening');
  t.after(() => relay.close());
  const address = relay.server.address();
  assert.ok(address && typeof address !== 'string');
  return { relay, root: `http://127.0.0.1:${address.port}` };
}

test('pairing enrollment grants are scoped, short-lived, and consumed only once after proof', async (t) => {
  let wall = 1_000_000;
  let monotonic = 50_000;
  const { root } = await start(t, { clock: { wall: () => wall, monotonic: () => monotonic } });
  assert.equal((await post(root, '/v1/pairing-enrollments', { ttlMs: 2_000 })).status, 401);
  assert.equal((await post(root, '/v1/pairing-enrollments', { ttlMs: 300_001 }, true)).status, 400);
  const issued = await post(root, '/v1/pairing-enrollments', { ttlMs: 2_000 }, true);
  assert.equal(issued.status, 201);
  const grant = await issued.json() as { pairingToken: string };
  assert.match(grant.pairingToken, /^[0-9a-f]{32}$/);
  const grantPost = (path: string, body: Record<string, unknown>) => fetch(root + path, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${grant.pairingToken}` }, body: JSON.stringify(body),
  });
  assert.equal((await grantPost('/v1/pairing-enrollments', { ttlMs: 2_000 })).status, 401);
  assert.equal((await grantPost(`/v1/endpoints/${room}/revoke`, {})).status, 401);
  const a = identity();
  const b = identity();
  const getGrantChallenge = async (device: Identity): Promise<Challenge> => {
    const response = await grantPost('/v1/registrations/challenge', { endpointId: device.id, publicKey: device.publicKey });
    assert.equal(response.status, 200);
    return response.json() as Promise<Challenge>;
  };
  const bad = await getGrantChallenge(a);
  assert.equal((await grantPost('/v1/registrations/complete', {
    challengeId: bad.challengeId,
    signature: signature(b.privateKey, registrationProof(bad.relayId, a.id, a.publicKey, bad.challengeId, bad.nonce)),
  })).status, 401);
  const ca = await getGrantChallenge(a);
  const cb = await getGrantChallenge(b);
  const complete = (device: Identity, challenge: Challenge) => grantPost('/v1/registrations/complete', {
    challengeId: challenge.challengeId,
    signature: signature(device.privateKey, registrationProof(challenge.relayId, device.id, device.publicKey, challenge.challengeId, challenge.nonce)),
  });
  const results = await Promise.all([complete(a, ca), complete(b, cb)]);
  assert.deepEqual(results.map((result) => result.status).sort(), [201, 401]);
  assert.equal((await grantPost('/v1/registrations/challenge', { endpointId: a.id, publicKey: a.publicKey })).status, 401);

  const expiring = await (await post(root, '/v1/pairing-enrollments', { ttlMs: 1_000 }, true)).json() as { pairingToken: string };
  wall += 1_001;
  const expired = await fetch(root + '/v1/registrations/challenge', {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${expiring.pairingToken}` },
    body: JSON.stringify({ endpointId: a.id, publicKey: a.publicKey }),
  });
  assert.equal(expired.status, 401);
  monotonic += 1_001;
});

test('endpoint registration and room connections require one-use, correctly bound proofs', async (t) => {
  const { root } = await start(t);
  const a = identity();
  const b = identity();
  assert.equal((await post(root, '/v1/registrations/challenge', { endpointId: a.id, publicKey: a.publicKey })).status, 401);
  assert.equal((await post(root, '/v1/connections/challenge', { endpointId: a.id, roomId: room, role: 'a' })).status, 401);
  assert.equal((await registration(root, a, b.privateKey)).status, 401);
  assert.equal((await registration(root, { ...a, id: randomBytes(16).toString('hex'), publicKey: `04${'0'.repeat(128)}` })).status, 401);
  assert.equal((await registration(root, a)).status, 201);
  assert.equal((await registration(root, a)).status, 200);
  assert.equal((await registration(root, { ...b, id: a.id })).status, 400);
  assert.equal((await registration(root, b)).status, 201);
  assert.equal((await fetch(root + '/v1/connections/challenge', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://example.com' }, body: '{}' })).status, 403);

  const old = await connectionChallenge(root, a, 'a');
  assert.equal(await rejected(peer(root, a, 'a', old, { proofRoom: 'd'.repeat(32) })), 401);
  assert.equal(await rejected(peer(root, a, 'a', old)), 401);
  const wrongRole = await connectionChallenge(root, a, 'a');
  assert.equal(await rejected(peer(root, a, 'a', wrongRole, { pathRole: 'b' })), 401);
  assert.equal(await rejected(peer(root, a, 'a', wrongRole)), 401);
  const wrongRelay = await connectionChallenge(root, a, 'a');
  assert.equal(await rejected(peer(root, a, 'a', wrongRelay, { proofRelayId: '0'.repeat(32) })), 401);

  const acceptedChallenge = await connectionChallenge(root, a, 'a');
  const aSocket = peer(root, a, 'a', acceptedChallenge);
  const aReady = once(aSocket, 'message');
  await once(aSocket, 'open');
  assert.equal(await rejected(peer(root, a, 'a', acceptedChallenge)), 401);
  assert.equal(await rejected(peer(root, a, 'b', await connectionChallenge(root, a, 'b'))), 409);
  assert.equal(await rejected(peer(root, b, 'a', await connectionChallenge(root, b, 'a'))), 409);
  const bSocket = peer(root, b, 'b', await connectionChallenge(root, b, 'b'));
  const bReady = once(bSocket, 'message');
  await once(bSocket, 'open');
  assert.equal(JSON.parse(String((await aReady)[0])).type, 'peer-online');
  assert.equal(JSON.parse(String((await bReady)[0])).type, 'peer-online');
  const incoming = once(bSocket, 'message');
  const payload = Buffer.from([0, 17, 250, 3]);
  aSocket.send(payload);
  assert.deepEqual((await incoming)[0], payload);

  const stale = await connectionChallenge(root, a, 'a', 'e'.repeat(32));
  const closed = once(aSocket, 'close');
  const offline = once(bSocket, 'message');
  assert.equal((await post(root, `/v1/endpoints/${a.id}/revoke`, {}, false)).status, 401);
  assert.equal((await post(root, `/v1/endpoints/${a.id}/revoke`, {}, true)).status, 200);
  await closed;
  assert.equal(JSON.parse(String((await offline)[0])).type, 'peer-offline');
  assert.equal(await rejected(peer(root, a, 'a', stale, { roomId: 'e'.repeat(32) })), 401);
  assert.equal((await post(root, '/v1/connections/challenge', { endpointId: a.id, roomId: room, role: 'a' })).status, 401);
  const unavailable = once(bSocket, 'message');
  bSocket.send(Buffer.from('offline-frame'));
  assert.equal(JSON.parse(String((await unavailable)[0])).type, 'peer-unavailable');
  const c = identity();
  assert.equal((await registration(root, c)).status, 201);
  const bOnline = once(bSocket, 'message');
  const cSocket = peer(root, c, 'a', await connectionChallenge(root, c, 'a'));
  const cOnline = once(cSocket, 'message');
  await once(cSocket, 'open');
  assert.equal(JSON.parse(String((await cOnline)[0])).type, 'peer-online');
  assert.equal(JSON.parse(String((await bOnline)[0])).type, 'peer-online');
  let unexpected = false;
  cSocket.on('message', () => { unexpected = true; });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(unexpected, false);
  cSocket.close();
  bSocket.close();
});

test('challenges expire using either elapsed time or the wall clock and remain bounded', async (t) => {
  let wall = 1_000;
  let monotonic = 500;
  const { root } = await start(t, { challengeTtlMs: 100, maxChallenges: 1, clock: { wall: () => wall, monotonic: () => monotonic } });
  const a = identity();
  const body = { endpointId: a.id, publicKey: a.publicKey };
  const first = await post(root, '/v1/registrations/challenge', body, true);
  assert.equal(first.status, 200);
  const challenge = await first.json() as Challenge;
  assert.equal((await post(root, '/v1/registrations/challenge', body, true)).status, 503);
  wall += 101; // Simulates elapsed sleep even on a monotonic clock that paused.
  assert.equal((await post(root, '/v1/registrations/complete', { challengeId: challenge.challengeId, signature: signature(a.privateKey, registrationProof(challenge.relayId, a.id, a.publicKey, challenge.challengeId, challenge.nonce)) }, true)).status, 401);
  const next = await post(root, '/v1/registrations/challenge', body, true);
  const challenge2 = await next.json() as Challenge;
  wall -= 1_000; // A backwards wall-clock jump must not extend the monotonic deadline.
  monotonic += 101;
  assert.equal((await post(root, '/v1/registrations/complete', { challengeId: challenge2.challengeId, signature: signature(a.privateKey, registrationProof(challenge2.relayId, a.id, a.publicKey, challenge2.challengeId, challenge2.nonce)) }, true)).status, 401);
});

test('only endpoint metadata survives restart and forwarded bytes are absent from SQLite', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'tokenfly-relay-identity-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const first = await start(t, { dataDir: directory });
  assert.throws(() => new RelayIdentityStore(directory), /locked/i);
  const a = identity();
  const b = identity();
  assert.equal((await registration(first.root, a)).status, 201);
  assert.equal((await registration(first.root, b)).status, 201);
  const aSocket = peer(first.root, a, 'a', await connectionChallenge(first.root, a, 'a'));
  const aReady = once(aSocket, 'message');
  await once(aSocket, 'open');
  const bSocket = peer(first.root, b, 'b', await connectionChallenge(first.root, b, 'b'));
  const bReady = once(bSocket, 'message');
  await once(bSocket, 'open');
  await Promise.all([aReady, bReady]);
  const marker = Buffer.from('private-fixture-payload-9b73e1');
  const received = once(bSocket, 'message');
  aSocket.send(marker);
  assert.deepEqual((await received)[0], marker);
  for (const name of ['relay.sqlite', 'relay.sqlite-wal']) {
    const bytes = await readFile(join(directory, name));
    assert.equal(bytes.includes(marker), false);
  }
  const oldRelayId = (await connectionChallenge(first.root, a, 'a', 'd'.repeat(32))).relayId;
  await first.relay.close();
  const second = await start(t, { dataDir: directory });
  assert.equal((await connectionChallenge(second.root, a, 'a')).relayId, oldRelayId);
  assert.equal((await post(second.root, `/v1/endpoints/${a.id}/revoke`, {}, true)).status, 200);
  await second.relay.close();
  const third = await start(t, { dataDir: directory });
  assert.equal((await post(third.root, '/v1/connections/challenge', { endpointId: a.id, roomId: room, role: 'a' })).status, 401);
});

test('only binary frames are forwarded and an unresponsive connection is closed', async (t) => {
  const { root } = await start(t, { heartbeatMs: 40 });
  const a = identity();
  const b = identity();
  assert.equal((await registration(root, a)).status, 201);
  assert.equal((await registration(root, b)).status, 201);
  const aSocket = peer(root, a, 'a', await connectionChallenge(root, a, 'a'));
  const aReady = once(aSocket, 'message');
  await once(aSocket, 'open');
  const bSocket = peer(root, b, 'b', await connectionChallenge(root, b, 'b'));
  const bReady = once(bSocket, 'message');
  await once(bSocket, 'open');
  await Promise.all([aReady, bReady]);
  const closed = once(aSocket, 'close');
  const offline = once(bSocket, 'message');
  aSocket.send('text is not an opaque binary frame');
  assert.equal((await closed)[0], 1003);
  assert.equal(JSON.parse(String((await offline)[0])).type, 'peer-offline');
  bSocket.close();

  const stalled = peer(root, a, 'a', await connectionChallenge(root, a, 'a', 'e'.repeat(32)), { roomId: 'e'.repeat(32), autoPong: false });
  await once(stalled, 'open');
  await once(stalled, 'close', { signal: AbortSignal.timeout(1000) });
  assert.equal(stalled.readyState, WebSocket.CLOSED);
});

test('relay identity is preserved during migration and a missing identity fails closed', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'tokenfly-relay-schema-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const db = new DatabaseSync(join(directory, 'relay.sqlite'));
  db.exec(`CREATE TABLE endpoints (id TEXT PRIMARY KEY, public_key BLOB NOT NULL, revoked INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
    CREATE TABLE relay_metadata (key TEXT PRIMARY KEY, value INTEGER NOT NULL); PRAGMA user_version=1;`);
  const original = identity();
  db.prepare('INSERT INTO endpoints(id, public_key, created_at) VALUES (?, ?, ?)').run(original.id, Buffer.from(original.publicKey, 'hex'), Date.now());
  db.close();
  const migrated = new RelayIdentityStore(directory);
  const relayId = migrated.relayId;
  assert.equal(migrated.get(original.id)?.publicKey.toString('hex'), original.publicKey);
  migrated.close();
  const reopened = new RelayIdentityStore(directory);
  assert.equal(reopened.relayId, relayId);
  reopened.close();
  const damaged = new DatabaseSync(join(directory, 'relay.sqlite'));
  damaged.exec("DELETE FROM relay_info WHERE key='relay-id'");
  damaged.close();
  assert.throws(() => new RelayIdentityStore(directory), /Invalid relay identity/);
});

test('publicUrl mode enforces Host/Origin/trustedProxyIps rate limits, /healthz, and planned shutdown close code', async (t) => {
  const { root, relay } = await start(t, {
    publicUrl: 'https://relay.example.com',
    trustedProxyIps: ['127.0.0.1'],
    apiRateLimitPerMin: 3,
  });

  const health = await fetch(`${root}/healthz`);
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: 'ok' });

  // Use node:http so custom Host headers (as sent by reverse proxies) are actually transmitted on the wire.
  const requestJson = (
    path: string,
    body: Record<string, unknown>,
    headers: Record<string, string>,
  ): Promise<{ status: number; json: unknown }> =>
    new Promise((resolve, reject) => {
      const url = new URL(path, root);
      const data = JSON.stringify(body);
      const req = httpRequest(
        {
          hostname: url.hostname,
          port: Number(url.port),
          path: url.pathname,
          method: 'POST',
          headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data), ...headers },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
          res.on('end', () => {
            const raw = Buffer.concat(chunks).toString('utf8');
            resolve({ status: res.statusCode ?? 0, json: raw ? JSON.parse(raw) : null });
          });
        },
      );
      req.on('error', reject);
      req.end(data);
    });

  // Wrong Host header rejected; valid public Host + trusted single X-Forwarded-For allowed & rate-limited per IP.
  const badHost = await requestJson('/v1/connections/challenge', {}, { host: 'evil.example.com' });
  assert.equal(badHost.status, 403);

  const a = identity();
  const r1 = await requestJson(
    '/v1/registrations/challenge',
    { endpointId: a.id, publicKey: a.publicKey },
    { host: 'relay.example.com', authorization: `Bearer ${token}`, 'x-forwarded-for': '203.0.113.10' },
  );
  assert.equal(r1.status, 200);

  // Different forwarded IP has an independent rate bucket.
  const b = identity();
  for (let i = 0; i < 3; i += 1) {
    const okResp = await requestJson(
      '/v1/registrations/challenge',
      { endpointId: b.id, publicKey: b.publicKey },
      { host: 'relay.example.com', authorization: `Bearer ${token}`, 'x-forwarded-for': '203.0.113.20' },
    );
    assert.equal(okResp.status, 200);
  }
  const throttled = await requestJson(
    '/v1/registrations/challenge',
    { endpointId: b.id, publicKey: b.publicKey },
    { host: 'relay.example.com', authorization: `Bearer ${token}`, 'x-forwarded-for': '203.0.113.20' },
  );
  assert.equal(throttled.status, 429);

  // Register a cleanly via IP 203.0.113.30, connect WebSocket, and verify close code 4012 on relay shutdown.
  const ch1 = (await requestJson(
    '/v1/registrations/challenge',
    { endpointId: a.id, publicKey: a.publicKey },
    { host: 'relay.example.com', authorization: `Bearer ${token}`, 'x-forwarded-for': '203.0.113.30' },
  )).json as Challenge;
  const regDone = await requestJson(
    '/v1/registrations/complete',
    { challengeId: ch1.challengeId, signature: signature(a.privateKey, registrationProof(ch1.relayId, a.id, a.publicKey, ch1.challengeId, ch1.nonce)) },
    { host: 'relay.example.com', authorization: `Bearer ${token}`, 'x-forwarded-for': '203.0.113.30' },
  );
  assert.equal(regDone.status, 201);

  const connCh = (await requestJson(
    '/v1/connections/challenge',
    { endpointId: a.id, roomId: room, role: 'a' },
    { host: 'relay.example.com', 'x-forwarded-for': '203.0.113.30' },
  )).json as Challenge;

  const wsProof = connectionProof(connCh.relayId, a.id, room, 'a', connCh.challengeId, connCh.nonce);
  const ws = new WebSocket(`${root.replace('http:', 'ws:')}/v1/rooms/${room}/a`, {
    headers: {
      host: 'relay.example.com',
      'x-forwarded-for': '203.0.113.30',
      'x-tokenfly-endpoint': a.id,
      'x-tokenfly-challenge': connCh.challengeId,
      'x-tokenfly-signature': signature(a.privateKey, wsProof),
    },
  });
  ws.on('error', () => {});
  await once(ws, 'open');
  const closedEvent = once(ws, 'close');
  await relay.close();
  const [closeCode] = await closedEvent as [number, Buffer];
  assert.equal(closeCode, SERVER_SHUTDOWN_CLOSE_CODE);
});

test('VPS country allowlist checks the Cloudflare hop and visitor before HTTP and WebSocket auth', async (t) => {
  const { root } = await start(t, { trustedProxyIps: ['127.0.0.1'], allowedCountries: 'cn, US' });
  const headers = {
    'x-forwarded-for': '104.16.0.1',
    'cf-connecting-ip': '203.0.113.5',
    'cf-ipcountry': 'CN',
  };
  const get = async (overrides: Record<string, string>, path = '/') =>
    (await fetch(root + path, { headers: { ...headers, ...overrides } })).status;
  assert.equal(await get({}), 200);
  assert.equal(await get({ 'x-forwarded-for': '2606:4700::1', 'cf-ipcountry': 'US' }), 200);
  assert.equal(await get({ 'cf-ipcountry': 'SG' }), 403);
  assert.equal(await get({ 'cf-ipcountry': 'XX' }, '/healthz'), 403);
  assert.equal(await get({ 'cf-ipcountry': '' }), 403);
  assert.equal(await get({ 'cf-connecting-ip': '' }), 403);
  assert.equal(await get({ 'x-forwarded-for': '203.0.113.1' }), 403);
  assert.equal(await get({ 'x-forwarded-for': '104.16.0.1, 203.0.113.1' }), 403);
  assert.equal(await get({ 'x-forwarded-for': '' }), 403);
  const login = await fetch(root + '/api/v1/auth/login', {
    method: 'POST', headers: { ...headers, 'cf-ipcountry': 'JP' },
  });
  assert.equal(login.status, 403);
  for (const country of ['US', 'SG']) {
    const socket = new WebSocket(root.replace('http:', 'ws:') + '/v1/host/multiplex', {
      headers: { ...headers, 'cf-ipcountry': country },
    });
    socket.on('error', () => {});
    assert.equal(await rejected(socket), country === 'US' ? 401 : 403);
  }
});

test('direct origin requests cannot supply their own CDN identity, local health checks still work', async (t) => {
  const { root } = await start(t, { allowedCountries: 'CN US' });
  const headers = { 'x-forwarded-for': '104.16.0.1', 'cf-connecting-ip': '203.0.113.5', 'cf-ipcountry': 'US' };
  assert.equal((await fetch(root, { headers })).status, 403);
  assert.equal((await fetch(root + '/healthz')).status, 200);
  assert.throws(() => createAuthenticatedDevelopmentRelay({ adminToken: token, allowedCountries: 'CN,*' }),
    /Invalid TOKENFLY_RELAY_ALLOWED_COUNTRIES/);
});

test('Tunnel allowlist trusts only the direct connector and still requires country and visitor IP', async (t) => {
  const { root } = await start(t, { allowedCountries: 'CN,US', cloudflaredIps: ['127.0.0.1'] });
  const headers = { 'cf-connecting-ip': '203.0.113.6', 'cf-ipcountry': 'CN', 'x-forwarded-for': '203.0.113.6' };
  assert.equal((await fetch(root, { headers })).status, 200);
  for (const override of [{ 'cf-ipcountry': 'SG' }, { 'cf-ipcountry': '' }, { 'cf-connecting-ip': '' }]) {
    assert.equal((await fetch(root + '/healthz', { headers: { ...headers, ...override } })).status, 403);
  }
  const other = await start(t, {
    allowedCountries: 'CN,US', trustedProxyIps: ['127.0.0.1'], cloudflaredIps: ['172.18.0.3'],
  });
  assert.equal((await fetch(other.root, {
    headers: { ...headers, 'x-forwarded-for': '172.18.0.3' },
  })).status, 403);
});
