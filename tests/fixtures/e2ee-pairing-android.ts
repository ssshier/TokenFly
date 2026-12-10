import { createServer } from 'node:http';
import { createServer as createTcpServer, type Socket } from 'node:net';
import {
  PairingManager,
  PairingStore,
  loadOrCreateDaemonIdentity,
  type DaemonE2eeSession,
} from '../../packages/crypto/src/index.ts';

// Test-only loopback fixture for Android E2EE & pairing interop.
// All keys and invites are ephemeral and stay in memory.
const identity = loadOrCreateDaemonIdentity({ allowEphemeral: true });
const store = new PairingStore();
const manager = new PairingManager({
  deviceId: identity.deviceId,
  keyPair: identity.keyPair,
  store,
});

const sessions = new Set<{ socket: Socket; session: DaemonE2eeSession }>();

function sendFrame(socket: Socket, frame: Buffer): void {
  const header = Buffer.allocUnsafe(4);
  header.writeUInt32BE(frame.byteLength, 0);
  socket.write(Buffer.concat([header, frame]));
}

const tcpServer = createTcpServer((socket) => {
  socket.setTimeout(15_000, () => socket.destroy());
  let modeByte: number | null = null;
  let session: DaemonE2eeSession | null = null;
  let entry: { socket: Socket; session: DaemonE2eeSession } | null = null;
  let pending = Buffer.alloc(0);

  socket.on('data', (chunk) => {
    pending = Buffer.concat([pending, chunk]);
    try {
      if (modeByte === null) {
        if (pending.byteLength < 1) return;
        modeByte = pending[0];
        pending = pending.subarray(1);
        if (modeByte !== 0 && modeByte !== 1) throw new Error('Invalid mode');
        session = manager.openSession(modeByte === 0 ? 'pairing' : 'reconnect');
        entry = { socket, session };
        sessions.add(entry);
      }

      while (pending.byteLength >= 4) {
        const len = pending.readUInt32BE(0);
        if (len < 1 || len > 60 * 1024) throw new Error('Invalid frame length');
        if (pending.byteLength < 4 + len) break;
        const frame = pending.subarray(4, 4 + len);
        pending = pending.subarray(4 + len);
        const result = session!.receiveFrame(frame);
        for (const out of result.outgoing) sendFrame(socket, out);
        if (result.businessMessage) {
          for (const out of session!.sendBusinessMessage(result.businessMessage)) {
            sendFrame(socket, out);
          }
        }
      }
    } catch {
      session?.close();
      socket.destroy();
    }
  });

  const cleanup = () => {
    if (entry) sessions.delete(entry);
    session?.close();
  };
  socket.on('close', cleanup);
  socket.on('error', cleanup);
});

const httpServer = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  const sendJson = (status: number, body: unknown) => {
    const data = JSON.stringify(body);
    res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) });
    res.end(data);
  };

  if (req.method === 'POST' && url.pathname === '/invite') {
    const { qr, uri } = manager.createInvite({ relayUrl: 'wss://relay.example.com/ws', relayId: 'a'.repeat(32) });
    sendJson(200, { qrUri: uri, deviceId: qr.deviceId, daemonKeyFp: qr.daemonKeyFp });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/pending') {
    const pendingList = Array.from(sessions)
      .map((item) => item.session.getPendingPairing())
      .filter((p) => p !== null);
    sendJson(200, {
      pending: pendingList.map((p) => ({
        pendingId: p.pendingId,
        clientId: p.clientId,
        clientName: p.clientName,
        verificationCode: p.verificationCode,
      })),
    });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/confirm-latest') {
    const target = Array.from(sessions).find((item) => item.session.getPendingPairing() !== null);
    const pending = target?.session.getPendingPairing();
    if (!target || !pending) {
      sendJson(404, { error: 'No pending pairing' });
      return;
    }
    const { record, outgoing } = pending.confirm();
    for (const out of outgoing) sendFrame(target.socket, out);
    sendJson(200, { clientId: record.clientId, verificationCode: pending.verificationCode });
    return;
  }

  const revokeMatch = /^\/revoke\/([0-9a-f]{32})$/.exec(url.pathname);
  if (req.method === 'POST' && revokeMatch) {
    const result = manager.revokeClient(revokeMatch[1]);
    for (const item of sessions) {
      if (item.session.getPhase() === 'closed') item.socket.destroy();
    }
    sendJson(200, result);
    return;
  }

  sendJson(404, { error: 'Not found' });
});

tcpServer.listen(18790, '127.0.0.1', () => console.log('E2EE interop TCP fixture listening on 127.0.0.1:18790'));
httpServer.listen(18791, '127.0.0.1', () => console.log('E2EE interop HTTP control listening on 127.0.0.1:18791'));

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    manager.close();
    store.close();
    tcpServer.close();
    httpServer.close();
  });
}
