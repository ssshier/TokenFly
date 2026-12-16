import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { connect as connectTcp, type AddressInfo, type Socket } from 'node:net';
import { tmpdir, type NetworkInterfaceInfo } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import WebSocket from 'ws';
import { createAuthenticatedDevelopmentRelay } from '../../apps/relay/src/authenticated.ts';
import { loadOrCreateStorageKey, resolveTokenFlyConfig, saveRelayCredentials } from '../../apps/tokenfly/src/config.ts';
import { LanE2eeServer, selectLanEndpoints, type LanConnectionHandle } from '../../apps/tokenfly/src/lan-server.ts';
import { DaemonRelayBridge, loadOrCreateRoutingIdentity } from '../../apps/tokenfly/src/relay-bridge.ts';
import { startTokenFlyCore } from '../../apps/tokenfly/src/runtime.ts';
import { SessionManager } from '../../packages/core/src/sessions.ts';
import { ClientE2eeSession, PairingManager, PairingStore, generateX25519KeyPair, loadOrCreateDaemonIdentity } from '../../packages/crypto/src/index.ts';
import type { AuthenticatedRelayClient } from '../../packages/relay-client/src/client.ts';

const LOOPBACK = '127.0.0.1';
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function loopbackOrigin(port: number): string {
  const url = new URL('http://localhost');
  url.hostname = LOOPBACK;
  url.port = String(port);
  return url.origin;
}

function frame(payload: Buffer): Buffer {
  const header = Buffer.allocUnsafe(4);
  header.writeUInt32BE(payload.byteLength, 0);
  return Buffer.concat([header, payload]);
}

function readExact(socket: Socket, length: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    const cleanup = () => {
      socket.off('data', onData);
      socket.off('close', onEnd);
      socket.off('error', onError);
    };
    const onData = (chunk: Buffer) => {
      chunks.push(chunk);
      total += chunk.byteLength;
      if (total >= length) {
        cleanup();
        resolve(Buffer.concat(chunks).subarray(0, length));
      }
    };
    const onEnd = () => {
      cleanup();
      reject(new Error(`Socket closed after ${total}/${length} bytes`));
    };
    const onError = (err: Error) => {
      cleanup();
      reject(err);
    };
    socket.on('data', onData);
    socket.on('close', onEnd);
    socket.on('error', onError);
  });
}

async function waitFor(predicate: () => Promise<boolean> | boolean, timeoutMs = 4_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await delay(25);
  }
  throw new Error(`Condition not met within ${timeoutMs}ms`);
}

class FakeRelaySocket extends EventEmitter {
  readyState: number = WebSocket.CONNECTING;
  bufferedAmount = 0;
  sent: Array<string | Buffer | Uint8Array> = [];

  send(data: string | Buffer | Uint8Array) {
    this.sent.push(data);
  }

  ping() {}

  terminate() {
    if (this.readyState === WebSocket.CLOSED) return;
    this.readyState = WebSocket.CLOSED;
    queueMicrotask(() => this.emit('close', 1006, Buffer.alloc(0)));
  }

  close(code = 1000) {
    if (this.readyState === WebSocket.CLOSED) return;
    this.readyState = WebSocket.CLOSED;
    queueMicrotask(() => this.emit('close', code, Buffer.alloc(0)));
  }
}

