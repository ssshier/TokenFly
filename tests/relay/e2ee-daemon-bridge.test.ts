import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { after } from 'node:test';
import WebSocket from 'ws';
import rtc from 'node-datachannel';
import { DaemonRelayBridge, type HostPendingPairing } from '../../apps/tokenfly/src/relay-bridge.ts';
import { createAuthenticatedDevelopmentRelay } from '../../apps/relay/src/authenticated.ts';
import { SessionManager } from '../../packages/core/src/sessions.ts';
import {
  ClientE2eeSession,
  PairingManager,
  PairingStore,
  generateX25519KeyPair,
  loadOrCreateDaemonIdentity,
} from '../../packages/crypto/src/index.ts';
import {
  type AuthenticatedRelayClient,
  AuthenticatedDevelopmentRelayClient,
  RelayRoutingIdentity,
} from '../../packages/relay-client/src/client.ts';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

after(() => rtc.cleanup());

test('closing a bridge during relay connection safely terminates the pending socket', async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), 'tokenfly-relay-close-'));
  const manager = new SessionManager({ workspace });
  const identity = loadOrCreateDaemonIdentity({ allowEphemeral: true });
  const store = new PairingStore();
  const pairing = new PairingManager({ deviceId: identity.deviceId, keyPair: identity.keyPair, store });
  const pending = deferred<WebSocket>();
  const relayClient = {
    relayId: 'a'.repeat(32),
    wsBaseUrl: 'ws://127.0.0.1:1234',
    connect: () => pending.promise,
  } as unknown as AuthenticatedRelayClient;
  const bridge = new DaemonRelayBridge({ manager, pairing, relayClient });
  t.after(async () => {
    bridge.close();
    pairing.close();
    store.close();
    manager.close();
    await rm(workspace, { recursive: true, force: true });
  });

  const socket = new EventEmitter() as WebSocket;
  let terminated = false;
  socket.terminate = () => {
    terminated = true;
    queueMicrotask(() => socket.emit('error', new Error('Socket closed before opening')));
  };
  bridge.createPairingInvite();
  bridge.close();
  pending.resolve(socket);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(terminated, true);
});

async function withDeadline<T>(promise: Promise<T>, message: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([promise, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(message)), 5_000); })]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

class TestRemoteRpcClient {
  private readonly socket: WebSocket;
  private readonly e2ee: ClientE2eeSession;
  private readonly pendingResponses = new Map<string, { resolve: (value: unknown) => void; reject: (err: Error) => void }>();
  private readonly events: Array<{ sessionId: string; revision: number; type: string }> = [];
  private readonly peerOfflineWaiters: Array<() => void> = [];
  private authPromise: Promise<{ verificationCode?: string }>;
  private closed = false;

