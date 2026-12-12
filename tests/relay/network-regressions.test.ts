import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Script } from 'node:vm';
import WebSocket from 'ws';
import { createAuthenticatedDevelopmentRelay } from '../../apps/relay/src/authenticated.ts';
import { CONSOLE_JS } from '../../apps/relay/src/console-ui.ts';
import { DaemonRelayBridge } from '../../apps/tokenfly/src/relay-bridge.ts';
import { SessionManager } from '../../packages/core/src/sessions.ts';
import { loadOrCreateDaemonIdentity, PairingManager, PairingStore } from '../../packages/crypto/src/index.ts';
import { directConnectionProof, iceConfigProof, multiplexConnectionProof } from '../../packages/protocol/src/relay-auth.ts';
import { AuthenticatedDevelopmentRelayClient, RelayRoutingIdentity, type AuthenticatedRelayClient } from '../../packages/relay-client/src/client.ts';

const adminToken = 'd'.repeat(64);

test('the generated relay console JavaScript parses', () => {
  assert.doesNotThrow(() => new Script(CONSOLE_JS));
});

async function startRelay(t: import('node:test').TestContext, options: Omit<Parameters<typeof createAuthenticatedDevelopmentRelay>[0], 'adminToken'> = {}) {
  const relay = createAuthenticatedDevelopmentRelay({ adminToken, ...options });
  relay.server.listen(0, '127.0.0.1');
  await once(relay.server, 'listening');
  t.after(() => relay.close());
  const address = relay.server.address();
  assert.ok(address && typeof address !== 'string');
  return { relay, root: `http://127.0.0.1:${address.port}`, wsRoot: `ws://127.0.0.1:${address.port}` };
}

async function expectRejected(socket: WebSocket, status: number) {
  socket.on('error', () => {});
  const [, response] = await once(socket, 'unexpected-response') as [unknown, { statusCode: number }];
  assert.equal(response.statusCode, status);
  socket.terminate();
}

test('invalid direct proofs cannot consume a valid nonce; an accepted proof cannot be replayed', async (t) => {
  const { relay, root, wsRoot } = await startRelay(t);
  const identity = RelayRoutingIdentity.temporary();
  const client = new AuthenticatedDevelopmentRelayClient(root, relay.relayId, identity);
  await client.register(adminToken);
  const room = 'a'.repeat(32);
  const timestamp = Math.floor(Date.now() / 1000);
  const nonce = randomBytes(16).toString('hex');
  const signature = identity.sign(directConnectionProof(relay.relayId, identity.endpointId, room, 'a', timestamp, nonce));
  const headers = {
    'x-tokenfly-endpoint': identity.endpointId,
    'x-tokenfly-timestamp': String(timestamp),
    'x-tokenfly-nonce': nonce,
    'x-tokenfly-signature': signature,
  };
  const url = `${wsRoot}/v1/rooms/${room}/a`;
  await expectRejected(new WebSocket(url, { headers: { ...headers, 'x-tokenfly-signature': '00'.repeat(32) } }), 401);
  const accepted = new WebSocket(url, { headers });
  await once(accepted, 'open');
  accepted.close();
  await once(accepted, 'close');
  await expectRejected(new WebSocket(url, { headers }), 401);
});

