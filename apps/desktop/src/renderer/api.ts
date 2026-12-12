import type {
  AgentKind,
  ControlEvent,
  PairedClient,
  PendingPairing,
  PermissionMode,
  RelayStatus,
  SessionConfigOption,
  SessionDetail,
  SessionSummary,
  WorkspaceEntry,
} from './types';

export class TokenFlyApiClient {
  readonly baseUrl: string;
  private readonly wsUrl: string;
  private readonly token: string;

  constructor(port: number, token: string) {
    this.baseUrl = `http://127.0.0.1:${port}`;
    this.wsUrl = `ws://127.0.0.1:${port}/api/events?token=${encodeURIComponent(token)}`;
    this.token = token;
  }

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await fetch(`${this.baseUrl}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${this.token}`,
        ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
        ...init?.headers,
      },
    });
    const data = await res.json().catch(() => ({})) as T & { error?: string };
    if (!res.ok) {
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    return data;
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
    });
  }

  updateSessionMeta(id: string, patch: { title?: string; pinned?: boolean; archived?: boolean }) {
    return this.request<{ session: SessionDetail }>(`/api/sessions/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  }

  sendPrompt(id: string, text: string, attachments: Array<{ name: string; mimeType: string; dataBase64: string }> = []) {
    const operationId = `op_${crypto.randomUUID().replace(/-/g, '')}`;
    return this.request<{ runId: string; accepted: true }>(`/api/sessions/${id}/prompt`, {
      method: 'POST',
      body: JSON.stringify({ operationId, text, attachments }),
    });
  }

  cancelSession(id: string) {
    return this.request<{ accepted: true }>(`/api/sessions/${id}/cancel`, { method: 'POST', body: '{}' });
  }

  resumeSession(id: string) {
    return this.request<{ session: SessionDetail }>(`/api/sessions/${id}/resume`, { method: 'POST', body: '{}' });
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

  probeAgentOptions(agent: AgentKind, workspace: string) {
    return this.request<{ options: SessionConfigOption[] }>(
      `/api/agents/${agent}/options?workspace=${encodeURIComponent(workspace)}`,
    );
  }

  registerWorkspace(path: string) {
    return this.request<{ workspace: string; workspaces: string[] }>('/api/workspaces/register', {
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
}
