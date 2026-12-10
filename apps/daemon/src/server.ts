import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { hostname } from 'node:os';
import { isPermissionMode, type PromptAttachment, type SessionManager } from '../../../packages/core/src/sessions.ts';
import { AGENT_IDS, isAgentKind } from '../../../packages/protocol/src/agents.ts';
import { browseHostDirectories, WorkspaceBrowser } from '../../../packages/workspace/src/browser.ts';

const MAX_BODY_BYTES = 72 * 1024;
const MAX_PROMPT_BODY_BYTES = 12 * 1024 * 1024;

function equalToken(provided: string, expected: string): boolean {
  const left = Buffer.from(provided);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

function json(response: ServerResponse, status: number, body: unknown): void {
  const content = JSON.stringify(body);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'content-length': Buffer.byteLength(content),
  });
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

/** Development API only: bind strictly to loopback and use it through the Android emulator or adb reverse. */
export function createDevServer(manager: SessionManager, token: string): Server {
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
  return createServer(async (request, response) => {
    const host = (request.headers.host ?? '').split(':')[0]?.toLowerCase();
    const remote = request.socket.remoteAddress ?? '';
    if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remote) ||
        !host || !['127.0.0.1', 'localhost', '10.0.2.2'].includes(host) || request.headers.origin) {
      json(response, 403, { error: 'Forbidden' });
      return;
    }
    const authorization = request.headers.authorization ?? '';
    if (!authorization.startsWith('Bearer ') || !equalToken(authorization.slice(7), token)) {
      json(response, 401, { error: 'Unauthorized' });
      return;
    }
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const agentOptionsMatch = /^\/api\/agents\/([^/]+)\/options$/.exec(url.pathname);
    try {
      if (request.method === 'GET' && url.pathname === '/api/info') {
        json(response, 200, { name: 'TokenFly', mode: 'local-development', deviceName: hostname(), workspace: manager.workspace, workspaces: manager.listWorkspaces(), agents: AGENT_IDS });
      } else if (request.method === 'GET' && url.pathname === '/api/workspaces') {
        json(response, 200, { workspaces: manager.listWorkspaces() });
      } else if (request.method === 'GET' && url.pathname === '/api/workspaces/browse') {
        const listing = await browseHostDirectories({
          path: url.searchParams.get('path') ?? undefined,
          includeHidden: url.searchParams.get('includeHidden') === '1',
          defaultWorkspace: manager.workspace,
          registeredWorkspaces: manager.listWorkspaces(),
        });
        json(response, 200, listing);
      } else if (request.method === 'POST' && url.pathname === '/api/workspaces/register') {
        const body = await readBody(request);
        if (typeof body.path !== 'string' || !body.path.trim()) throw new Error('Directory path required');
        const workspace = manager.registerWorkspace(body.path);
        json(response, 200, { workspace, workspaces: manager.listWorkspaces() });
      } else if (request.method === 'POST' && url.pathname === '/api/workspaces/remove') {
        const body = await readBody(request);
        if (typeof body.path !== 'string' || !body.path.trim()) throw new Error('Directory path required');
        const workspaces = manager.removeWorkspace(body.path);
        json(response, 200, { workspaces });
      } else if (request.method === 'GET' && agentOptionsMatch) {
        const agent = agentOptionsMatch[1];
        if (!isAgentKind(agent)) throw new Error('Unsupported agent');
        const options = await manager.probeAgentOptions(agent, url.searchParams.get('workspace') ?? undefined, url.searchParams.get('refresh') === '1');
        json(response, 200, { options });
      } else if (request.method === 'GET' && url.pathname === '/api/sessions') {
        const sinceDeletedAt = Number(url.searchParams.get('sinceDeletedAt') ?? '0');
        json(response, 200, manager.getSyncList(Number.isFinite(sinceDeletedAt) && sinceDeletedAt > 0 ? sinceDeletedAt : 0));
      } else if (request.method === 'GET' && url.pathname === '/api/sessions/native') {
        const agent = url.searchParams.get('agent') ?? undefined;
        if (agent !== undefined && !isAgentKind(agent)) throw new Error('Unsupported agent');
        const result = await manager.discoverNativeSessions({
          agent,
          workspace: url.searchParams.get('workspace') ?? undefined,
          refresh: url.searchParams.get('refresh') === '1',
        });
        json(response, 200, result);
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
        json(response, 200, { session });
      } else if (request.method === 'POST' && url.pathname === '/api/sessions/import-all') {
        const body = await readBody(request).catch(() => ({} as Record<string, unknown>));
        const agent = body.agent !== undefined ? (isAgentKind(body.agent) ? body.agent : (() => { throw new Error('Unsupported agent'); })()) : undefined;
        const workspace = typeof body.workspace === 'string' ? body.workspace : undefined;
        const refresh = body.refresh === true;
        json(response, 200, await manager.importAllNative({ agent, workspace, refresh }));
      } else if (request.method === 'GET' && url.pathname === '/api/workspace/files') {
        json(response, 200, { entries: await browserFor(url.searchParams.get('workspace')).list(url.searchParams.get('path') ?? '') });
      } else if (request.method === 'GET' && url.pathname === '/api/workspace/file') {
        json(response, 200, await browserFor(url.searchParams.get('workspace')).read(url.searchParams.get('path') ?? ''));
      } else if (request.method === 'GET' && url.pathname === '/api/workspace/diff') {
        json(response, 200, await browserFor(url.searchParams.get('workspace')).diff());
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
        json(response, 201, { session });
      } else {
        const match = /^\/api\/sessions\/([0-9a-f-]+)(?:\/(prompt|cancel|close|force-stop|resume|config|permission|sync|history|approvals)(?:\/([0-9a-f-]+))?)?$/.exec(url.pathname);
        if (!match) { json(response, 404, { error: 'Not found' }); return; }
        const [, id, action, approvalId] = match;
        if (request.method === 'GET' && !action) {
          json(response, 200, { session: manager.get(id) });
        } else if (request.method === 'DELETE' && !action) {
          manager.deleteSession(id);
          json(response, 200, { deleted: true });
        } else if (request.method === 'GET' && action === 'sync') {
          const knownEpoch = url.searchParams.get('knownEpoch');
          const afterRevision = url.searchParams.get('afterRevision');
          const pageSize = url.searchParams.get('pageSize');
          json(response, 200, manager.syncSession(id, {
            knownEpoch: knownEpoch !== null ? Number(knownEpoch) : undefined,
            afterRevision: afterRevision !== null ? Number(afterRevision) : undefined,
            pageSize: pageSize !== null ? Number(pageSize) : undefined,
          }));
        } else if (request.method === 'GET' && action === 'history') {
          const projectionEpoch = Number(url.searchParams.get('projectionEpoch') ?? '0');
          const beforeSequence = Number(url.searchParams.get('beforeSequence') ?? '0');
          const limit = Number(url.searchParams.get('limit') ?? '50');
          json(response, 200, manager.getHistoryPage(id, projectionEpoch, beforeSequence, limit));
        } else if (request.method === 'POST' && action === 'config') {
          const body = await readBody(request);
          if (typeof body.configId !== 'string' || typeof body.value !== 'string') throw new Error('Invalid config update');
          json(response, 200, { session: await manager.setConfigOption(id, body.configId, body.value) });
        } else if (request.method === 'POST' && action === 'permission') {
          const body = await readBody(request);
          if (!isPermissionMode(body.mode)) throw new Error('Invalid permission mode');
          json(response, 200, { session: manager.setPermissionMode(id, body.mode) });
        } else if (request.method === 'POST' && action === 'prompt') {
          const body = await readBody(request, MAX_PROMPT_BODY_BYTES);
          if (typeof body.operationId !== 'string' || typeof body.text !== 'string') throw new Error('Invalid prompt');
          const attachments = Array.isArray(body.attachments) ? body.attachments as PromptAttachment[] : [];
          json(response, 202, manager.prompt(id, body.operationId, body.text, attachments));
        } else if (request.method === 'POST' && action === 'cancel') {
          manager.cancel(id);
          json(response, 202, { accepted: true });
        } else if (request.method === 'POST' && action === 'close') {
          manager.closeSession(id);
          json(response, 202, { accepted: true });
        } else if (request.method === 'POST' && action === 'force-stop') {
          manager.forceStop(id);
          json(response, 202, { accepted: true });
        } else if (request.method === 'POST' && action === 'resume') {
          json(response, 200, { session: await manager.resume(id) });
        } else if (request.method === 'POST' && action === 'approvals' && approvalId) {
          const body = await readBody(request);
          if (typeof body.optionId !== 'string') throw new Error('Invalid approval option');
          manager.approve(id, approvalId, body.optionId);
          json(response, 202, { accepted: true });
        } else {
          json(response, 404, { error: 'Not found' });
        }
      }
    } catch (error) {
      // Do not echo upstream errors, paths, or process output to unauthenticated logs.
      const message = error instanceof Error ? error.message : 'Request failed';
      json(response, message === 'Session not found' ? 404 : 400, { error: message.slice(0, 300) });
    }
  });
}