  constructor(socket: WebSocket, e2ee: ClientE2eeSession, authTimeoutMs = 3_000) {
    this.socket = socket;
    this.e2ee = e2ee;

    this.authPromise = new Promise((resolve, reject) => {
      let peerOnline = false;
      let started = false;
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error('Timed out waiting for E2EE authorization'));
          this.close();
        }
      }, authTimeoutMs);
      timer.unref();
      const finishResolve = (value: { verificationCode?: string }) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      };
      const finishReject = (err: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      };

      const tryStart = () => {
        if (!started && peerOnline && socket.readyState === WebSocket.OPEN) {
          started = true;
          socket.send(e2ee.start(), { binary: true });
        }
      };

      socket.on('open', tryStart);
      socket.on('message', (data, isBinary) => {
        if (!isBinary) {
          const ctrl = JSON.parse(String(data)) as { type?: string };
          if (ctrl.type === 'peer-online') {
            peerOnline = true;
            tryStart();
          } else if (ctrl.type === 'peer-offline') {
            for (const w of this.peerOfflineWaiters.splice(0)) w();
            const err = new Error('Peer offline');
            finishReject(err);
            this.failAll(err);
          } else if (ctrl.type === 'peer-unavailable') {
            const err = new Error('Peer unavailable');
            finishReject(err);
            this.failAll(err);
          }
          return;
        }
        try {
          const frame = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
          const res = e2ee.receiveFrame(frame);
          for (const out of res.outgoing) socket.send(out, { binary: true });
          if (res.authorized) {
            finishResolve({ verificationCode: e2ee.getVerificationCode() ?? undefined });
          }
          if (res.businessMessage) {
            const msg = JSON.parse(res.businessMessage.toString('utf8')) as {
              kind?: string;
              requestId?: string;
              ok?: boolean;
              result?: unknown;
              error?: { message?: string };
              sessionId?: string;
              revision?: number;
              type?: string;
            };
            if (msg.kind === 'response' && msg.requestId) {
              const waiter = this.pendingResponses.get(msg.requestId);
              if (waiter) {
                this.pendingResponses.delete(msg.requestId);
                if (msg.ok) waiter.resolve(msg.result);
                else waiter.reject(new Error(msg.error?.message ?? 'RPC failed'));
              }
            } else if (msg.kind === 'event' && msg.sessionId && typeof msg.revision === 'number' && msg.type) {
              this.events.push({ sessionId: msg.sessionId, revision: msg.revision, type: msg.type });
            }
          }
        } catch (error) {
          const err = error instanceof Error ? error : new Error('E2EE error');
          finishReject(err);
          this.failAll(err);
          socket.close();
        }
      });
      socket.on('close', () => {
        const err = new Error('Connection closed');
        finishReject(err);
        this.failAll(err);
      });
      socket.on('error', (error) => {
        finishReject(error);
        this.failAll(error);
      });
    });
  }

  waitForPeerOffline(): Promise<void> {
    return new Promise((resolve) => {
      this.peerOfflineWaiters.push(resolve);
    });
  }

  waitForAuthorized(): Promise<{ verificationCode?: string }> {
    return this.authPromise;
  }

  async call<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const requestId = randomUUID();
    const payload = Buffer.from(JSON.stringify({ kind: 'request', requestId, method, params }), 'utf8');
    const frames = this.e2ee.sendBusinessMessage(payload);
    return await new Promise<T>((resolve, reject) => {
      this.pendingResponses.set(requestId, { resolve: (v) => resolve(v as T), reject });
      for (const frame of frames) this.socket.send(frame, { binary: true });
    });
  }

  receivedEvents(): Array<{ sessionId: string; revision: number; type: string }> {
    return [...this.events];
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.e2ee.close();
    this.socket.close();
  }

  private failAll(error: Error): void {
    for (const waiter of this.pendingResponses.values()) waiter.reject(error);
    this.pendingResponses.clear();
  }
}

