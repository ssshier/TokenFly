import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import WebSocket from 'ws';
import { createAuthenticatedDevelopmentRelay } from '../../apps/relay/src/authenticated.ts';
import { directConnectionProof } from '../../packages/protocol/src/relay-auth.ts';
import { AuthenticatedDevelopmentRelayClient, RelayRoutingIdentity } from '../../packages/relay-client/src/client.ts';

const adminToken = 'd'.repeat(64);

async function startRelay(t: import('node:test').TestContext, options: Omit<Parameters<typeof createAuthenticatedDevelopmentRelay>[0], 'adminToken'> = {}) {
  const relay = createAuthenticatedDevelopmentRelay({ adminToken, ...options });
  relay.server.listen(0, '127.0.0.1');
  await once(relay.server, 'listening');
  t.after(() => relay.close());
  const addr = relay.server.address();
  assert.ok(addr && typeof addr !== 'string');
  return { relay, root: `http://127.0.0.1:${addr.port}`, wsRoot: `ws://127.0.0.1:${addr.port}` };
}

async function expectWsStatus(ws: WebSocket, expectedStatus: number): Promise<void> {
  ws.on('error', () => {});
  const [, res] = await once(ws, 'unexpected-response') as [unknown, { statusCode: number }];
  ws.terminate();
  assert.equal(res.statusCode, expectedStatus);
}

test('stateless WSS direct auth succeeds without challenge RTT and rejects replay or expired timestamps', async (t) => {
  let wallMs = 1_750_000_000_000;
  const { relay, root, wsRoot } = await startRelay(t, {
    clock: { wall: () => wallMs, monotonic: () => wallMs },
  });
  const a = RelayRoutingIdentity.temporary();
  const b = RelayRoutingIdentity.temporary();
  const aClient = new AuthenticatedDevelopmentRelayClient(root, relay.relayId, a);
  const bClient = new AuthenticatedDevelopmentRelayClient(root, relay.relayId, b);
  await aClient.register(adminToken);
  await bClient.register(adminToken);

  const roomId = '1'.repeat(32);
  const tsSec = Math.floor(wallMs / 1000);
  const nonce = randomBytes(16).toString('hex');
  const sig = a.sign(directConnectionProof(relay.relayId, a.endpointId, roomId, 'a', tsSec, nonce));

  const headers = {
    'x-tokenfly-endpoint': a.endpointId,
    'x-tokenfly-timestamp': String(tsSec),
    'x-tokenfly-nonce': nonce,
    'x-tokenfly-signature': sig,
  };

  // First connection succeeds immediately.
  const ws1 = new WebSocket(`${wsRoot}/v1/rooms/${roomId}/a`, { headers });
  ws1.on('error', () => {});
  await once(ws1, 'open');

  // Replaying the exact same nonce is rejected (401).
  const replay = new WebSocket(`${wsRoot}/v1/rooms/${'2'.repeat(32)}/a`, { headers });
  await expectWsStatus(replay, 401);

  // Timestamp outside ±30s skew window is rejected (401).
  const staleTs = tsSec - 60;
  const staleNonce = randomBytes(16).toString('hex');
  const staleSig = a.sign(directConnectionProof(relay.relayId, a.endpointId, roomId, 'a', staleTs, staleNonce));
  const staleWs = new WebSocket(`${wsRoot}/v1/rooms/${roomId}/a`, {
    headers: {
      'x-tokenfly-endpoint': a.endpointId,
      'x-tokenfly-timestamp': String(staleTs),
      'x-tokenfly-nonce': staleNonce,
      'x-tokenfly-signature': staleSig,
    },
  });
  await expectWsStatus(staleWs, 401);

  ws1.close();
});

