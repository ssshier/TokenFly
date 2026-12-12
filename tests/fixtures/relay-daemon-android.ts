import { createServer } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Socket } from 'node:net';
import { fileURLToPath } from 'node:url';
import { DaemonRelayBridge, type HostPendingPairing } from '../../apps/tokenfly/src/relay-bridge.ts';
import { renderPairingQrPng } from '../../apps/tokenfly/src/qr-terminal.ts';
import { createAuthenticatedDevelopmentRelay } from '../../apps/relay/src/authenticated.ts';
import { SessionManager } from '../../packages/core/src/sessions.ts';
import {
  PairingManager,
  PairingStore,
  encodeCompactPairingQrUri,
  loadOrCreateDaemonIdentity,
} from '../../packages/crypto/src/index.ts';
import {
  AuthenticatedDevelopmentRelayClient,
  RelayRoutingIdentity,
} from '../../packages/relay-client/src/client.ts';

// Test-only fixture wiring Authenticated Relay + DaemonRelayBridge + SessionManager (fake-agent).
const workspaceDir = mkdtempSync(join(tmpdir(), 'tokenfly-android-e2ee-'));
writeFileSync(join(workspaceDir, 'README.txt'), 'hello from remote workspace', 'utf8');
const fakeAgent = fileURLToPath(new URL('./fake-agent.mjs', import.meta.url));
const command = { command: process.execPath, args: [fakeAgent] };
const manager = new SessionManager({
  workspace: workspaceDir,
  commands: { codex: command, omp: command },
});

const adminToken = 'e'.repeat(64);
const androidRelayHost = process.env.TOKENFLY_ANDROID_FIXTURE_HOST ?? '10.0.2.2';
const relay = createAuthenticatedDevelopmentRelay({ adminToken });
const relayConnections = new Set<Socket>();
let relayOffline = false;
relay.server.on('connection', (socket) => {
  if (relayOffline) { socket.destroy(); return; }
  relayConnections.add(socket);
  socket.once('close', () => relayConnections.delete(socket));
});
relay.server.listen(8792, '127.0.0.1', async () => {
  const daemonIdentity = loadOrCreateDaemonIdentity({ allowEphemeral: true });
  const store = new PairingStore();
  const pairing = new PairingManager({
    deviceId: daemonIdentity.deviceId,
    keyPair: daemonIdentity.keyPair,
    store,
  });
  const routing = RelayRoutingIdentity.temporary();
  const relayClient = new AuthenticatedDevelopmentRelayClient('http://127.0.0.1:8792', relay.relayId, routing);
  await relayClient.register(adminToken);

  const pendingList: HostPendingPairing[] = [];
  const createBridge = () => new DaemonRelayBridge({
    manager, pairing, relayClient, publicRelayUrl: `ws://${androidRelayHost}:8792`, reconnectBaseMs: 25,
    onPendingPairing: (p) => pendingList.push(p),
  });
  let bridge = createBridge();
  let bridgeRunning = true;
  bridge.start();

  const control = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const sendJson = (status: number, body: unknown) => {
      const data = JSON.stringify(body);
      res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) });
      res.end(data);
    };

    if (req.method === 'POST' && url.pathname === '/relay/offline') {
      relayOffline = true;
      for (const socket of relayConnections) socket.destroy();
      sendJson(200, { offline: true });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/relay/online') {
      relayOffline = false;
      sendJson(200, { offline: false });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/bridge/status') {
      sendJson(200, bridge.getStatus());
      return;
    }

    if (req.method === 'POST' && url.pathname === '/bridge/stop') {
      if (bridgeRunning) bridge.close();
      bridgeRunning = false;
      sendJson(200, { running: false });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/bridge/start') {
      if (!bridgeRunning) {
        bridge = createBridge();
        bridge.start();
        bridgeRunning = true;
      }
      sendJson(200, { running: true });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/invite') {
      const { qr, uri } = bridge.createPairingInvite();
      sendJson(200, { qrUri: uri, deviceId: qr.deviceId, adminToken });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/one-scan-invite') {
      void bridge.createOneScanPairingInvite(adminToken)
        .then(({ qr }) => sendJson(200, { qrUri: encodeCompactPairingQrUri(qr) }))
        .catch((error: unknown) => sendJson(500, { error: error instanceof Error ? error.message : 'Pairing failed' }));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/one-scan-png') {
      void bridge.createOneScanPairingInvite(adminToken)
        .then(({ qr }) => renderPairingQrPng(encodeCompactPairingQrUri(qr)))
        .then((png) => { res.writeHead(200, { 'content-type': 'image/png', 'content-length': png.length }); res.end(png); })
        .catch((error: unknown) => sendJson(500, { error: error instanceof Error ? error.message : 'Pairing failed' }));
      return;
    }

    if (req.method === 'GET' && url.pathname === '/pending') {
      sendJson(200, {
        pending: bridge.listPendingPairings().map((p) => ({
          pendingId: p.pendingId,
          clientId: p.clientId,
          verificationCode: p.verificationCode,
        })),
      });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/confirm-latest') {
      const target = bridge.listPendingPairings().at(-1);
      if (!target) { sendJson(404, { error: 'No pending pairing' }); return; }
      const rec = target.accept();
      sendJson(200, { clientId: rec.clientId, roomId: rec.roomId, verificationCode: target.verificationCode });
      return;
    }

    const revokeMatch = /^\/revoke\/([0-9a-f]{32})$/.exec(url.pathname);
    if (req.method === 'POST' && revokeMatch) {
      sendJson(200, bridge.revokeClient(revokeMatch[1]));
      return;
    }

    sendJson(404, { error: 'Not found' });
  });

  control.listen(8793, '127.0.0.1', () => {
    console.log('Android Relay+E2EE+Daemon fixture ready on relay=8792 control=8793');
  });

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      control.close();
      bridge.close();
      pairing.close();
      store.close();
      manager.close();
      void relay.close();
      rmSync(workspaceDir, { recursive: true, force: true });
    });
  }
});