test('runs full ACP session, workspace read, reconnect, and revocation over E2EE authenticated relay', async (t) => {
  const workspaceDir = await mkdtemp(join(tmpdir(), 'tokenfly-e2ee-ws-'));
  await writeFile(join(workspaceDir, 'notes.txt'), 'remote e2ee workspace');
  const fixture = fileURLToPath(new URL('../fixtures/fake-agent.mjs', import.meta.url));
  const manager = new SessionManager({
    workspace: workspaceDir,
    commands: { codex: { command: process.execPath, args: [fixture] } },
  });

  const adminToken = 'c'.repeat(64);
  const relay = createAuthenticatedDevelopmentRelay({
    adminToken,
    adminAccount: { username: 'admin@tokenfly.test', password: 'TestAdminPassword123!' },
  });
  relay.server.listen(0, '127.0.0.1');
  await once(relay.server, 'listening');
  const addr = relay.server.address();
  assert.ok(addr && typeof addr !== 'string');
  const relayUrl = `http://127.0.0.1:${addr.port}`;

  const daemonIdentity = loadOrCreateDaemonIdentity({ allowEphemeral: true });
  const pairingStore = new PairingStore();
  const pairing = new PairingManager({ deviceId: daemonIdentity.deviceId, keyPair: daemonIdentity.keyPair, store: pairingStore });
  const daemonRouting = RelayRoutingIdentity.temporary();
  const daemonRelayClient = new AuthenticatedDevelopmentRelayClient(relayUrl, relay.relayId, daemonRouting);
  await daemonRelayClient.register(adminToken);

  let latestPending: HostPendingPairing | null = null;
  const pendingArrived = new Promise<HostPendingPairing>((resolve) => {
    // Resolved inside bridge callback below.
    void resolve;
  });
  void pendingArrived;

  let notifyPending: ((p: HostPendingPairing) => void) | null = null;
  const bridge = new DaemonRelayBridge({
    manager,
    pairing,
    relayClient: daemonRelayClient,
    reconnectBaseMs: 25,
    onPendingPairing: (pending) => {
      latestPending = pending;
      notifyPending?.(pending);
    },
  });
  bridge.start();

  t.after(async () => {
    bridge.close();
    pairing.close();
    pairingStore.close();
    manager.close();
    await relay.close();
    await rm(workspaceDir, { recursive: true, force: true });
  });

  const { qr } = bridge.createPairingInvite();
  const clientRouting = RelayRoutingIdentity.temporary();
  const clientRelay = new AuthenticatedDevelopmentRelayClient(relayUrl, relay.relayId, clientRouting);
  await clientRelay.register(adminToken);

  const clientKeys = generateX25519KeyPair();
  const clientId = randomBytes(16).toString('hex');
  const pairE2ee = new ClientE2eeSession({
    mode: 'pairing',
    qr,
    clientKeyPair: clientKeys,
    clientId,
    clientName: 'Test Android',
    routingEndpointId: clientRouting.endpointId,
  });

  const pendingPromise = new Promise<HostPendingPairing>((resolve) => {
    if (latestPending) resolve(latestPending);
    else notifyPending = resolve;
  });
  const pairSocket = await clientRelay.connect(qr.roomId, 'b');
  const pairClient = new TestRemoteRpcClient(pairSocket, pairE2ee);
  const hostPending = await pendingPromise;
  assert.equal(hostPending.verificationCode, pairE2ee.getVerificationCode());

  // Accept pairing on Daemon -> client becomes authorized and receives dedicated roomId.
  const record = hostPending.accept();
  await pairClient.waitForAuthorized();
  const controlRoomId = pairE2ee.getRoomId();
  assert.equal(controlRoomId, record.roomId);

  // Execute remote RPC calls over E2EE tunnel.
  const hello = await pairClient.call<{ workspace: string; deviceId: string }>('system.hello');
  assert.equal(hello.deviceId, daemonIdentity.deviceId);

  const fileRes = await pairClient.call<{ content: string }>('workspace.file', { path: 'notes.txt' });
  assert.equal(fileRes.content, 'remote e2ee workspace');

  const created = await pairClient.call<{ session: { id: string; status: string } }>('sessions.create', {
    agent: 'codex',
    operationId: 'remote_create_01',
  });
  assert.equal(created.session.status, 'idle');

  const prompted = await pairClient.call<{ accepted: boolean }>('turns.prompt', {
    sessionId: created.session.id,
    operationId: 'remote_prompt_01',
    text: 'approval',
  });
  assert.equal(prompted.accepted, true);

  // Wait for fake-agent approval request and respond over E2EE tunnel.
  let sessionId = created.session.id;
  let approvalId: string | null = null;
  for (let i = 0; i < 40; i++) {
    const view = await pairClient.call<{ session: { status: string; approvals: Array<{ id: string; options: Array<{ optionId: string }> }> } }>('sessions.get', { sessionId });
    if (view.session.approvals.length > 0) {
      approvalId = view.session.approvals[0].id;
      const optionId = view.session.approvals[0].options[0].optionId;
      await pairClient.call('approvals.respond', { sessionId, approvalId, optionId });
      break;
    }
    await new Promise((r) => setTimeout(r, 30));
  }
  assert.ok(approvalId);
  assert.ok(pairClient.receivedEvents().some((e) => e.sessionId === sessionId));

  // Wait for turn completion before disconnecting client.
  for (let i = 0; i < 40; i++) {
    const view = await pairClient.call<{ session: { status: string } }>('sessions.get', { sessionId });
    if (view.session.status === 'idle') break;
    await new Promise((r) => setTimeout(r, 30));
  }

  const pinnedDaemonKey = pairE2ee.getDaemonPublicKey()!;
  pairClient.close();

  // Reconnect via dedicated client roomId without losing Daemon session state.
  const reconnectE2ee = new ClientE2eeSession({
    mode: 'reconnect',
    deviceId: daemonIdentity.deviceId,
    pinnedDaemonPublicKey: pinnedDaemonKey,
    clientKeyPair: clientKeys,
  });
  const reconnectSocket = await clientRelay.connect(record.roomId, 'b');
  const reconnectClient = new TestRemoteRpcClient(reconnectSocket, reconnectE2ee);
  await reconnectClient.waitForAuthorized();
  const list = await reconnectClient.call<{ sessions: Array<{ id: string; status: string }> }>('sessions.list');
  assert.equal(list.sessions.length, 1);
  assert.equal(list.sessions[0].id, sessionId);

  // Signal through the authorized Noise relay, then establish an independent Noise tunnel
  // over an ordered WebRTC DataChannel. Closing it leaves the relay usable as a fallback.
  const adminLogin = await fetch(`${relayUrl}/api/v1/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin@tokenfly.test', password: 'TestAdminPassword123!' }),
  });
  const { token: adminSession } = await adminLogin.json() as { token: string };
  const iceUpdate = await fetch(`${relayUrl}/api/v1/admin/ice-config`, {
    method: 'PUT', headers: { 'content-type': 'application/json', authorization: `Bearer ${adminSession}` },
    body: JSON.stringify({ stunUrls: [], enableDefaultStun: false, turn: { mode: 'none' } }),
  });
  assert.equal(iceUpdate.status, 200);
  const rtcConfig = await reconnectClient.call<{ iceServers: Array<{ urls: string[] }> }>('transport.webrtcConfig');
  assert.deepEqual(rtcConfig.iceServers, [], 'an explicit empty ICE configuration must not add public STUN servers');
  const peer = new rtc.PeerConnection('test-client', { iceServers: [], maxMessageSize: 64 * 1024 });
  const directNoise = new ClientE2eeSession({ mode: 'reconnect', deviceId: daemonIdentity.deviceId, pinnedDaemonPublicKey: pinnedDaemonKey, clientKeyPair: clientKeys });
  const directAuthorized = deferred<void>();
  const directResponse = deferred<{ workspace: string }>();
  const gathering = new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('ICE gathering timed out')), 5_000);
    peer.onGatheringStateChange((state) => {
      if (state === 'complete') { clearTimeout(timer); resolve(peer.localDescription()!.sdp); }
    });
  });
  const channel = peer.createDataChannel('tokenfly-e2ee-v1');
  let directClosed = false;
  const closeDirect = () => {
    if (directClosed) return;
    directClosed = true;
    channel.close();
    peer.close();
    directNoise.close();
  };
  t.after(closeDirect);
  channel.onOpen(() => { channel.sendMessageBinary(directNoise.start()); });
  channel.onMessage((data) => {
    try {
      if (typeof data === 'string') throw new Error('Unexpected plaintext frame');
      const result = directNoise.receiveFrame(Buffer.isBuffer(data) ? data : Buffer.from(data));
      for (const frame of result.outgoing) channel.sendMessageBinary(frame);
      if (result.authorized) directAuthorized.resolve();
      if (result.businessMessage) {
        const msg = JSON.parse(result.businessMessage.toString('utf8')) as { kind: string; requestId?: string; result?: { workspace: string } };
        if (msg.kind === 'response' && msg.requestId === 'direct_hello_1' && msg.result) directResponse.resolve(msg.result);
      }
    } catch (error) { directAuthorized.reject(error); directResponse.reject(error); }
  });
  const offer = await gathering;
  const { sdp: answer } = await reconnectClient.call<{ sdp: string }>('transport.webrtcOffer', { sdp: offer, directOnly: true });
  peer.setRemoteDescription(answer, 'answer');
  await withDeadline(directAuthorized.promise, 'Direct Noise authorization timed out');
  const directRequest = Buffer.from(JSON.stringify({ kind: 'request', requestId: 'direct_hello_1', method: 'system.hello', params: {} }));
  for (const frame of directNoise.sendBusinessMessage(directRequest)) {
    assert.equal(frame.includes(Buffer.from('system.hello')), false);
    channel.sendMessageBinary(frame);
  }
  const helloDirect = await withDeadline(directResponse.promise, 'Direct RPC timed out');
  assert.equal(helloDirect.workspace, manager.workspace);
  closeDirect();
  assert.equal((await reconnectClient.call<{ sessions: unknown[] }>('sessions.list')).sessions.length, 1);

  // Revoking client kills live Daemon session (causing peer-offline) and rejects subsequent reconnect.
  const offlinePromise = reconnectClient.waitForPeerOffline();
  const revoked = bridge.revokeClient(clientId);
  assert.equal(revoked.revoked, true);
  // The direct channel closes asynchronously, so it may still be registered
  // alongside the relay session when revocation runs.
  assert.ok(revoked.closedSessions >= 1 && revoked.closedSessions <= 2);
  await offlinePromise;
  reconnectClient.close();

  // Even if a revoked client dials a room, Daemon rejects it and never authorizes.
  const rejectedE2ee = new ClientE2eeSession({
    mode: 'reconnect',
    deviceId: daemonIdentity.deviceId,
    pinnedDaemonPublicKey: pinnedDaemonKey,
    clientKeyPair: clientKeys,
  });
  const rejectedSocket = await clientRelay.connect(record.roomId, 'b');
  const rejectedClient = new TestRemoteRpcClient(rejectedSocket, rejectedE2ee, 500);
  await assert.rejects(rejectedClient.waitForAuthorized());
  rejectedClient.close();
});

test('re-pairs a revoked phone via one-scan QR while keeping old room invalid and surfacing key-mismatch errors', async (t) => {
  const workspaceDir = await mkdtemp(join(tmpdir(), 'tokenfly-repair-ws-'));
  const manager = new SessionManager({ workspace: workspaceDir });
  const adminToken = 'd'.repeat(64);
  const relay = createAuthenticatedDevelopmentRelay({ adminToken });
  relay.server.listen(0, '127.0.0.1');
  await once(relay.server, 'listening');
  const addr = relay.server.address();
  assert.ok(addr && typeof addr !== 'string');
  const relayUrl = `http://127.0.0.1:${addr.port}`;

  const daemonIdentity = loadOrCreateDaemonIdentity({ allowEphemeral: true });
  const pairingStore = new PairingStore();
  const pairing = new PairingManager({ deviceId: daemonIdentity.deviceId, keyPair: daemonIdentity.keyPair, store: pairingStore });
  const daemonRouting = RelayRoutingIdentity.temporary();
  const daemonRelayClient = new AuthenticatedDevelopmentRelayClient(relayUrl, relay.relayId, daemonRouting);
  await daemonRelayClient.register(adminToken);

  const bridge = new DaemonRelayBridge({
    manager,
    pairing,
    relayClient: daemonRelayClient,
    reconnectBaseMs: 25,
  });
  bridge.start();

  t.after(async () => {
    bridge.close();
    pairing.close();
    pairingStore.close();
    manager.close();
    await relay.close();
    await rm(workspaceDir, { recursive: true, force: true });
  });

  const clientRouting = RelayRoutingIdentity.temporary();
  const clientRelay = new AuthenticatedDevelopmentRelayClient(relayUrl, relay.relayId, clientRouting);
  const clientKeys = generateX25519KeyPair();
  const clientId = randomBytes(16).toString('hex');

  // 1. Initial one-scan pairing succeeds via auto-approve confirmPairing().
  const firstInvite = await bridge.createOneScanPairingInvite(adminToken);
  assert.ok(firstInvite.qr.enrollmentToken);
  await clientRelay.register(firstInvite.qr.enrollmentToken);
  const firstE2ee = new ClientE2eeSession({
    mode: 'pairing',
    qr: firstInvite.qr,
    clientKeyPair: clientKeys,
    clientId,
    clientName: 'Pixel 9',
    routingEndpointId: clientRouting.endpointId,
  });
  const firstClient = new TestRemoteRpcClient(await clientRelay.connect(firstInvite.qr.roomId, 'b'), firstE2ee);
  await firstClient.waitForAuthorized();
  const firstRoomId = firstE2ee.getRoomId()!;
  const pinnedDaemonKey = firstE2ee.getDaemonPublicKey()!;
  firstClient.close();

  // 2. Revoke BOTH Daemon pairing AND Relay routing endpoint.
  assert.equal(bridge.revokeClient(clientId).revoked, true);
  await daemonRelayClient.revokeEndpoint(adminToken, clientRouting.endpointId);

  // 3. Re-pair the SAME phone identity using a fresh one-scan QR invite.
  const secondInvite = await bridge.createOneScanPairingInvite(adminToken);
  assert.ok(secondInvite.qr.enrollmentToken);
  await clientRelay.register(secondInvite.qr.enrollmentToken);
  const secondE2ee = new ClientE2eeSession({
    mode: 'pairing',
    qr: secondInvite.qr,
    clientKeyPair: clientKeys,
    clientId,
    clientName: 'Pixel 9',
    routingEndpointId: clientRouting.endpointId,
  });
  const secondClient = new TestRemoteRpcClient(await clientRelay.connect(secondInvite.qr.roomId, 'b'), secondE2ee);
  await secondClient.waitForAuthorized();
  const secondRoomId = secondE2ee.getRoomId()!;
  assert.notEqual(secondRoomId, firstRoomId);
  secondClient.close();

  // 4. Reconnect works on the new room, while the old room remains permanently invalid.
  const newReconnectE2ee = new ClientE2eeSession({
    mode: 'reconnect',
    deviceId: daemonIdentity.deviceId,
    pinnedDaemonPublicKey: pinnedDaemonKey,
    clientKeyPair: clientKeys,
  });
  const newReconnect = new TestRemoteRpcClient(await clientRelay.connect(secondRoomId, 'b'), newReconnectE2ee);
  await newReconnect.waitForAuthorized();
  const hello = await newReconnect.call<{ deviceId: string }>('system.hello');
  assert.equal(hello.deviceId, daemonIdentity.deviceId);
  newReconnect.close();

  const oldReconnectE2ee = new ClientE2eeSession({
    mode: 'reconnect',
    deviceId: daemonIdentity.deviceId,
    pinnedDaemonPublicKey: pinnedDaemonKey,
    clientKeyPair: clientKeys,
  });
  const oldReconnect = new TestRemoteRpcClient(await clientRelay.connect(firstRoomId, 'b'), oldReconnectE2ee, 500);
  await assert.rejects(oldReconnect.waitForAuthorized());
  oldReconnect.close();

  // 5. A spoofed phone with the same clientId but different E2EE key receives an explicit pair_rejected error.
  const spoofInvite = await bridge.createOneScanPairingInvite(adminToken);
  assert.ok(spoofInvite.qr.enrollmentToken);
  const spoofRouting = RelayRoutingIdentity.temporary();
  const spoofRelay = new AuthenticatedDevelopmentRelayClient(relayUrl, relay.relayId, spoofRouting);
  await spoofRelay.register(spoofInvite.qr.enrollmentToken);
  const spoofE2ee = new ClientE2eeSession({
    mode: 'pairing',
    qr: spoofInvite.qr,
    clientKeyPair: generateX25519KeyPair(),
    clientId,
    clientName: 'Spoofed Phone',
    routingEndpointId: spoofRouting.endpointId,
  });
  const spoofClient = new TestRemoteRpcClient(await spoofRelay.connect(spoofInvite.qr.roomId, 'b'), spoofE2ee, 2_000);
  await assert.rejects(spoofClient.waitForAuthorized(), /different E2EE public key/i);
  spoofClient.close();
});