test('DaemonRelayBridge stops reconnecting on 401/403, negotiates join-batch via upgrade header, and survives rate-limited', async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), 'tokenfly-bridge-opt-'));
  const manager = new SessionManager({ workspace });
  t.after(async () => {
    manager.close();
    await rm(workspace, { recursive: true, force: true });
  });

  const runAuthCase = async (statusCode: 401 | 403, advertiseJoinBatch: boolean) => {
    const identity = loadOrCreateDaemonIdentity({ allowEphemeral: true });
    const pairing = new PairingManager({ deviceId: identity.deviceId, keyPair: identity.keyPair, store: new PairingStore() });
    const sockets: FakeRelaySocket[] = [];
    const seenFeatures: Array<string[] | undefined> = [];
    const authFailures: number[] = [];
    let connectedCount = 0;
    const relayClient = {
      relayUrl: 'https://relay.test',
      relayId: 'a'.repeat(32),
      connectMultiplex(opts?: { features?: string[] }) {
        seenFeatures.push(opts?.features);
        const ws = new FakeRelaySocket();
        sockets.push(ws);
        return ws as unknown as WebSocket;
      },
      async connect() {
        const ws = new FakeRelaySocket();
        sockets.push(ws);
        return ws as unknown as WebSocket;
      },
      async fetchIceServersWithMeta() {
        return { iceServers: [], ttlSeconds: 300 };
      },
    } as unknown as AuthenticatedRelayClient;

    const bridge = new DaemonRelayBridge({
      manager,
      pairing,
      relayClient,
      publicRelayUrl: 'wss://relay.test',
      enableLan: false,
      multiplex: true,
      reconnectBaseMs: 20,
      heartbeatIntervalMs: 0,
      onConnected: () => { connectedCount += 1; },
      onAuthFailure: (status) => authFailures.push(status),
    });
    t.after(() => bridge.close());

    bridge.start();
    const invite1 = bridge.createPairingInvite();
    const invite2 = bridge.createPairingInvite();
    assert.equal(sockets.length, 1);
    assert.deepEqual(seenFeatures[0], ['peer-reconnected']);

    const first = sockets[0]!;
    if (advertiseJoinBatch) {
      first.emit('upgrade', { headers: { 'x-tokenfly-features': 'join-batch,peer-reconnected' } });
    }
    first.readyState = WebSocket.OPEN;
    first.emit('open');
    const controls = first.sent.filter((m): m is string => typeof m === 'string').map((m) => JSON.parse(m));
    if (advertiseJoinBatch) {
      assert.deepEqual(controls, [{ type: 'join-batch', roomIds: [invite1.qr.roomId, invite2.qr.roomId], replace: true }]);
    } else {
      assert.deepEqual(controls, [
        { type: 'join', roomId: invite1.qr.roomId },
        { type: 'join', roomId: invite2.qr.roomId },
      ]);
    }
    assert.equal(connectedCount, 1);
    assert.equal(bridge.getStatus().state, 'connected');

    first.emit('message', Buffer.from(JSON.stringify({ type: 'rate-limited', roomId: invite1.qr.roomId }), 'utf8'), false);
    assert.equal(first.readyState, WebSocket.OPEN);

    first.close(1006);
    await waitFor(() => sockets.length === 2, 1_500);
    const second = sockets[1]!;
    if (advertiseJoinBatch) {
      // Verify negotiated join-batch flag resets on close when next relay omits the header.
      second.readyState = WebSocket.OPEN;
      second.emit('open');
      const fallbackControls = second.sent.filter((m): m is string => typeof m === 'string').map((m) => JSON.parse(m));
      assert.deepEqual(fallbackControls, [
        { type: 'join', roomId: invite1.qr.roomId },
        { type: 'join', roomId: invite2.qr.roomId },
      ]);
      second.close(1006);
      await waitFor(() => sockets.length === 3, 1_500);
    }
    const authTarget = sockets[sockets.length - 1]!;
    const expectedSocketCount = sockets.length;
    authTarget.emit('unexpected-response', {}, { statusCode });
    await delay(120);

    assert.deepEqual(authFailures, [statusCode]);
    assert.equal(bridge.getStatus().state, 'error');
    assert.equal(sockets.length, expectedSocketCount, `bridge must not keep reconnecting after HTTP ${statusCode}`);
  };

  await runAuthCase(401, false);
  await runAuthCase(403, true);
});