test('ICE and multiplex authentication reject forged signatures without consuming their nonces', async (t) => {
  const { relay, root, wsRoot } = await startRelay(t);
  const identity = RelayRoutingIdentity.temporary();
  const client = new AuthenticatedDevelopmentRelayClient(root, relay.relayId, identity);
  await client.register(adminToken);
  const timestamp = Math.floor(Date.now() / 1000);
  const headersFor = (nonce: string, signature: string) => ({
    'x-tokenfly-endpoint': identity.endpointId,
    'x-tokenfly-timestamp': String(timestamp),
    'x-tokenfly-nonce': nonce,
    'x-tokenfly-signature': signature,
  });
  const iceNonce = randomBytes(16).toString('hex');
  const iceHeaders = headersFor(iceNonce, identity.sign(iceConfigProof(relay.relayId, identity.endpointId, timestamp, iceNonce)));
  assert.equal((await fetch(`${root}/v1/ice-servers`, { headers: { ...iceHeaders, 'x-tokenfly-signature': '00'.repeat(32) } })).status, 401);
  assert.equal((await fetch(`${root}/v1/ice-servers`, { headers: iceHeaders })).status, 200);
  assert.equal((await fetch(`${root}/v1/ice-servers`, { headers: iceHeaders })).status, 401);

  const muxNonce = randomBytes(16).toString('hex');
  const muxHeaders = headersFor(muxNonce, identity.sign(multiplexConnectionProof(relay.relayId, identity.endpointId, timestamp, muxNonce)));
  const url = `${wsRoot}/v1/host/multiplex`;
  await expectRejected(new WebSocket(url, { headers: { ...muxHeaders, 'x-tokenfly-signature': '00'.repeat(32) } }), 401);
  const accepted = new WebSocket(url, { headers: muxHeaders });
  await once(accepted, 'open');
  accepted.close();
  await once(accepted, 'close');
  await expectRejected(new WebSocket(url, { headers: muxHeaders }), 401);
});

test('nonce cache saturation rejects new proofs rather than allowing replay', async (t) => {
  let wall = Date.now();
  let monotonic = 1_000;
  const { relay, root } = await startRelay(t, { maxReplayNonces: 2, clock: { wall: () => wall, monotonic: () => monotonic } });
  const identity = RelayRoutingIdentity.temporary();
  const client = new AuthenticatedDevelopmentRelayClient(root, relay.relayId, identity);
  await client.register(adminToken);
  const signedHeaders = () => {
    const nonce = randomBytes(16).toString('hex');
    const timestamp = Math.floor(wall / 1000);
    return {
      'x-tokenfly-endpoint': identity.endpointId,
      'x-tokenfly-timestamp': String(timestamp),
      'x-tokenfly-nonce': nonce,
      'x-tokenfly-signature': identity.sign(iceConfigProof(relay.relayId, identity.endpointId, timestamp, nonce)),
    };
  };
  const first = signedHeaders();
  const second = signedHeaders();
  const third = signedHeaders();
  assert.equal((await fetch(`${root}/v1/ice-servers`, { headers: first })).status, 200);
  assert.equal((await fetch(`${root}/v1/ice-servers`, { headers: second })).status, 200);
  assert.equal((await fetch(`${root}/v1/ice-servers`, { headers: third })).status, 401);
  assert.equal((await fetch(`${root}/v1/ice-servers`, { headers: first })).status, 401);
  wall += 66_000;
  monotonic += 66_000;
  assert.equal((await fetch(`${root}/v1/ice-servers`, { headers: signedHeaders() })).status, 200);
});

