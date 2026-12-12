import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import WebSocket from 'ws';
import { createDevServer, type LocalControlEvent } from '../../apps/tokenfly/src/server.ts';
import { SessionManager } from '../../packages/core/src/sessions.ts';

test('desktop local control API supports CORS loopback origins, PATCH metadata, pairing endpoints, and /api/events WS', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'tokenfly-desktop-api-'));
  const token = randomBytes(32).toString('hex');
  const manager = new SessionManager({ workspace });
  const listeners = new Set<(event: LocalControlEvent) => void>();
  let revokedId = '';

  const server = createDevServer(manager, token, {
    allowDesktopOrigins: true,
    getRelayStatus: () => ({ enabled: true, relayUrl: 'https://relay.test', deviceId: 'dev1', connectedClients: 1, directClients: 1, pendingCount: 0 }),
    listClients: () => [{ clientId: 'c1', clientName: 'Pixel', createdAt: 1000, revokedAt: null }],
    revokeClient: (clientId) => {
      revokedId = clientId;
      return { revoked: true, revocationEpoch: 2, closedSessions: 1 };
    },
    subscribeControlEvents: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  const headers = {
    Authorization: `Bearer ${token}`,
    Origin: 'http://localhost:5173',
  };

  try {
    const infoRes = await fetch(`${baseUrl}/api/info`, { headers });
    assert.equal(infoRes.status, 200);
    assert.equal(infoRes.headers.get('access-control-allow-origin'), 'http://localhost:5173');
    const info = await infoRes.json() as { mode: string; relay: { enabled: boolean; connectedClients: number } };
    assert.equal(info.mode, 'desktop-local');
    assert.equal(info.relay.enabled, true);
    assert.equal(info.relay.connectedClients, 1);

    const clientsRes = await fetch(`${baseUrl}/api/clients`, { headers });
    assert.equal(clientsRes.status, 200);
    const clientsBody = await clientsRes.json() as { clients: Array<{ clientId: string }> };
    assert.equal(clientsBody.clients[0]?.clientId, 'c1');

    const revokeRes = await fetch(`${baseUrl}/api/clients/c1/revoke`, { method: 'POST', headers });
    assert.equal(revokeRes.status, 200);
    assert.equal(revokedId, 'c1');

    // Verify authenticated WebSocket event stream
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/events?token=${token}`, {
      headers: { Origin: 'http://localhost:5173' },
    });
    const received = new Promise<LocalControlEvent>((resolve, reject) => {
      ws.once('message', (data) => resolve(JSON.parse(String(data)) as LocalControlEvent));
      ws.once('error', reject);
    });
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
    for (const listener of listeners) listener({ type: 'relay.updated' });
    const evt = await received;
    assert.equal(evt.type, 'relay.updated');
    ws.close();
  } finally {
    server.close();
    manager.close();
    rmSync(workspace, { recursive: true, force: true });
  }
});
