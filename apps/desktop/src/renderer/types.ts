export type AgentKind = 'codex' | 'opencode' | 'pi';
export type SessionStatus =
  | 'starting'
  | 'idle'
  | 'dispatching'
  | 'running'
  | 'waiting_approval'
  | 'cancelling'
  | 'failed'
  | 'unknown';
export type PermissionMode = 'default' | 'auto_approve' | 'read_only' | 'full_access';

export interface TimelineItem {
  id: string;
  sequence: number;
  kind: 'user' | 'assistant' | 'thought' | 'tool' | 'notice';
  text: string;
  code?: string;
  params?: Record<string, string>;
}

export interface ApprovalOption {
  optionId: string;
  name: string;
  kind: string;
}

export interface Approval {
  id: string;
  toolCall: Record<string, unknown>;
  options: ApprovalOption[];
}

export interface SessionConfigOption {
  id: string;
  name: string;
  description?: string;
  category?: string;
  type: 'select';
  currentValue: string;
  options: Array<{ value: string; name: string; description?: string }>;
}

export interface SessionSummary {
  id: string;
  agent: AgentKind;
  workspace: string;
  title: string;
  status: SessionStatus;
  revision: number;
  updatedAt?: number;
  projectionEpoch?: number;
  canAttemptResume: boolean;
  permissionMode?: PermissionMode;
  pinned?: boolean;
  archived?: boolean;
  error?: string;
}

export interface SessionDetail extends SessionSummary {
  timeline: TimelineItem[];
  approvals: Approval[];
  configOptions?: SessionConfigOption[];
}

export interface RelayStatus {
  enabled: boolean;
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

export interface PendingPairing {
  pendingId: string;
  clientId: string;
  clientName: string;
  verificationCode: string;
  expiresAt: number;
}

export interface PairedClient {
  clientId: string;
  clientName: string;
  createdAt: number;
  revokedAt: number | null;
}

export interface WorkspaceEntry {
  name: string;
  path: string;
  kind: 'file' | 'directory' | 'symlink' | 'other';
}

export type ControlEvent =
  | { type: 'session.updated'; sessionId: string; revision: number; status: SessionStatus }
  | { type: 'pairing.pending'; pendingId: string; clientId: string; clientName: string; verificationCode: string; expiresAt: number }
  | { type: 'relay.updated' };

export interface DesktopBridge {
  readonly platform: string;
  getCoreConnection(): Promise<{
    port: number;
    token: string;
    platform: string;
    workspace: string;
    workspaces: string[];
    dataDir: string | null;
    relayEnabled: boolean;
  }>;
  pickDirectory(): Promise<string | null>;
  openPath(targetPath: string): Promise<void>;
  getKeepAwake(): Promise<boolean>;
  toggleKeepAwake(force?: boolean): Promise<boolean>;
  notify(title: string, body: string): Promise<void>;
}

declare global {
  interface Window {
    tokenflyDesktop?: DesktopBridge;
  }
}