test('relay rejects ICE settings that the peers cannot use without replacing the saved configuration', async (t) => {
  const { root } = await startRelay(t, {
    adminAccount: { username: 'admin@tokenfly.test', password: 'TestAdminPassword123!' },
  });
  const login = await fetch(`${root}/api/v1/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin@tokenfly.test', password: 'TestAdminPassword123!' }),
  });
  const { token } = await login.json() as { token: string };
  const update = (body: unknown) => fetch(`${root}/api/v1/admin/ice-config`, {
    method: 'PUT', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  assert.equal((await update({ stunUrls: ['stun:valid.example:3478'], turn: { mode: 'none' } })).status, 200);
  for (const invalid of [
    { stunUrls: 'stun:invalid.example:3478' },
    { turn: { mode: 'unknown' } },
    { enableDefaultStun: 'false' },
    { stunUrls: ['stuns:unsupported.example:5349'] },
    { stunUrls: ['stun:example.test:99999'] },
    { turn: { mode: 'coturn_hmac', urls: ['turn:example.test:3478'] } },
    { turn: { mode: 'static', urls: ['turn:example.test:3478'], username: 'user' } },
    { turn: { mode: 'static', urls: ['turns:example.test:5349?transport=udp'], username: 'user', credential: 'pass' } },
  ]) {
    assert.equal((await update(invalid)).status, 400);
  }
  const saved = await (await fetch(`${root}/api/v1/admin/ice-config`, {
    headers: { authorization: `Bearer ${token}` },
  })).json() as { config: { stunUrls: string[] } };
  assert.deepEqual(saved.config.stunUrls, ['stun:valid.example:3478']);
});

test('multiplexed relay transports a full 60 KiB encrypted record in both directions', async (t) => {
  const { relay, root } = await startRelay(t);
  const host = new AuthenticatedDevelopmentRelayClient(root, relay.relayId, RelayRoutingIdentity.temporary());
  const phone = new AuthenticatedDevelopmentRelayClient(root, relay.relayId, RelayRoutingIdentity.temporary());
  await Promise.all([host.register(adminToken), phone.register(adminToken)]);
  const room = 'b'.repeat(32);
  const mux = host.connectMultiplex();
  mux.on('error', () => {});
  t.after(() => mux.terminate());
  await once(mux, 'open');
  const hostOnline = once(mux, 'message');
  mux.send(JSON.stringify({ type: 'join', roomId: room }));
  const socket = await phone.connect(room, 'b');
  socket.on('error', () => {});
  t.after(() => socket.terminate());
  const phoneOnline = once(socket, 'message');
  await Promise.all([hostOnline, phoneOnline]);
  const payload = Buffer.alloc(60 * 1024, 0x7a);
  const receiveAtHost = once(mux, 'message');
  socket.send(payload);
  const [hostFrame, hostBinary] = await receiveAtHost as [Buffer, boolean];
  assert.equal(hostBinary, true);
  assert.deepEqual(hostFrame, Buffer.concat([Buffer.from(room, 'hex'), payload]));
  const receiveAtPhone = once(socket, 'message');
  mux.send(Buffer.concat([Buffer.from(room, 'hex'), payload]));
  const [phoneFrame, phoneBinary] = await receiveAtPhone as [Buffer, boolean];
  assert.equal(phoneBinary, true);
  assert.deepEqual(phoneFrame, payload);
});

test('multiplexed hosts cannot create unbounded room registrations', async (t) => {
  const { relay, root } = await startRelay(t);
  const host = new AuthenticatedDevelopmentRelayClient(root, relay.relayId, RelayRoutingIdentity.temporary());
  await host.register(adminToken);
  const mux = host.connectMultiplex();
  mux.on('error', () => {});
  t.after(() => mux.terminate());
  await once(mux, 'open');
  const rejected = once(mux, 'message');
  for (let id = 0; id <= 1_024; id++) {
    mux.send(JSON.stringify({ type: 'join', roomId: id.toString(16).padStart(32, '0') }));
  }
  const [message] = await rejected;
  assert.deepEqual(JSON.parse(String(message)), {
    type: 'peer-unavailable',
    roomId: (1_024).toString(16).padStart(32, '0'),
  });
});

for (const multiplex of [true, false]) {
  test(`a stale ${multiplex ? 'multiplexed' : 'room'} socket cannot close its replacement session`, async (t) => {
    const workspace = await mkdtemp(join(tmpdir(), 'tokenfly-socket-generation-'));
    const manager = new SessionManager({ workspace });
    const identity = loadOrCreateDaemonIdentity({ allowEphemeral: true });
    const store = new PairingStore();
    const pairing = new PairingManager({ deviceId: identity.deviceId, keyPair: identity.keyPair, store });
    const sockets = Array.from({ length: 2 }, () => {
      const socket = new EventEmitter() as WebSocket;
      Object.defineProperty(socket, 'readyState', { value: WebSocket.CONNECTING, writable: true });
      socket.send = (() => {}) as typeof socket.send;
      socket.terminate = () => {};
      return socket;
    });
    let nextSocket = 0;
    const relayClient = {
      relayId: 'a'.repeat(32),
      wsBaseUrl: 'ws://127.0.0.1:1234',
      connectMultiplex: () => sockets[nextSocket++],
      connect: async () => sockets[nextSocket++],
    } as unknown as AuthenticatedRelayClient;
    const bridge = new DaemonRelayBridge({ manager, pairing, relayClient, multiplex, heartbeatIntervalMs: 0 });
    t.after(async () => {
      bridge.close(); pairing.close(); store.close(); manager.close();
      await rm(workspace, { recursive: true, force: true });
    });
    const { qr } = bridge.createPairingInvite();
    await new Promise((resolve) => setImmediate(resolve));
    Object.assign(sockets[0], { readyState: WebSocket.OPEN });
    sockets[0].emit('open');
    Object.assign(sockets[0], { readyState: WebSocket.CLOSED });
    bridge.reconnectNow();
    await new Promise((resolve) => setImmediate(resolve));
    Object.assign(sockets[1], { readyState: WebSocket.OPEN });
    sockets[1].emit('open');
    const entry = (bridge as unknown as { rooms: Map<string, { session: { getPhase(): string } | null }> }).rooms.get(qr.roomId)!;
    const replacement = entry.session;
    assert.ok(replacement);
    sockets[0].emit('close', 1006);
    assert.equal(entry.session, replacement);
    assert.notEqual(replacement.getPhase(), 'closed');
  });
}

test('same-endpoint multiplex reconnect takes over a stale half-open host socket without orphaning the room', async (t) => {
  const { relay, root } = await startRelay(t);
  const host = new AuthenticatedDevelopmentRelayClient(root, relay.relayId, RelayRoutingIdentity.temporary());
  const intruder = new AuthenticatedDevelopmentRelayClient(root, relay.relayId, RelayRoutingIdentity.temporary());
  const phone = new AuthenticatedDevelopmentRelayClient(root, relay.relayId, RelayRoutingIdentity.temporary());
  await Promise.all([host.register(adminToken), intruder.register(adminToken), phone.register(adminToken)]);
  const room = 'e'.repeat(32);

  // Stale host multiplex socket joins the room while phone is online.
  const staleMux = host.connectMultiplex();
  staleMux.on('error', () => {});
  t.after(() => staleMux.terminate());
  await once(staleMux, 'open');
  const staleHostOnline = once(staleMux, 'message');
  staleMux.send(JSON.stringify({ type: 'join', roomId: room }));

  const phoneSocket = await phone.connect(room, 'b');
  phoneSocket.on('error', () => {});
  t.after(() => phoneSocket.terminate());
  const initialPhoneOnline = once(phoneSocket, 'message');
  await Promise.all([staleHostOnline, initialPhoneOnline]);

  // A different endpoint cannot hijack the occupied multiplex room.
  const intruderMux = intruder.connectMultiplex();
  intruderMux.on('error', () => {});
  t.after(() => intruderMux.terminate());
  await once(intruderMux, 'open');
  const intruderDenied = once(intruderMux, 'message');
  intruderMux.send(JSON.stringify({ type: 'join', roomId: room }));
  assert.deepEqual(JSON.parse(String((await intruderDenied)[0])), { type: 'peer-unavailable', roomId: room });

  // Same host reconnects with a fresh multiplex socket before Relay reaps staleMux.
  const phoneControlEvents: string[] = [];
  const phoneReadyAfterTakeover = new Promise<void>((resolve) => {
    const onMessage = (data: unknown, isBinary: boolean) => {
      if (isBinary) return;
      const parsed = JSON.parse(String(data)) as { type?: string };
      if (parsed.type) phoneControlEvents.push(parsed.type);
      if (phoneControlEvents.length >= 2) {
        phoneSocket.off('message', onMessage);
        resolve();
      }
    };
    phoneSocket.on('message', onMessage);
  });

  const staleClosed = once(staleMux, 'close');
  const freshMux = host.connectMultiplex();
  freshMux.on('error', () => {});
  t.after(() => freshMux.terminate());
  await once(freshMux, 'open');
  const freshHostOnline = once(freshMux, 'message');
  freshMux.send(JSON.stringify({ type: 'join', roomId: room }));

  assert.deepEqual(JSON.parse(String((await freshHostOnline)[0])), { type: 'peer-online', roomId: room });
  await Promise.all([staleClosed, phoneReadyAfterTakeover]);
  assert.deepEqual(phoneControlEvents, ['peer-offline', 'peer-online']);

  // Verify the replacement host socket owns the room and exchanges binary frames.
  const payload = Buffer.from([1, 2, 3, 4]);
  const receiveAtHost = once(freshMux, 'message');
  phoneSocket.send(payload);
  const [hostFrame, hostBinary] = await receiveAtHost as [Buffer, boolean];
  assert.equal(hostBinary, true);
  assert.deepEqual(hostFrame, Buffer.concat([Buffer.from(room, 'hex'), payload]));
});

test('same-endpoint room reconnect takes over a stale half-open phone socket without 409 conflict', async (t) => {
  const { relay, root } = await startRelay(t);
  const host = new AuthenticatedDevelopmentRelayClient(root, relay.relayId, RelayRoutingIdentity.temporary());
  const phone = new AuthenticatedDevelopmentRelayClient(root, relay.relayId, RelayRoutingIdentity.temporary());
  await Promise.all([host.register(adminToken), phone.register(adminToken)]);
  const room = 'f'.repeat(32);

  const mux = host.connectMultiplex();
  mux.on('error', () => {});
  t.after(() => mux.terminate());
  await once(mux, 'open');
  const hostOnline = once(mux, 'message');
  mux.send(JSON.stringify({ type: 'join', roomId: room }));

  const stalePhone = await phone.connect(room, 'b');
  stalePhone.on('error', () => {});
  t.after(() => stalePhone.terminate());
  const stalePhoneOnline = once(stalePhone, 'message');
  await Promise.all([hostOnline, stalePhoneOnline]);

  // Same phone reconnects before Relay reaps stalePhone; should succeed without 409 and reset host cleanly.
  const hostControlEvents: string[] = [];
  const hostReadyAfterTakeover = new Promise<void>((resolve) => {
    const onMessage = (data: unknown, isBinary: boolean) => {
      if (isBinary) return;
      const parsed = JSON.parse(String(data)) as { type?: string };
      if (parsed.type) hostControlEvents.push(parsed.type);
      if (hostControlEvents.length >= 2) {
        mux.off('message', onMessage);
        resolve();
      }
    };
    mux.on('message', onMessage);
  });

  const stalePhoneClosed = once(stalePhone, 'close');
  const freshPhone = await phone.connect(room, 'b');
  freshPhone.on('error', () => {});
  t.after(() => freshPhone.terminate());
  const freshPhoneOnline = once(freshPhone, 'message');

  assert.deepEqual(JSON.parse(String((await freshPhoneOnline)[0])), { type: 'peer-online' });
  await Promise.all([stalePhoneClosed, hostReadyAfterTakeover]);
  assert.deepEqual(hostControlEvents, ['peer-offline', 'peer-online']);

  const payload = Buffer.from([9, 8, 7, 6]);
  const receiveAtPhone = once(freshPhone, 'message');
  mux.send(Buffer.concat([Buffer.from(room, 'hex'), payload]));
  const [phoneFrame, phoneBinary] = await receiveAtPhone as [Buffer, boolean];
  assert.equal(phoneBinary, true);
  assert.deepEqual(phoneFrame, payload);
});

