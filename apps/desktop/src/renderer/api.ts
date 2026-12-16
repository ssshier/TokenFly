import type {
  AgentKind,
  ControlEvent,
  HistoryPageResponse,
  NativeDiscoveryResponse,
  NativeSessionCandidate,
  PairedClient,
  PendingPairing,
  PermissionMode,
  RelayStatus,
  SessionConfigOption,
  SessionDetail,
  SessionSummary,
  SessionSyncResponse,
  WorkspaceEntry,
} from './types';

const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const LONG_REQUEST_TIMEOUT_MS = 65_000;

export class TokenFlyApiClient {
  readonly baseUrl: string;
  private readonly wsUrl: string;
  private readonly token: string;

  constructor(port: number, token: string) {
    this.baseUrl = `http://127.0.0.1:${port}`;
    this.wsUrl = `ws://127.0.0.1:${port}/api/events?token=${encodeURIComponent(token)}`;
    this.token = token;
  }

  private async request<T>(path: string, init?: RequestInit & { timeoutMs?: number }): Promise<T> {
    const { timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS, signal: externalSignal, ...fetchInit } = init ?? {};
    const controller = new AbortController();
    let timedOut = false;
    const onExternalAbort = () => controller.abort(externalSignal?.reason);
    if (externalSignal) {
      if (externalSignal.aborted) {
        controller.abort(externalSignal.reason);
      } else {
        externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }
    const timer = timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeoutMs)
      : undefined;
    try {
      const res = await fetch(`${this.baseUrl}${path}`, {
        ...fetchInit,
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${this.token}`,
          ...(fetchInit.body ? { 'Content-Type': 'application/json' } : {}),
          ...fetchInit.headers,
        },
      });
      const data = await res.json().catch(() => ({})) as T & { error?: string };
      if (!res.ok) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      return data;
    } catch (error) {
      if (timedOut) {
        throw new Error('Request timed out');
      }
      throw error;
    } finally {
      if (timer) clearTimeout(timer);
      if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }

  subscribeEvents(onEvent: (event: ControlEvent) => void, onDisconnect?: () => void): () => void {
    let closed = false;
    let socket: WebSocket | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const connect = () => {
      if (closed) return;
      socket = new WebSocket(this.wsUrl);
      socket.onmessage = (msg) => {
        try {
          onEvent(JSON.parse(String(msg.data)) as ControlEvent);
        } catch {
          // ignore malformed payload
        }
      };
      socket.onclose = () => {
        if (!closed) {
          if (onDisconnect) onDisconnect();
          else timer = setTimeout(connect, 1_500);
        }
      };
      socket.onerror = () => {
        socket?.close();
      };
    };
    connect();

    return () => {
      closed = true;
      if (timer) clearTimeout(timer);
      socket?.close();
    };
  }

  getInfo() {
    return this.request<{
      deviceName: string;
      workspace: string;
      workspaces: string[];
      agents: AgentKind[];
      relay: RelayStatus;
    }>('/api/info');
  }

  listSessions() {
    return this.request<{ sessions: SessionSummary[] }>('/api/sessions');
  }

  getSession(id: string) {
    return this.request<{ session: SessionDetail }>(`/api/sessions/${id}`);
  }

  syncSession(id: string, params: { knownEpoch?: number; afterRevision?: number; pageSize?: number } = {}) {
    const search = new URLSearchParams();
    if (params.knownEpoch !== undefined) search.set('knownEpoch', String(params.knownEpoch));
    if (params.afterRevision !== undefined) search.set('afterRevision', String(params.afterRevision));
    if (params.pageSize !== undefined) search.set('pageSize', String(params.pageSize));
    const query = search.toString();
    return this.request<SessionSyncResponse>(`/api/sessions/${id}/sync${query ? `?${query}` : ''}`);
  }

  getHistoryPage(id: string, projectionEpoch: number, beforeSequence: number, limit = 50) {
    const search = new URLSearchParams({
      projectionEpoch: String(projectionEpoch),
      beforeSequence: String(beforeSequence),
      limit: String(limit),
    });
    return this.request<HistoryPageResponse>(`/api/sessions/${id}/history?${search.toString()}`);
  }

  discoverNativeSessions(params: { agent?: AgentKind; workspace?: string; refresh?: boolean } = {}) {
    const search = new URLSearchParams();
    if (params.agent) search.set('agent', params.agent);
    if (params.workspace) search.set('workspace', params.workspace);
    if (params.refresh) search.set('refresh', '1');
    const query = search.toString();
    return this.request<NativeDiscoveryResponse>(`/api/sessions/native${query ? `?${query}` : ''}`);
  }

  importNativeSession(candidate: Pick<NativeSessionCandidate, 'agent' | 'agentSessionId' | 'workspace' | 'title' | 'updatedAt'>) {
    return this.request<{ session: SessionDetail }>('/api/sessions/import', {
      method: 'POST',
      body: JSON.stringify(candidate),
    });
  }

  importAllNativeSessions(params: { agent?: AgentKind; workspace?: string; refresh?: boolean } = {}) {
    return this.request<{
      importedCount: number;
      skippedCount: number;
      failedCount: number;
      sessions: SessionSummary[];
      errors: string[];
    }>('/api/sessions/import-all', {
      method: 'POST',
      body: JSON.stringify(params),
    });
  }

  createSession(params: {
    agent: AgentKind;
    workspace: string;
    permissionMode?: PermissionMode;
    config?: Record<string, string>;
  }) {
    const operationId = `op_${crypto.randomUUID().replace(/-/g, '')}`;
    return this.request<{ session: SessionDetail }>('/api/sessions', {
      method: 'POST',
      body: JSON.stringify({ ...params, operationId }),
      timeoutMs: LONG_REQUEST_TIMEOUT_MS,
    });
  }

  updateSessionMeta(id: string, patch: { title?: string; pinned?: boolean; archived?: boolean }) {
    return this.request<{ session: SessionDetail }>(`/api/sessions/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  }

  deleteSession(id: string) {
    return this.request<{ deleted: true }>(`/api/sessions/${id}`, { method: 'DELETE' });
  }

  media<T>(method: string, params: object, signal?: AbortSignal) {
    return this.request<T>('/api/media', { method: 'POST', body: JSON.stringify({ method, ...params }), signal });
  }

  async download(scope: object, progress: (percent: number) => void, signal: AbortSignal) {
    const { size, version } = await this.media<{ size: number; version: string }>('workspace.fileStat', scope, signal);
    const parts: ArrayBuffer[] = [];
    for (let offset = 0; offset < size;) {
      const length = Math.min(512 * 1024, size - offset);
      const chunk = await this.media<{ offset: number; version: string; dataBase64: string }>(
        'workspace.readBytes', { ...scope, offset, length, version }, signal);
      const bytes = Uint8Array.from(atob(chunk.dataBase64), ch => ch.charCodeAt(0));
      if (chunk.offset !== offset || chunk.version !== version || bytes.length !== length) throw new Error('File changed');
      parts.push(bytes.buffer);
      offset += length;
      progress(Math.round(offset * 100 / size));
    }
    return new Blob(parts, { type: 'application/octet-stream' });
  }

  sendPrompt(id: string, text: string, attachments: Array<{ uploadId: string }> = []) {
    const operationId = `op_${crypto.randomUUID().replace(/-/g, '')}`;
    return this.request<{ runId: string; accepted: true }>(`/api/sessions/${id}/prompt`, {
      method: 'POST',
      body: JSON.stringify({ operationId, text, attachments }),
      timeoutMs: LONG_REQUEST_TIMEOUT_MS,
    });
  }

  cancelSession(id: string) {
    return this.request<{ accepted: true }>(`/api/sessions/${id}/cancel`, { method: 'POST', body: '{}' });
  }

  forceStopSession(id: string) {
    return this.request<{ accepted: true }>(`/api/sessions/${id}/force-stop`, { method: 'POST', body: '{}' });
  }

  resumeSession(id: string) {
    return this.request<{ session: SessionDetail }>(`/api/sessions/${id}/resume`, {
      method: 'POST',
      body: '{}',
      timeoutMs: LONG_REQUEST_TIMEOUT_MS,
    });
  }

  approveTool(sessionId: string, approvalId: string, optionId: string) {
    return this.request<{ accepted: true }>(`/api/sessions/${sessionId}/approvals/${approvalId}`, {
      method: 'POST',
      body: JSON.stringify({ optionId }),
    });
  }

  setPermissionMode(sessionId: string, mode: PermissionMode) {
    return this.request<{ session: SessionDetail }>(`/api/sessions/${sessionId}/permission`, {
      method: 'POST',
      body: JSON.stringify({ mode }),
    });
  }

  setConfigOption(sessionId: string, configId: string, value: string) {
    return this.request<{ session: SessionDetail }>(`/api/sessions/${sessionId}/config`, {
      method: 'POST',
      body: JSON.stringify({ configId, value }),
    });
  }

  listSkills(agent: AgentKind, workspace: string, sessionId: string | null, refresh: boolean) {
    const query = new URLSearchParams({ workspace });
    if (sessionId) query.set('sessionId', sessionId);
    if (refresh) query.set('refresh', '1');
    return this.request<{ skills: Array<{ name: string; invocation: string; description: string }> }>(
      `/api/agents/${agent}/skills?${query}`,
    );
  }

  probeAgentOptions(agent: AgentKind, workspace: string, refresh = false) {
    const query = new URLSearchParams({ workspace });
    if (refresh) query.set('refresh', '1');
    return this.request<{ options: SessionConfigOption[] }>(
      `/api/agents/${agent}/options?${query}`,
      { timeoutMs: LONG_REQUEST_TIMEOUT_MS },
    );
  }

  registerWorkspace(path: string) {
    return this.request<{ workspace: string; workspaces: string[] }>('/api/workspaces/register', {
      method: 'POST',
      body: JSON.stringify({ path }),
    });
  }

  removeWorkspace(path: string) {
    return this.request<{ workspaces: string[] }>('/api/workspaces/remove', {
      method: 'POST',
      body: JSON.stringify({ path }),
    });
  }

  listFiles(workspace: string, path = '') {
    return this.request<{ entries: WorkspaceEntry[] }>(
      `/api/workspace/files?workspace=${encodeURIComponent(workspace)}&path=${encodeURIComponent(path)}`,
    );
  }

  readFile(workspace: string, path: string) {
    return this.request<{ path: string; content: string; size: number }>(
      `/api/workspace/file?workspace=${encodeURIComponent(workspace)}&path=${encodeURIComponent(path)}`,
    );
  }

  getDiff(workspace: string) {
    return this.request<{ staged: string; unstaged: string }>(
      `/api/workspace/diff?workspace=${encodeURIComponent(workspace)}`,
    );
  }

  getRelayStatus() {
    return this.request<RelayStatus>('/api/relay/status');
  }

  connectRelay(input: { url: string; username: string; password: string; save?: boolean }) {
    return this.request<RelayStatus>('/api/relay/connect', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  disconnectRelay(clearCredentials = false) {
    return this.request<RelayStatus>('/api/relay/disconnect', {
      method: 'POST',
      body: JSON.stringify({ clearCredentials }),
    });
  }

  reconnectRelay() {
    return this.request<RelayStatus>('/api/relay/reconnect', {
      method: 'POST',
      body: '{}',
    });
  }

  createPairingInvite() {
    return this.request<{ inviteId: string; uri: string; qrDataUrl: string; expiresAt: number }>(
      '/api/pairing/invite',
      { method: 'POST', body: '{}' },
    );
  }

  listPendingPairings() {
    return this.request<{ pending: PendingPairing[] }>('/api/pairing/pending');
  }

  acceptPairing(pendingId: string) {
    return this.request<{ client: { clientId: string; clientName: string } }>(
      `/api/pairing/${pendingId}/accept`,
      { method: 'POST', body: '{}' },
    );
  }

  rejectPairing(pendingId: string) {
    return this.request<{ rejected: true }>(`/api/pairing/${pendingId}/reject`, { method: 'POST', body: '{}' });
  }

  listClients() {
    return this.request<{ clients: PairedClient[] }>('/api/clients');
  }

  revokeClient(clientId: string) {
    return this.request<{ revoked: boolean }>(`/api/clients/${clientId}/revoke`, { method: 'POST', body: '{}' });
  }

  deleteClient(clientId: string) {
    return this.request<{ deleted: boolean }>(`/api/clients/${clientId}`, { method: 'DELETE' });
  }

  clearRevokedClients() {
    return this.request<{ deletedCount: number }>('/api/clients/clear-revoked', { method: 'POST', body: '{}' });
  }
}
