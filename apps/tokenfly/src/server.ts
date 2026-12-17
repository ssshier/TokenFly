import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { hostname } from 'node:os';
import { WebSocketServer, type WebSocket } from 'ws';
import { isPermissionMode, type PromptAttachment, type SessionManager } from '../../../packages/core/src/sessions.ts';
import { MEDIA_METHODS } from '../../../packages/protocol/src/remote-rpc.ts';
import { AGENT_IDS, isAgentKind } from '../../../packages/protocol/src/agents.ts';
import { browseHostDirectories, WorkspaceBrowser } from '../../../packages/workspace/src/browser.ts';

const MAX_BODY_BYTES = 72 * 1024;
const MAX_PROMPT_BODY_BYTES = 15 * 1024 * 1024;

export type LocalControlEvent =
  | { type: 'session.updated'; sessionId: string; revision: number; status: string }
  | { type: 'pairing.pending'; pendingId: string; clientId: string; clientName: string; verificationCode: string; expiresAt: number }
  | { type: 'relay.updated' };

export type RelayConnectionState = 'disabled' | 'connecting' | 'connected' | 'reconnecting' | 'error';

export interface LocalRelayStatus {
  enabled: boolean;
  state?: RelayConnectionState;
  lastError?: string;
  relayUrl?: string;
  username?: string;
  hasSavedCredentials?: boolean;
  savedRelayUrl?: string;
  savedUsername?: string;
  deviceId?: string;
  connectedClients: number;
  directClients: number;
  pendingCount: number;
}

export interface LocalRelayConnectInput {
  url: string;
  publicUrl?: string;
  username: string;
  password: string;
  save?: boolean;
}

export interface LocalServerControlOptions {
  allowDesktopOrigins?: boolean;
  getRelayStatus?: () => LocalRelayStatus;
  connectRelay?: (input: LocalRelayConnectInput) => Promise<LocalRelayStatus>;
  disconnectRelay?: (options?: { clearCredentials?: boolean }) => Promise<LocalRelayStatus>;
  reconnectRelay?: () => LocalRelayStatus;
  createPairingInvite?: () => Promise<{
    inviteId: string;
    uri: string;
    qrDataUrl: string;
    expiresAt: number;
  }>;
  listPendingPairings?: () => Array<{
    pendingId: string;
    clientId: string;
    clientName: string;
    verificationCode: string;
    expiresAt: number;
  }>;
  acceptPendingPairing?: (pendingId: string) => { clientId: string; clientName: string };
  rejectPendingPairing?: (pendingId: string) => void;
  listClients?: () => Array<{ clientId: string; clientName: string; createdAt: number; revokedAt: number | null }>;
  revokeClient?: (clientId: string) => { revoked: boolean; revocationEpoch: number; closedSessions: number };
  deleteClient?: (clientId: string) => { deleted: boolean; revocationEpoch: number; closedSessions: number };
  clearRevokedClients?: () => { deletedCount: number; revocationEpoch: number };
  subscribeControlEvents?: (listener: (event: LocalControlEvent) => void) => () => void;
}