test('LanE2eeServer validates TFL1 preface, handles split/coalesced length-prefixed frames, and drops malformed peers', async (t) => {
  const validRoom = '0123456789abcdef0123456789abcdef';
  const validRoomBytes = Buffer.from(validRoom, 'hex');
  const received: Buffer[] = [];
  let acceptedHandle: LanConnectionHandle | null = null;
  let closedCount = 0;

  const server = new LanE2eeServer((roomId, handle) => {
    if (roomId !== validRoom) return null;
    acceptedHandle = handle;
    return {
      onFrame: (payload) => received.push(payload),
      onClose: () => { closedCount += 1; },
    };
  });
  await server.start(0);
  const port = server.getPort();
  assert.ok(port > 0, 'LAN server should bind an ephemeral port');
  t.after(() => server.close());

  const client = connectTcp({ host: LOOPBACK, port });
  await once(client, 'connect');
  t.after(() => client.destroy());
  client.write(Buffer.from('TF', 'ascii'));
  client.write(Buffer.concat([Buffer.from('L1', 'ascii'), validRoomBytes.subarray(0, 6)]));
  client.write(validRoomBytes.subarray(6));

  const msgA = Buffer.from('hello-lan-a', 'utf8');
  const msgB = Buffer.from('hello-lan-b', 'utf8');
  const combined = Buffer.concat([frame(msgA), frame(msgB)]);
  client.write(combined.subarray(0, 3));
  await delay(10);
  client.write(combined.subarray(3));

  await waitFor(() => received.length === 2 && acceptedHandle !== null);
  assert.deepEqual(received, [msgA, msgB]);

  const replyPayload = Buffer.from('ack-lan', 'utf8');
  const replyPromise = readExact(client, 4 + replyPayload.byteLength);
  acceptedHandle!.send(replyPayload);
  const reply = await replyPromise;
  assert.equal(reply.readUInt32BE(0), replyPayload.byteLength);
  assert.deepEqual(reply.subarray(4), replyPayload);
  client.destroy();
  await waitFor(() => closedCount === 1);

  const expectRejected = async (payload: Buffer, label: string) => {
    const s = connectTcp({ host: LOOPBACK, port });
    await once(s, 'connect');
    const closed = once(s, 'close');
    s.write(payload);
    await Promise.race([closed, delay(1_000).then(() => { throw new Error(`Expected close for ${label}`); })]);
  };
  await expectRejected(Buffer.concat([Buffer.from('BAD!', 'ascii'), validRoomBytes]), 'bad magic');
  await expectRejected(Buffer.concat([Buffer.from('TFL1', 'ascii'), Buffer.alloc(16, 0xff)]), 'unknown room');
  await expectRejected(Buffer.concat([Buffer.from('TFL1', 'ascii'), validRoomBytes, Buffer.alloc(4)]), 'zero frame');
  const tooBig = Buffer.alloc(4);
  tooBig.writeUInt32BE(60 * 1024 + 1, 0);
  await expectRejected(Buffer.concat([Buffer.from('TFL1', 'ascii'), validRoomBytes, tooBig]), 'oversized frame');
});