test('Relay Admin ICE/TURN API configures and mints default STUN, coturn HMAC-SHA1, and static TURN credentials', async (t) => {
  const adminUser = 'admin@tokenfly.dev';
  const adminPass = 'AdminIceConfigPass123!';
  const { relay, root } = await startRelay(t, {
    adminAccount: { username: adminUser, password: adminPass, displayName: 'Admin' },
  });
  const loginRes = await fetch(`${root}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: adminUser, password: adminPass }),
  });
  assert.equal(loginRes.status, 200);
  const { token: sessionToken } = await loginRes.json() as { token: string };
  const adminAuth = `Bearer ${sessionToken}`;

  const host = RelayRoutingIdentity.temporary();
  const hostClient = new AuthenticatedDevelopmentRelayClient(root, relay.relayId, host);
  await hostClient.register(adminToken);

  // 1. Default config returns public STUN servers.
  const initialIce = await hostClient.fetchIceServers();
  assert.equal(initialIce.length, 1);
  assert.ok(initialIce[0].urls.some((u) => u.startsWith('stun:')));

  // 2. Configure self-hosted coturn HMAC-SHA1 shared secret via Admin API.
  const secret = 'coturn-super-secret-key';
  const putCoturn = await fetch(`${root}/api/v1/admin/ice-config`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', authorization: adminAuth },
    body: JSON.stringify({
      stunUrls: ['stun:stun.myrelay.test:3478'],
      enableDefaultStun: false,
      turn: {
        mode: 'coturn_hmac',
        urls: ['turn:turn.myrelay.test:3478?transport=udp', 'turns:turn.myrelay.test:5349?transport=tcp'],
        sharedSecret: secret,
        ttlSeconds: 600,
      },
    }),
  });
  assert.equal(putCoturn.status, 200);
  const getAdmin = await (await fetch(`${root}/api/v1/admin/ice-config`, {
    headers: { authorization: adminAuth },
  })).json() as {
    config: {
      enableDefaultStun: boolean;
      turn: { mode: string; hasSharedSecret: boolean; urls: string[] };
    };
  };
  assert.equal(getAdmin.config.turn.mode, 'coturn_hmac');
  assert.equal(getAdmin.config.turn.hasSharedSecret, true);
  assert.equal(getAdmin.config.enableDefaultStun, false);

  const minted = await hostClient.fetchIceServers();
  assert.equal(minted.length, 2);
  assert.deepEqual(minted[0].urls, ['stun:stun.myrelay.test:3478']);
  assert.deepEqual(minted[1].urls, ['turn:turn.myrelay.test:3478?transport=udp', 'turns:turn.myrelay.test:5349?transport=tcp']);
  assert.match(minted[1].username ?? '', /^\d+:tf-[0-9a-f]{8}$/);
  const expectedCred = createHmac('sha1', secret).update(minted[1].username!).digest('base64');
  assert.equal(minted[1].credential, expectedCred);

  // 3. Switch to static public/third-party TURN credentials.
  const putStatic = await fetch(`${root}/api/v1/admin/ice-config`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', authorization: adminAuth },
    body: JSON.stringify({
      stunUrls: [],
      enableDefaultStun: true,
      turn: {
        mode: 'static',
        urls: ['turn:openrelay.metered.ca:80'],
        username: 'openrelayproject',
        credential: 'openrelaypassword',
      },
    }),
  });
  assert.equal(putStatic.status, 200);

  const staticIce = await hostClient.fetchIceServers();
  assert.equal(staticIce.length, 2);
  assert.ok(staticIce[0].urls.some((u) => u.startsWith('stun:')));
  assert.equal(staticIce[1].username, 'openrelayproject');
  assert.equal(staticIce[1].credential, 'openrelaypassword');
});

test('Host /v1/host/multiplex routes multiple rooms over a single WSS connection with zero mobile protocol change', async (t) => {
  const { relay, root } = await startRelay(t);
  const host = RelayRoutingIdentity.temporary();
  const phone1 = RelayRoutingIdentity.temporary();
  const phone2 = RelayRoutingIdentity.temporary();

  const hostClient = new AuthenticatedDevelopmentRelayClient(root, relay.relayId, host);
  const phone1Client = new AuthenticatedDevelopmentRelayClient(root, relay.relayId, phone1);
  const phone2Client = new AuthenticatedDevelopmentRelayClient(root, relay.relayId, phone2);
  await Promise.all([
    hostClient.register(adminToken),
    phone1Client.register(adminToken),
    phone2Client.register(adminToken),
  ]);

  const room1 = 'a'.repeat(32);
  const room2 = 'b'.repeat(32);

  const muxWs = hostClient.connectMultiplex();
  muxWs.on('error', () => {});
  await once(muxWs, 'open');

  const hostEvents: Array<{ type: string; roomId?: string }> = [];
  const hostFrames = new Map<string, Buffer[]>();
  muxWs.on('message', (data, isBinary) => {
    if (!isBinary) {
      hostEvents.push(JSON.parse(String(data)) as { type: string; roomId?: string });
      return;
    }
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
    const rId = buf.subarray(0, 16).toString('hex');
    const payload = buf.subarray(16);
    const list = hostFrames.get(rId) ?? [];
    list.push(payload);
    hostFrames.set(rId, list);
  });

  muxWs.send(JSON.stringify({ type: 'join', roomId: room1 }));
  muxWs.send(JSON.stringify({ type: 'join', roomId: room2 }));
  await new Promise((r) => setTimeout(r, 30));

  const p1Ws = await phone1Client.connect(room1, 'b');
  p1Ws.on('error', () => {});
  const p1Ready = once(p1Ws, 'message');
  await once(p1Ws, 'open');
  assert.equal(JSON.parse(String((await p1Ready)[0])).type, 'peer-online');

  const p2Ws = await phone2Client.connect(room2, 'b');
  p2Ws.on('error', () => {});
  const p2Ready = once(p2Ws, 'message');
  await once(p2Ws, 'open');
  assert.equal(JSON.parse(String((await p2Ready)[0])).type, 'peer-online');

  // Phone 1 and Phone 2 send binary frames; Host receives each prefixed with its 16-byte roomId.
  const msg1 = Buffer.from('hello-from-phone-1');
  const msg2 = Buffer.from('hello-from-phone-2');
  p1Ws.send(msg1);
  p2Ws.send(msg2);
  await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual(hostFrames.get(room1), [msg1]);
  assert.deepEqual(hostFrames.get(room2), [msg2]);

  // Host sends replies over the single mux socket; each phone receives only its own unprefixed payload.
  const p1Recv = once(p1Ws, 'message');
  const p2Recv = once(p2Ws, 'message');
  const reply1 = Buffer.from('reply-to-1');
  const reply2 = Buffer.from('reply-to-2');
  muxWs.send(Buffer.concat([Buffer.from(room1, 'hex'), reply1]), { binary: true });
  muxWs.send(Buffer.concat([Buffer.from(room2, 'hex'), reply2]), { binary: true });
  assert.deepEqual((await p1Recv)[0], reply1);
  assert.deepEqual((await p2Recv)[0], reply2);

  // Host leaves room1; phone1 receives peer-offline while room2 stays unaffected.
  const p1Offline = once(p1Ws, 'message');
  muxWs.send(JSON.stringify({ type: 'leave', roomId: room1 }));
  assert.equal(JSON.parse(String((await p1Offline)[0])).type, 'peer-offline');

  const p2RecvAgain = once(p2Ws, 'message');
  const reply2b = Buffer.from('still-alive-2');
  muxWs.send(Buffer.concat([Buffer.from(room2, 'hex'), reply2b]), { binary: true });
  assert.deepEqual((await p2RecvAgain)[0], reply2b);

  muxWs.close();
  p1Ws.close();
  p2Ws.close();
});