function equalToken(provided: string, expected: string): boolean {
  const left = Buffer.from(provided);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

function isAllowedDesktopOrigin(origin: string | undefined): boolean {
  if (!origin || origin === 'null') return true;
  if (origin.startsWith('file://') || origin.startsWith('app://')) return true;
  try {
    const parsed = new URL(origin);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:')
      && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost');
  } catch {
    return false;
  }
}

function json(response: ServerResponse, status: number, body: unknown, corsOrigin?: string): void {
  const content = JSON.stringify(body);
  const headers: Record<string, string | number> = {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'content-length': Buffer.byteLength(content),
  };
  if (corsOrigin) {
    headers['access-control-allow-origin'] = corsOrigin;
    headers['vary'] = 'Origin';
  }
  response.writeHead(status, headers);
  response.end(content);
}

async function readBody(request: IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<Record<string, unknown>> {
  if (!(request.headers['content-type'] ?? '').toLowerCase().startsWith('application/json')) throw new Error('JSON body required');
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.byteLength;
    if (size > maxBytes) throw new Error('Request too large');
    chunks.push(buffer);
  }
  const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid JSON body');
  return value as Record<string, unknown>;
}

/** Local loopback control plane API (HTTP + WebSocket events) for desktop clients and development. */
export function createDevServer(
  manager: SessionManager,
  token: string,
  control?: LocalServerControlOptions,
): Server {
  if (!/^[0-9a-f]{64}$/.test(token)) throw new Error('Development token must be 32 random bytes in hex');
  const browsers = new Map<string, WorkspaceBrowser>();
  const browserFor = (requested?: string | null): WorkspaceBrowser => {
    const resolved = manager.resolveWorkspace(requested || undefined);
    let instance = browsers.get(resolved);
    if (!instance) {
      instance = new WorkspaceBrowser(resolved);
      browsers.set(resolved, instance);
    }
    return instance;
  };

  const allowDesktopOrigins = control?.allowDesktopOrigins === true;
  const wss = new WebSocketServer({ noServer: true });
  const wsClients = new Set<WebSocket>();
  const wsAlive = new WeakSet<WebSocket>();
  const wsHeartbeatTimer = setInterval(() => {
    for (const ws of wsClients) {
      if (!wsAlive.has(ws)) {
        try { ws.terminate(); } catch { /* ignore */ }
        wsClients.delete(ws);
        continue;
      }
      wsAlive.delete(ws);
      if (ws.readyState === ws.OPEN) {
        try { ws.ping(); } catch { /* ignore */ }
      }
    }
  }, 20_000);
  wsHeartbeatTimer.unref();

  const broadcastEvent = (event: LocalControlEvent) => {
    if (wsClients.size === 0) return;
    const payload = JSON.stringify(event);
    for (const ws of wsClients) {
      if (ws.readyState === ws.OPEN) {
        try { ws.send(payload); } catch { /* ignore broken socket */ }
      }
    }
  };

  const unsubSessions = manager.subscribe((event) => {
    broadcastEvent({
      type: 'session.updated',
      sessionId: event.sessionId,
      revision: event.revision,
      status: event.status,
    });
  });
  const unsubControl = control?.subscribeControlEvents?.(broadcastEvent);

  const server = createServer(async (request, response) => {
    const host = (request.headers.host ?? '').split(':')[0]?.toLowerCase();
    const remote = request.socket.remoteAddress ?? '';
    const origin = request.headers.origin;
    const loopbackHost = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remote)
      && Boolean(host) && ['127.0.0.1', 'localhost', '10.0.2.2'].includes(host);

    const originAllowed = !origin || (allowDesktopOrigins && isAllowedDesktopOrigin(origin));
    if (!loopbackHost || !originAllowed) {
      json(response, 403, { error: 'Forbidden' });
      return;
    }

    const corsOrigin = allowDesktopOrigins && origin ? origin : undefined;
    if (request.method === 'OPTIONS' && corsOrigin) {
      response.writeHead(204, {
        'access-control-allow-origin': corsOrigin,
        'access-control-allow-methods': 'GET, POST, PATCH, DELETE, OPTIONS',
        'access-control-allow-headers': 'Authorization, Content-Type',
        'access-control-max-age': '600',
        'vary': 'Origin',
      });
      response.end();
      return;
    }

    const authorization = request.headers.authorization ?? '';
    if (!authorization.startsWith('Bearer ') || !equalToken(authorization.slice(7), token)) {
      json(response, 401, { error: 'Unauthorized' }, corsOrigin);
      return;
    }

    const reply = (status: number, body: unknown) => json(response, status, body, corsOrigin);
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const agentOptionsMatch = /^\/api\/agents\/([^/]+)\/(options|skills)$/.exec(url.pathname);
    const pairingActionMatch = /^\/api\/pairing\/([^/]+)\/(accept|reject)$/.exec(url.pathname);
    const revokeClientMatch = /^\/api\/clients\/([^/]+)\/revoke$/.exec(url.pathname);
    const deleteClientMatch = /^\/api\/clients\/([^/]+)$/.exec(url.pathname);

    try {
      if (request.method === 'GET' && url.pathname === '/api/info') {
        reply(200, {
          name: 'TokenFly',
          mode: allowDesktopOrigins ? 'desktop-local' : 'local-development',
          deviceName: hostname(),
          workspace: manager.workspace,
          workspaces: manager.listWorkspaces(),
          agents: AGENT_IDS,
          relay: control?.getRelayStatus?.() ?? { enabled: false, state: 'disabled', connectedClients: 0, directClients: 0, pendingCount: 0 },
        });
      } else if (request.method === 'GET' && url.pathname === '/api/relay/status') {
        reply(200, control?.getRelayStatus?.() ?? { enabled: false, state: 'disabled', connectedClients: 0, directClients: 0, pendingCount: 0 });
      } else if (request.method === 'POST' && url.pathname === '/api/relay/connect') {
        if (!control?.connectRelay) throw new Error('Relay connection is not supported');
        const body = await readBody(request);
        if (typeof body.url !== 'string' || !body.url.trim() || typeof body.username !== 'string' || !body.username.trim() || typeof body.password !== 'string' || !body.password) {
          throw new Error('url, username, and password are required');
        }
        const status = await control.connectRelay({
          url: body.url.trim(),
          publicUrl: typeof body.publicUrl === 'string' && body.publicUrl.trim() ? body.publicUrl.trim() : undefined,
          username: body.username.trim(),
          password: body.password,
          save: body.save === true,
        });
        reply(200, status);
      } else if (request.method === 'POST' && url.pathname === '/api/relay/disconnect') {
        if (!control?.disconnectRelay) throw new Error('Relay disconnection is not supported');
        const body = await readBody(request);
        const status = await control.disconnectRelay({ clearCredentials: body.clearCredentials === true });
        reply(200, status);
      } else if (request.method === 'POST' && url.pathname === '/api/relay/reconnect') {
        const status = control?.reconnectRelay ? control.reconnectRelay() : (control?.getRelayStatus?.() ?? { enabled: false, state: 'disabled', connectedClients: 0, directClients: 0, pendingCount: 0 });
        reply(200, status);
      } else if (request.method === 'POST' && url.pathname === '/api/pairing/invite') {
        if (!control?.createPairingInvite) throw new Error('Relay pairing is not configured');
        reply(200, await control.createPairingInvite());
      } else if (request.method === 'GET' && url.pathname === '/api/pairing/pending') {
        reply(200, { pending: control?.listPendingPairings?.() ?? [] });
      } else if (request.method === 'POST' && pairingActionMatch) {
        const [, pendingId, action] = pairingActionMatch;
        if (action === 'accept') {
          if (!control?.acceptPendingPairing) throw new Error('Relay pairing is not configured');
          reply(200, { client: control.acceptPendingPairing(pendingId) });
        } else {
          if (!control?.rejectPendingPairing) throw new Error('Relay pairing is not configured');
          control.rejectPendingPairing(pendingId);
          reply(200, { rejected: true });
        }
      } else if (request.method === 'GET' && url.pathname === '/api/clients') {
        reply(200, { clients: control?.listClients?.() ?? [] });
      } else if (request.method === 'POST' && url.pathname === '/api/clients/clear-revoked') {
        if (!control?.clearRevokedClients) throw new Error('Relay pairing is not configured');
        reply(200, control.clearRevokedClients());
      } else if (request.method === 'POST' && revokeClientMatch) {
        if (!control?.revokeClient) throw new Error('Relay pairing is not configured');
        reply(200, control.revokeClient(revokeClientMatch[1]));
      } else if (request.method === 'DELETE' && deleteClientMatch) {
        if (!control?.deleteClient) throw new Error('Relay pairing is not configured');
        reply(200, control.deleteClient(deleteClientMatch[1]));
      } else if (request.method === 'GET' && url.pathname === '/api/workspaces') {
        reply(200, { workspaces: manager.listWorkspaces() });
      } else if (request.method === 'GET' && url.pathname === '/api/workspaces/browse') {
        const listing = await browseHostDirectories({
          path: url.searchParams.get('path') ?? undefined,
          includeHidden: url.searchParams.get('includeHidden') === '1',
          defaultWorkspace: manager.workspace,
          registeredWorkspaces: manager.listWorkspaces(),
        });
        reply(200, listing);
      } else if (request.method === 'POST' && url.pathname === '/api/workspaces/register') {
        const body = await readBody(request);
        if (typeof body.path !== 'string' || !body.path.trim()) throw new Error('Directory path required');
        const workspace = manager.registerWorkspace(body.path);
        reply(200, { workspace, workspaces: manager.listWorkspaces() });
      } else if (request.method === 'POST' && url.pathname === '/api/workspaces/remove') {
        const body = await readBody(request);
        if (typeof body.path !== 'string' || !body.path.trim()) throw new Error('Directory path required');
        const workspaces = manager.removeWorkspace(body.path);
        reply(200, { workspaces });
      } else if (request.method === 'GET' && agentOptionsMatch) {
        const agent = agentOptionsMatch[1];
        if (!isAgentKind(agent)) throw new Error('Unsupported agent');
        const workspace = url.searchParams.get('workspace') ?? undefined;
        const refresh = url.searchParams.get('refresh') === '1';
        if (agentOptionsMatch[2] === 'skills') {
          const sessionId = url.searchParams.get('sessionId') ?? undefined;
          reply(200, { skills: await manager.listAgentSkills(agent, workspace, sessionId, refresh) });
        } else {
          reply(200, { options: await manager.probeAgentOptions(agent, workspace, refresh) });
        }
      } else if (request.method === 'GET' && url.pathname === '/api/sessions') {
        const sinceDeletedAt = Number(url.searchParams.get('sinceDeletedAt') ?? '0');
        reply(200, manager.getSyncList(Number.isFinite(sinceDeletedAt) && sinceDeletedAt > 0 ? sinceDeletedAt : 0));
      } else if (request.method === 'GET' && url.pathname === '/api/sessions/native') {
        const agent = url.searchParams.get('agent') ?? undefined;
        if (agent !== undefined && !isAgentKind(agent)) throw new Error('Unsupported agent');
        const result = await manager.discoverNativeSessions({
          agent,
          workspace: url.searchParams.get('workspace') ?? undefined,
          refresh: url.searchParams.get('refresh') === '1',
        });
        reply(200, result);
      } else if (request.method === 'POST' && url.pathname === '/api/sessions/import') {
        const body = await readBody(request);
        if (!isAgentKind(body.agent)) throw new Error('Unsupported agent');
        if (typeof body.agentSessionId !== 'string' || typeof body.workspace !== 'string') throw new Error('Invalid import params');
        const session = await manager.importNativeSession({
          agent: body.agent,
          agentSessionId: body.agentSessionId,
          workspace: body.workspace,
          title: typeof body.title === 'string' ? body.title : undefined,
          updatedAt: typeof body.updatedAt === 'number' ? body.updatedAt : undefined,
        });
        reply(200, { session });
      } else if (request.method === 'POST' && url.pathname === '/api/sessions/import-all') {
        const body = await readBody(request).catch(() => ({} as Record<string, unknown>));
        const agent = body.agent !== undefined ? (isAgentKind(body.agent) ? body.agent : (() => { throw new Error('Unsupported agent'); })()) : undefined;
        const workspace = typeof body.workspace === 'string' ? body.workspace : undefined;
        const refresh = body.refresh === true;
        reply(200, await manager.importAllNative({ agent, workspace, refresh }));
      } else if (request.method === 'POST' && url.pathname === '/api/media') {
        const body = await readBody(request, 720_000);
        if (!MEDIA_METHODS.some(method => method === body.method)) throw new Error('Unsupported media operation');
        reply(200, await manager.media(String(body.method), body));
      } else if (request.method === 'GET' && url.pathname === '/api/workspace/files') {
        reply(200, { entries: await browserFor(url.searchParams.get('workspace')).list(url.searchParams.get('path') ?? '') });
      } else if (request.method === 'GET' && url.pathname === '/api/workspace/file') {
        reply(200, await browserFor(url.searchParams.get('workspace')).read(url.searchParams.get('path') ?? ''));
      } else if (request.method === 'GET' && url.pathname === '/api/workspace/diff') {
        reply(200, await browserFor(url.searchParams.get('workspace')).diff());
      } else if (request.method === 'POST' && url.pathname === '/api/sessions') {
        const body = await readBody(request);
        if (!isAgentKind(body.agent)) throw new Error('Unsupported agent');
        if (typeof body.operationId !== 'string') throw new Error('Operation ID required');
        const workspace = typeof body.workspace === 'string' ? body.workspace : undefined;
        const config = body.config && typeof body.config === 'object' && !Array.isArray(body.config)
          ? body.config as Record<string, string>
          : undefined;
        const permissionMode = body.permissionMode !== undefined
          ? (isPermissionMode(body.permissionMode) ? body.permissionMode : (() => { throw new Error('Invalid permission mode'); })())
          : undefined;
        const session = await manager.create(body.agent, body.operationId, { workspace, config, permissionMode });
        reply(201, { session });
      } else {
        const match = /^\/api\/sessions\/([0-9a-f-]+)(?:\/(prompt|cancel|close|force-stop|resume|config|permission|sync|history|approvals)(?:\/([0-9a-f-]+))?)?$/.exec(url.pathname);
        if (!match) { reply(404, { error: 'Not found' }); return; }
        const [, id, action, approvalId] = match;
        if (request.method === 'GET' && !action) {
          reply(200, { session: manager.get(id) });
        } else if (request.method === 'PATCH' && !action) {
          const body = await readBody(request);
          const session = manager.updateMetadata(id, {
            ...(typeof body.title === 'string' ? { title: body.title } : {}),
            ...(typeof body.pinned === 'boolean' ? { pinned: body.pinned } : {}),
            ...(typeof body.archived === 'boolean' ? { archived: body.archived } : {}),
          });
          reply(200, { session });
        } else if (request.method === 'DELETE' && !action) {
          manager.deleteSession(id);
          reply(200, { deleted: true });
        } else if (request.method === 'GET' && action === 'sync') {
          const knownEpoch = url.searchParams.get('knownEpoch');
          const afterRevision = url.searchParams.get('afterRevision');
          const pageSize = url.searchParams.get('pageSize');
          reply(200, manager.syncSession(id, {
            knownEpoch: knownEpoch !== null ? Number(knownEpoch) : undefined,
            afterRevision: afterRevision !== null ? Number(afterRevision) : undefined,
            pageSize: pageSize !== null ? Number(pageSize) : undefined,
          }));
        } else if (request.method === 'GET' && action === 'history') {
          const projectionEpoch = Number(url.searchParams.get('projectionEpoch') ?? '0');
          const beforeSequence = Number(url.searchParams.get('beforeSequence') ?? '0');
          const limitParam = url.searchParams.get('limit');
          reply(200, manager.getHistoryPage(id, projectionEpoch, beforeSequence, limitParam !== null ? Number(limitParam) : undefined));
        } else if (request.method === 'POST' && action === 'config') {
          const body = await readBody(request);
          if (typeof body.configId !== 'string' || typeof body.value !== 'string') throw new Error('Invalid config update');
          reply(200, { session: await manager.setConfigOption(id, body.configId, body.value) });
        } else if (request.method === 'POST' && action === 'permission') {
          const body = await readBody(request);
          if (!isPermissionMode(body.mode)) throw new Error('Invalid permission mode');
          reply(200, { session: manager.setPermissionMode(id, body.mode) });
        } else if (request.method === 'POST' && action === 'prompt') {
          const body = await readBody(request, MAX_PROMPT_BODY_BYTES);
          if (typeof body.operationId !== 'string' || typeof body.text !== 'string') throw new Error('Invalid prompt');
          const attachments = Array.isArray(body.attachments) ? body.attachments as PromptAttachment[] : [];
          reply(202, manager.prompt(id, body.operationId, body.text, attachments));
        } else if (request.method === 'POST' && action === 'cancel') {
          manager.cancel(id);
          reply(202, { accepted: true });
        } else if (request.method === 'POST' && action === 'close') {
          manager.closeSession(id);
          reply(202, { accepted: true });
        } else if (request.method === 'POST' && action === 'force-stop') {
          manager.forceStop(id);
          reply(202, { accepted: true });
        } else if (request.method === 'POST' && action === 'resume') {
          reply(200, { session: await manager.resume(id) });
        } else if (request.method === 'POST' && action === 'approvals' && approvalId) {
          const body = await readBody(request);
          if (typeof body.optionId !== 'string') throw new Error('Invalid approval option');
          manager.approve(id, approvalId, body.optionId);
          reply(202, { accepted: true });
        } else {
          reply(404, { error: 'Not found' });
        }
      }
    } catch (error) {
      // Do not echo upstream errors, paths, or process output to unauthenticated logs.
      const message = error instanceof Error ? error.message : 'Request failed';
      reply(message === 'Session not found' ? 404 : 400, { error: message.slice(0, 300) });
    }
  });

  server.on('upgrade', (request, socket, head) => {
    const remote = request.socket.remoteAddress ?? '';
    const host = (request.headers.host ?? '').split(':')[0]?.toLowerCase();
    const origin = request.headers.origin;
    const loopback = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remote)
      && Boolean(host) && ['127.0.0.1', 'localhost', '10.0.2.2'].includes(host);
    const originOk = !origin || (allowDesktopOrigins && isAllowedDesktopOrigin(origin));
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const authHeader = request.headers.authorization ?? '';
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : (url.searchParams.get('token') ?? '');

    if (!loopback || !originOk || url.pathname !== '/api/events' || !equalToken(bearer, token)) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }

    wss.handleUpgrade(request, socket, head, (ws) => {
      wsClients.add(ws);
      wsAlive.add(ws);
      ws.on('pong', () => { wsAlive.add(ws); });
      ws.on('message', () => { wsAlive.add(ws); });
      ws.on('close', () => { wsClients.delete(ws); });
      ws.on('error', () => { wsClients.delete(ws); });
    });
  });

  server.on('close', () => {
    clearInterval(wsHeartbeatTimer);
    unsubSessions();
    unsubControl?.();
    for (const ws of wsClients) {
      try { ws.terminate(); } catch { /* ignore */ }
    }
    wsClients.clear();
    wss.close();
  });

  return server;
}