test('startTokenFlyCore retries transient 503 auto-connect and fast-paths persisted routing identity', async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), 'tokenfly-autoconnect-'));
  const dataDir = join(workspace, 'data');
  const configPath = join(workspace, 'config.toml');
  await writeFile(configPath, '');

  const username = 'host-owner@example.com';
  const password = 'HostOwnerPassword123!';
  const relay = createAuthenticatedDevelopmentRelay({
    adminToken: randomBytes(32).toString('hex'),
    adminAccount: { username, password },
  });
  relay.server.listen(0, LOOPBACK);
  await once(relay.server, 'listening');
  const relayPort = (relay.server.address() as AddressInfo).port;
  const relayOrigin = loopbackOrigin(relayPort);

  let loginCalls = 0;
  let failLoginCount = 1;
  let rejectMuxOnce = false;
  let muxUpgrades = 0;

  const proxy = createHttpServer((req: IncomingMessage, res: ServerResponse) => {
    const url = req.url ?? '/';
    if (req.method === 'POST' && url === '/api/v1/auth/login') {
      loginCalls += 1;
      if (failLoginCount > 0) {
        failLoginCount -= 1;
        res.writeHead(503, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'Relay temporarily unavailable' }));
        return;
      }
    }
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', async () => {
      try {
        const headers = new Headers();
        for (const [k, v] of Object.entries(req.headers)) {
          if (k.toLowerCase() === 'host' || v === undefined) continue;
          headers.set(k, Array.isArray(v) ? v.join(', ') : v);
        }
        const body = req.method === 'GET' || req.method === 'HEAD' ? undefined : Buffer.concat(chunks);
        const upstream = await fetch(`${relayOrigin}${url}`, { method: req.method, headers, body });
        const out = Buffer.from(await upstream.arrayBuffer());
        res.writeHead(upstream.status, { 'content-type': upstream.headers.get('content-type') ?? 'application/json' });
        res.end(out);
      } catch (err) {
        res.writeHead(502);
        res.end(String(err));
      }
    });
  });
  proxy.on('upgrade', (req, socket, head) => {
    if ((req.url ?? '').startsWith('/v1/host/multiplex')) {
      muxUpgrades += 1;
      if (rejectMuxOnce) {
        rejectMuxOnce = false;
        socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
        socket.destroy();
        return;
      }
    }
    const upstream = connectTcp(relayPort, LOOPBACK, () => {
      const rawHeaders = Object.entries(req.headers)
        .filter(([, v]) => v !== undefined)
        .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : v}`)
        .join('\r\n');
      upstream.write(`${req.method} ${req.url} HTTP/${req.httpVersion}\r\n${rawHeaders}\r\n\r\n`);
      if (head.length > 0) upstream.write(head);
      socket.pipe(upstream).pipe(socket);
    });
    upstream.on('error', () => socket.destroy());
    socket.on('error', () => upstream.destroy());
  });
  proxy.listen(0, LOOPBACK);
  await once(proxy, 'listening');
  const proxyOrigin = loopbackOrigin((proxy.address() as AddressInfo).port);

  const env: NodeJS.ProcessEnv = { ...process.env, TOKENFLY_DISABLE_LAN: '1' };
  const makeConfig = () => resolveTokenFlyConfig({
    argv: ['--config', configPath, '--data-dir', dataDir, '--workspace', workspace, '--port', '0', '--json-ready', '--no-interactive'],
    env,
  });

  saveRelayCredentials(dataDir, { url: proxyOrigin, username, password, savedAt: Date.now() });
  const prevDisable = process.env.TOKENFLY_DISABLE_LAN;
  process.env.TOKENFLY_DISABLE_LAN = '1';
  let core1: Awaited<ReturnType<typeof startTokenFlyCore>> | undefined;
  let core2: Awaited<ReturnType<typeof startTokenFlyCore>> | undefined;
  let core3: Awaited<ReturnType<typeof startTokenFlyCore>> | undefined;
  t.after(async () => {
    core1?.close();
    core2?.close();
    core3?.close();
    if (prevDisable === undefined) delete process.env.TOKENFLY_DISABLE_LAN;
    else process.env.TOKENFLY_DISABLE_LAN = prevDisable;
    proxy.close();
    await relay.close();
    await rm(workspace, { recursive: true, force: true });
  });

  core1 = await startTokenFlyCore(makeConfig());
  const getStatus = async (core: Awaited<ReturnType<typeof startTokenFlyCore>>) => {
    const r = await fetch(`${loopbackOrigin(core.port)}/api/relay/status`, {
      headers: { authorization: `Bearer ${core.token}` },
    });
    assert.equal(r.status, 200);
    return r.json() as Promise<{ enabled: boolean; state?: string }>;
  };

  await waitFor(async () => {
    const st = await getStatus(core1!);
    return !st.enabled && st.state === 'reconnecting';
  }, 2_000);
  await waitFor(async () => {
    const st = await getStatus(core1!);
    return st.enabled && st.state === 'connected';
  }, 4_000);
  assert.ok(loginCalls >= 2, 'expected login retry after initial 503');
  core1.close();
  core1 = undefined;

  const { key } = loadOrCreateStorageKey(dataDir);
  loadOrCreateRoutingIdentity({ directory: dataDir, masterKey: key });
  saveRelayCredentials(dataDir, { url: proxyOrigin, username, password, relayId: relay.relayId, savedAt: Date.now() });

  // With zero paired clients, auto-connect runs full login+register up front instead of fast-pathing.
  loginCalls = 0;
  core2 = await startTokenFlyCore(makeConfig());
  await waitFor(() => loginCalls === 1, 4_000);
  await waitFor(async () => (await getStatus(core2!)).state === 'connected', 4_000);
  core2.close();
  core2 = undefined;

  // Once a paired client exists, auto-connect fast-paths without /api/v1/auth/login and recovers on 401.
  const db = new DatabaseSync(join(dataDir, 'pairing.sqlite'));
  const now = Date.now();
  db.prepare(
    'INSERT INTO paired_clients(client_id, client_name, e2ee_public_key, room_id, routing_endpoint_id, revocation_epoch, revoked_at, created_at, last_seen_at) VALUES (?, ?, ?, ?, NULL, 0, NULL, ?, ?)',
  ).run('1'.repeat(32), 'Pixel', '2'.repeat(64), '3'.repeat(32), now, now);
  db.close();

  loginCalls = 0;
  muxUpgrades = 0;
  rejectMuxOnce = true;
  core3 = await startTokenFlyCore(makeConfig());
  const fastStatus = await getStatus(core3);
  assert.equal(fastStatus.enabled, true);
  assert.equal(loginCalls, 0, 'fast-path resume should skip /api/v1/auth/login when paired client exists');

  const initialBridge = core3.relayBridge!;
  await waitFor(() => muxUpgrades >= 1 && loginCalls === 1, 4_000);
  await waitFor(async () => core3!.relayBridge !== initialBridge && (await getStatus(core3!)).state === 'connected', 4_000);
  await waitFor(() => muxUpgrades >= 2, 4_000);
});

class FakeLanHandle implements LanConnectionHandle {
  open = true;
  sent: Buffer[] = [];
  closedCount = 0;
  onSend?: (frame: Buffer) => void;

  isOpen(): boolean {
    return this.open;
  }

  send(frame: Uint8Array): void {
    if (!this.open) return;
    const buf = Buffer.from(frame);
    this.sent.push(buf);
    this.onSend?.(buf);
  }

  close(): void {
    if (!this.open) return;
    this.open = false;
    this.closedCount += 1;
  }
}

test('selectLanEndpoints filters virtual/TUN/fake-IP interfaces and prioritizes physical RFC 1918', () => {
  const ipv4 = (address: string, internal = false): NetworkInterfaceInfo => ({
    address,
    netmask: '255.255.255.0',
    family: 'IPv4',
    mac: '00:00:00:00:00:00',
    internal,
    cidr: `${address}/24`,
  });
  const ipv6 = (address: string): NetworkInterfaceInfo => ({
    address,
    netmask: 'ffff:ffff:ffff:ffff::',
    family: 'IPv6',
    mac: '00:00:00:00:00:00',
    internal: false,
    scopeid: 0,
    cidr: `${address}/64`,
  });

  const ifaces: NodeJS.Dict<NetworkInterfaceInfo[]> = {
    lo0: [ipv4('127.0.0.1', true)],
    utun4: [ipv4('192.168.0.23')],
    utun7: [ipv4('198.18.0.1')],
    bridge100: [ipv4('192.168.128.1')],
    awdl0: [ipv4('169.254.1.2')],
    llw0: [ipv4('192.168.50.2')],
    anpi0: [ipv4('169.254.10.20')],
    vmnet8: [ipv4('172.16.99.1')],
    docker0: [ipv4('172.17.0.1')],
    'vEthernet (WSL)': [ipv4('172.25.0.1')],
    en0: [ipv6('fe80::1'), ipv4('169.254.2.3'), ipv4('0.0.0.0'), ipv4('198.19.0.5'), ipv4('172.16.102.215'), ipv4('100.64.0.10')],
    custom0: [ipv4('10.0.0.12'), ipv4('100.64.1.1')],
    wlan0: [ipv4('192.168.1.50')],
  };

  assert.deepEqual(selectLanEndpoints(ifaces, 45678, 8), [
    '172.16.102.215:45678',
    '192.168.1.50:45678',
    '10.0.0.12:45678',
    '100.64.0.10:45678',
    '100.64.1.1:45678',
  ]);
  assert.deepEqual(selectLanEndpoints(ifaces, 45678, 2), [
    '172.16.102.215:45678',
    '192.168.1.50:45678',
  ]);
  assert.deepEqual(selectLanEndpoints(ifaces, 0, 8), []);
});

test('DaemonRelayBridge prevents unauthenticated and idle LAN probes from preempting active LAN until business traffic', async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), 'tokenfly-lan-preempt-'));
  const manager = new SessionManager({ workspace });
  const daemon = loadOrCreateDaemonIdentity({ allowEphemeral: true });
  const store = new PairingStore();
  const pairing = new PairingManager({ deviceId: daemon.deviceId, keyPair: daemon.keyPair, store });
  t.after(async () => {
    pairing.close();
    store.close();
    manager.close();
    await rm(workspace, { recursive: true, force: true });
  });

  const { qr } = pairing.createInvite({ relayUrl: 'wss://relay.test', relayId: 'b'.repeat(32), ttlMs: 300_000 });
  const clientKeys = generateX25519KeyPair();
  const clientId = randomBytes(16).toString('hex');
  const pairClient = new ClientE2eeSession({ mode: 'pairing', qr, clientKeyPair: clientKeys, clientId, clientName: 'Pixel' });
  const pairDaemon = pairing.openSession('pairing');
  const step2 = pairClient.receiveFrame(pairDaemon.receiveFrame(pairClient.start()).outgoing[0]!);
  let pending = pairDaemon.getPendingPairing();
  for (const out of step2.outgoing) {
    const res = pairDaemon.receiveFrame(out);
    if (res.pendingPairing) pending = res.pendingPairing;
  }
  assert.ok(pending);
  const { record, outgoing: acceptFrames } = pending.confirm();
  for (const out of acceptFrames) pairClient.receiveFrame(out);
  const pinnedDaemonPublicKey = pairClient.getDaemonPublicKey()!;
  pairClient.close();
  pairDaemon.close();

  const relayClient = {
    relayUrl: 'https://relay.test',
    relayId: 'b'.repeat(32),
    connectMultiplex() {
      return new FakeRelaySocket() as unknown as WebSocket;
    },
    async connect() {
      return new FakeRelaySocket() as unknown as WebSocket;
    },
    async fetchIceServersWithMeta() {
      return { iceServers: [], ttlSeconds: 300 };
    },
  } as unknown as AuthenticatedRelayClient;

  const bridge = new DaemonRelayBridge({
    manager,
    pairing,
    relayClient,
    publicRelayUrl: 'wss://relay.test',
    enableLan: false,
    multiplex: true,
    heartbeatIntervalMs: 0,
  });
  t.after(() => bridge.close());
  bridge.start();

  const acceptLan = (bridge as unknown as {
    acceptLanConnection: (roomId: string, handle: LanConnectionHandle) => { onFrame: (frame: Buffer) => void; onClose: () => void } | null;
  }).acceptLanConnection.bind(bridge);

  const openAuthenticatedLan = async () => {
    const handle = new FakeLanHandle();
    const callbacks = acceptLan(record.roomId, handle);
    assert.ok(callbacks, 'expected reconnect room to accept LAN connection');
    const session = new ClientE2eeSession({
      mode: 'reconnect',
      deviceId: daemon.deviceId,
      pinnedDaemonPublicKey,
      clientKeyPair: clientKeys,
    });
    t.after(() => session.close());
    const receivedMessages: Array<Record<string, unknown>> = [];
    handle.onSend = (buf) => {
      const res = session.receiveFrame(buf);
      for (const reply of res.outgoing) callbacks.onFrame(Buffer.from(reply));
      if (res.businessMessage) {
        receivedMessages.push(JSON.parse(res.businessMessage.toString('utf8')) as Record<string, unknown>);
      }
    };
    callbacks.onFrame(Buffer.from(session.start()));
    await waitFor(() => session.getPhase() === 'authorized', 2_000);
    const sendPing = async (requestId: string) => {
      const payload = Buffer.from(JSON.stringify({ kind: 'request', requestId, method: 'transport.ping', params: {} }), 'utf8');
      for (const chunk of session.sendBusinessMessage(payload)) {
        callbacks.onFrame(Buffer.from(chunk));
      }
      await waitFor(() => receivedMessages.some((m) => m.requestId === requestId), 2_000);
      return receivedMessages.find((m) => m.requestId === requestId)!;
    };
    return { handle, callbacks, session, sendPing };
  };

  const lan1 = await openAuthenticatedLan();
  assert.equal(lan1.handle.open, true);

  // Unauthenticated probes (idle and malformed) must not disturb lan1.
  const unauthIdle = new FakeLanHandle();
  const unauthIdleCb = acceptLan(record.roomId, unauthIdle);
  assert.ok(unauthIdleCb);
  const unauthBad = new FakeLanHandle();
  const unauthBadCb = acceptLan(record.roomId, unauthBad);
  assert.ok(unauthBadCb);
  unauthBadCb.onFrame(Buffer.from([0xff, 0x00, 0x01, 0x02]));
  await waitFor(() => !unauthBad.open, 2_000);
  assert.equal(lan1.handle.open, true);

  // Authenticated idle sibling probe must remain pending without closing active lan1.
  const sibling = await openAuthenticatedLan();
  await delay(50);
  assert.equal(lan1.handle.open, true, 'idle authenticated sibling must not preempt active LAN');
  assert.equal(sibling.handle.open, true);

  const ping1 = await lan1.sendPing('ping-lan1');
  assert.equal(ping1.ok, true);

  // First business message on sibling promotes it and closes lan1.
  const pingSibling = await sibling.sendPing('ping-sibling');
  assert.equal(pingSibling.ok, true);
  assert.equal(sibling.handle.open, true);
  assert.equal(lan1.handle.open, false, 'promoted replacement LAN should close previous active LAN');
});
