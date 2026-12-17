import type { MediaAttachment } from '../media.ts';
import type { PermissionRequest } from '../../../acp-client/src/client.ts';
import type { AgentKind } from '../../../protocol/src/agents.ts';
import type { SessionTombstone, StoredSession } from '../../../storage/src/encrypted-store.ts';

export type { AgentKind } from '../../../protocol/src/agents.ts';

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

export const PERMISSION_MODES: readonly PermissionMode[] = [
  'default',
  'auto_approve',
  'read_only',
  'full_access',
];

export function isPermissionMode(value: unknown): value is PermissionMode {
  return typeof value === 'string' && (PERMISSION_MODES as readonly string[]).includes(value);
}

export const DEFAULT_RETENTION_DAYS = 30;

export interface TimelineItem {
  attachments?: MediaAttachment[];
  id: string;
  sequence: number;
  kind: 'user' | 'assistant' | 'thought' | 'tool' | 'notice';
  text: string;
  code?: string;
  params?: Record<string, string>;
}

export interface PromptAttachment {
  name: string;
  mimeType: string;
  dataBase64: string;
}

export interface Approval {
  id: string;
  toolCall: unknown;
  options: PermissionRequest['options'];
}

export interface SessionConfigOptionChoice {
  value: string;
  name: string;
  description?: string;
}

export interface SessionConfigOption {
  id: string;
  name: string;
  description?: string;
  category?: string;
  type: 'select';
  currentValue: string;
  options: SessionConfigOptionChoice[];
}

export interface SessionView {
  id: string;
  agent: AgentKind;
  workspace: string;
  title: string;
  status: SessionStatus;
  revision: number;
  updatedAt?: number;
  projectionEpoch?: number;
  nativeSessionId?: string;
  timeline: TimelineItem[];
  historyTruncated: boolean;
  canAttemptResume: boolean;
  approvals: Approval[];
  configOptions?: SessionConfigOption[];
  permissionMode?: PermissionMode;
  pinned?: boolean;
  archived?: boolean;
  error?: string;
}

export type SessionSummary = Pick<
  SessionView,
  | 'id'
  | 'agent'
  | 'workspace'
  | 'title'
  | 'status'
  | 'revision'
  | 'updatedAt'
  | 'projectionEpoch'
  | 'nativeSessionId'
  | 'historyTruncated'
  | 'canAttemptResume'
  | 'permissionMode'
  | 'pinned'
  | 'archived'
  | 'error'
>;

export interface SessionSyncListResult {
  sessions: SessionSummary[];
  tombstones: SessionTombstone[];
  retentionDays: number;
  serverTime: number;
}

export interface SessionSyncResult {
  session: SessionSummary & {
    configOptions?: SessionConfigOption[];
    approvals: Approval[];
  };
  mode: 'delta' | 'snapshot';
  projectionEpoch: number;
  items: TimelineItem[];
  hasMoreOlder: boolean;
  oldestSequence: number;
  serverTime: number;
}

export interface SessionHistoryPageResult {
  projectionEpoch: number;
  items: TimelineItem[];
  hasMoreOlder: boolean;
  oldestSequence: number;
}

export interface NativeSessionCandidate {
  agent: AgentKind;
  agentSessionId: string;
  workspace: string;
  title: string;
  updatedAt: number;
  importedSessionId?: string;
}

export interface NativeDiscoveryResult {
  nativeSessions: NativeSessionCandidate[];
  unavailableAgents: AgentKind[];
  retentionDays: number;
  serverTime: number;
}

export interface BatchImportResult {
  importedCount: number;
  skippedCount: number;
  failedCount: number;
  sessions: SessionSummary[];
  errors: string[];
}

export interface SessionSaveOptions {
  dirtySequences?: Iterable<number>;
  replaceTimeline?: boolean;
}

export interface HistoryPageOptions {
  countVisibleOnly?: boolean;
  maxRawItems?: number;
}

export interface SessionPersistence {
  load(): StoredSession[];
  save(session: StoredSession, options?: SessionSaveOptions): void;
  remove(id: string, options?: { tombstone?: boolean; deletedAt?: number }): void;
  loadHistoryPage?(
    sessionId: string,
    beforeSequence: number,
    limit: number,
    maxBytes?: number,
    options?: HistoryPageOptions,
  ): { items: TimelineItem[]; hasMoreOlder: boolean; oldestSequence: number };
  countTimelineItems?(sessionId: string): number;
  loadTombstones?(sinceMs?: number): SessionTombstone[];
  pruneTombstonesOlderThan?(cutoffMs: number): void;
  loadRegisteredWorkspaces?(): string[];
  saveRegisteredWorkspaces?(workspaces: string[]): void;
  close(): void;
}

export interface SessionManagerOptions {
  workspace: string;
  workspaces?: string[];
  uploadsDir?: string;
  commands?: Partial<Record<AgentKind, { command: string; args: string[] }>>;
  env?: NodeJS.ProcessEnv;
  maxSessions?: number;
  autoParkIdle?: boolean;
  retentionDays?: number;
  now?: () => number;
  store?: SessionPersistence;
}

export type SessionChangeEvent = {
  sessionId: string;
  revision: number;
  status: SessionStatus;
};
