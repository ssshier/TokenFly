import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';
import { Uploads, cleanFileName, defaultUploadsRoot, rasterMime, readMedia, type MediaAttachment } from '../media.ts';
import { SkillCatalog, type AgentSkill } from '../agent-skills.ts';
import { getAgentAdapter } from '../adapters/index.ts';
import { AcpClient, type PermissionRequest } from '../../../acp-client/src/client.ts';
import { RequestError } from '@agentclientprotocol/sdk';
import { AGENT_IDS, isAgentKind, type AgentKind } from '../../../protocol/src/agents.ts';
import type { SessionTombstone } from '../../../storage/src/encrypted-store.ts';
import { expandWorkspaceInputPath } from '../../../workspace/src/browser.ts';
import { agentEnvironment } from './env.ts';
import {
  DEFAULT_HISTORY_PAGE_SIZE,
  DEFAULT_SYNC_PAGE_SIZE,
  MAX_HISTORY_PAGE_RAW_ITEMS,
  MAX_SYNC_PAGE_BYTES,
  REPLAY_PENDING_TEXT_LIMIT,
  asObject,
  dedupeAttachments,
  estimateTimelineItemBytes,
  extractInlineDataImages,
  formatTextWithAttachments,
  isVisibleHistoryItem,
  matchesTimedHistory,
  parseConfigOptions,
  sliceTailWindow,
  turnRange,
} from './projector.ts';
import {
  DEFAULT_RETENTION_DAYS,
  isPermissionMode,
  type Approval,
  type BatchImportResult,
  type NativeDiscoveryResult,
  type NativeSessionCandidate,
  type PermissionMode,
  type PromptAttachment,
  type SessionChangeEvent,
  type SessionConfigOption,
  type SessionHistoryPageResult,
  type SessionManagerOptions,
  type SessionPersistence,
  type SessionSummary,
  type SessionSyncListResult,
  type SessionSyncResult,
  type SessionView,
  type TimelineItem,
} from './types.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
const NATIVE_DISCOVERY_CACHE_MS = 15_000;
const AGENT_OPTIONS_CACHE_MS = 60_000;

type Operation = { textHash: string; runId: string };
type LiveApproval = { public: Approval; requestId: string | number };
type ReplayPending = {
  kind: 'user' | 'assistant';
  text: string;
  attachments: MediaAttachment[];
};
type LiveSession = {
  view: SessionView;
  client?: AcpClient;
  skills?: SkillCatalog;
  agentSessionId: string;
  acceptsImages?: boolean;
  minRetainedRevision: number;
  creationOperationId?: string;
  activeRunId?: string;
  operations: Map<string, Operation>;
  approvals: Map<string, LiveApproval>;
  replay?: SessionView;
  replayPending?: ReplayPending;
  dirtySequences: Set<number>;
  replaceTimelineOnFlush: boolean;
};

/** Session projection with incremental encrypted persistence and paged history loading. */
export class SessionManager {
  readonly workspace: string;
  readonly uploadsDir: string;
  private readonly registeredWorkspaces = new Set<string>();
  private readonly sessions = new Map<string, LiveSession>();
  private readonly creations = new Map<string, { agent: AgentKind; workspace: string; result: Promise<SessionView> }>();
  private readonly pendingProbes = new Map<string, Promise<SessionConfigOption[]>>();
  private readonly skillProbes = new Map<string, Promise<AgentSkill[]>>();
  private readonly agentOptionsCache = new Map<string, { at: number; options: SessionConfigOption[] }>();
  private readonly nativeDiscoveryCache = new Map<string, { at: number; result: NativeDiscoveryResult }>();
  private readonly commandOverrides: Partial<Record<AgentKind, { command: string; args: string[] }>>;
  private readonly rawEnv: NodeJS.ProcessEnv;
  private readonly maxSessions: number;
  private readonly autoParkIdle: boolean;
  private readonly retentionDays: number;
  private readonly retentionMs: number;
  private readonly now: () => number;
  private readonly store?: SessionPersistence;
  private readonly tombstones = new Map<string, number>();
  private readonly flushTimers = new Map<string, NodeJS.Timeout>();
  private readonly listeners = new Set<(event: SessionChangeEvent) => void>();
  private lastPrunedAt = 0;
  private storageFailed = false;
  private closing = false;

  constructor(options: SessionManagerOptions) {
    this.now = options.now ?? (() => Date.now());
    this.retentionDays = options.retentionDays ?? DEFAULT_RETENTION_DAYS;
    this.retentionMs = this.retentionDays * DAY_MS;
    this.workspace = this.registerWorkspaceInternal(options.workspace);
    for (const extra of options.workspaces ?? []) {
      this.registerWorkspaceInternal(extra);
    }
    const rawUploadsDir = expandWorkspaceInputPath(options.uploadsDir ?? defaultUploadsRoot());
    mkdirSync(rawUploadsDir, { recursive: true, mode: 0o700 });
    this.uploadsDir = realpathSync(rawUploadsDir);
    this.rawEnv = options.env ?? process.env;
    this.commandOverrides = options.commands ?? {};
    this.maxSessions = options.maxSessions ?? 2;
    this.autoParkIdle = options.autoParkIdle === true;
    this.store = options.store;
    for (const persisted of this.store?.loadRegisteredWorkspaces?.() ?? []) {
      try {
        this.registerWorkspaceInternal(persisted);
      } catch {
        // Ignore directories that no longer exist on the host filesystem.
      }
    }
    const cutoff = this.now() - this.retentionMs;
    this.store?.pruneTombstonesOlderThan?.(cutoff);
    for (const tomb of this.store?.loadTombstones?.(cutoff) ?? []) {
      this.tombstones.set(tomb.id, tomb.deletedAt);
    }
    for (const record of this.store?.load() ?? []) {
      const view = record.view;
      view.updatedAt ??= this.now();
      view.projectionEpoch ??= 1;
      const uncertain = view.status === 'unknown' || ['starting', 'dispatching', 'running', 'waiting_approval', 'cancelling'].includes(view.status);
      if (!uncertain && view.updatedAt < cutoff) {
        const deletedAt = this.now();
        this.tombstones.set(view.id, deletedAt);
        try { this.store?.remove(view.id, { tombstone: true, deletedAt }); } catch { this.storageFailed = true; }
        continue;
      }
      view.status = uncertain ? 'unknown' : 'failed';
      view.error = uncertain ? 'Daemon 已重启，执行结果待确认' : '历史会话尚未恢复，可查看记录';
      view.canAttemptResume = view.status === 'failed' && Boolean(record.agentSessionId);
      view.approvals = [];
      view.configOptions ??= [];
      view.permissionMode = isPermissionMode(view.permissionMode) ? view.permissionMode : 'default';
      view.historyTruncated ??= false;
      view.revision += 1;
      const live: LiveSession = {
        view,
        agentSessionId: record.agentSessionId,
        minRetainedRevision: view.timeline[0]?.sequence ? view.timeline[0].sequence - 1 : 0,
        creationOperationId: record.creationOperationId,
        operations: new Map(record.operations),
        approvals: new Map(),
        dirtySequences: new Set(),
        replaceTimelineOnFlush: false,
      };
      this.sessions.set(view.id, live);
      if (record.creationOperationId) {
        this.creations.set(record.creationOperationId, {
          agent: view.agent,
          workspace: view.workspace,
          result: Promise.resolve(this.copy(view)),
        });
      }
    }
    this.lastPrunedAt = this.now();
  }

  listWorkspaces(): string[] {
    return [...this.registeredWorkspaces];
  }

  registerWorkspace(directory: string): string {
    const resolved = this.registerWorkspaceInternal(directory);
    this.nativeDiscoveryCache.clear();
    this.store?.saveRegisteredWorkspaces?.([...this.registeredWorkspaces]);
    return resolved;
  }

  removeWorkspace(directory: string): string[] {
    const expanded = expandWorkspaceInputPath(directory);
    let candidate = expanded;
    try {
      candidate = realpathSync(expanded);
    } catch {
      // Allow removing a previously registered directory even if it was deleted on disk.
    }
    if (candidate === this.workspace || expanded === this.workspace) {
      throw new Error('Cannot remove default workspace');
    }
    const removed = this.registeredWorkspaces.delete(candidate) || this.registeredWorkspaces.delete(expanded);
    if (!removed) throw new Error('Workspace is not registered');
    for (const agent of AGENT_IDS) {
      this.skillProbes.delete(agent + ':' + candidate);
      this.agentOptionsCache.delete(agent + ':' + candidate);
    }
    this.nativeDiscoveryCache.clear();
    this.store?.saveRegisteredWorkspaces?.([...this.registeredWorkspaces]);
    return this.listWorkspaces();
  }

  resolveWorkspace(requested?: string): string {
    if (!requested) return this.workspace;
    if (this.registeredWorkspaces.has(requested)) return requested;
    try {
      const real = realpathSync(expandWorkspaceInputPath(requested));
      if (this.registeredWorkspaces.has(real)) return real;
    } catch {
      // Fall through to rejection below.
    }
    throw new Error('Workspace is not registered');
  }

  private registerWorkspaceInternal(directory: string): string {
    const resolved = realpathSync(expandWorkspaceInputPath(directory));
    if (!statSync(resolved).isDirectory()) throw new Error('Workspace must be a directory');
    this.registeredWorkspaces.add(resolved);
    return resolved;
  }

  create(
    agent: AgentKind,
    operationId?: string,
    options?: { workspace?: string; config?: Record<string, string>; permissionMode?: PermissionMode },
  ): Promise<SessionView> {
    let targetWorkspace: string;
    try {
      targetWorkspace = this.resolveWorkspace(options?.workspace);
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error('Workspace is not registered'));
    }
    if (options?.permissionMode !== undefined && !isPermissionMode(options.permissionMode)) {
      return Promise.reject(new Error('Invalid permission mode'));
    }
    if (!operationId) return this.createOnce(agent, undefined, targetWorkspace, options?.config, options?.permissionMode);
    if (!/^[A-Za-z0-9_-]{8,128}$/.test(operationId)) return Promise.reject(new Error('Invalid operation ID'));
    const previous = this.creations.get(operationId);
    if (previous) {
      if (previous.agent !== agent || previous.workspace !== targetWorkspace) {
        return Promise.reject(new Error('Operation ID conflicts with an earlier request'));
      }
      return previous.result.then((view) => this.copy(view));
    }
    if (this.creations.size >= 1000) return Promise.reject(new Error('Session creation limit reached'));
    const result = this.createOnce(agent, operationId, targetWorkspace, options?.config, options?.permissionMode)
      .catch((error: unknown) => {
        this.creations.delete(operationId);
        throw error;
      });
    this.creations.set(operationId, { agent, workspace: targetWorkspace, result });
    return result.then((view) => this.copy(view));
  }

  private ensureLiveSlot(): void {
    const liveSessions = [...this.sessions.values()].filter((session) => session.client);
    if (liveSessions.length < this.maxSessions) return;
    if (this.autoParkIdle) {
      const oldestIdle = liveSessions
        .filter((s) => s.view.status === 'idle' && !s.activeRunId && s.approvals.size === 0)
        .sort((a, b) => (a.view.updatedAt ?? 0) - (b.view.updatedAt ?? 0) || a.view.id.localeCompare(b.view.id))[0];
      if (oldestIdle) {
        this.closeSession(oldestIdle.view.id);
        return;
      }
      throw new Error(`已达到同时运行会话上限 (${this.maxSessions})，请先等待运行中的任务完成或关闭旧会话`);
    }
    throw new Error('Session limit reached');
  }

  private async createOnce(
    agent: AgentKind,
    creationOperationId: string | undefined,
    targetWorkspace: string,
    initialConfig?: Record<string, string>,
    permissionMode?: PermissionMode,
  ): Promise<SessionView> {
    if (!isAgentKind(agent)) throw new Error('Unsupported agent');
    if (this.storageFailed) throw new Error('Local storage is unavailable');
    this.ensureLiveSlot();
    const id = randomUUID();
    const view: SessionView = {
      id,
      agent,
      workspace: targetWorkspace,
      title: '新会话',
      status: 'starting',
      revision: 0,
      updatedAt: this.now(),
      projectionEpoch: 1,
      timeline: [],
      historyTruncated: false,
      canAttemptResume: false,
      approvals: [],
      configOptions: [],
      permissionMode: permissionMode ?? 'default',
    };
    const live: LiveSession = {
      view,
      agentSessionId: '',
      minRetainedRevision: 0,
      creationOperationId,
      operations: new Map(),
      approvals: new Map(),
      dirtySequences: new Set(),
      replaceTimelineOnFlush: false,
    };
    this.sessions.set(id, live);
    const client = this.startAgent(live);
    let creationDispatched = false;
    try {
      this.flush(live);
      const init = asObject(await client.initialize());
      if (init?.protocolVersion !== 1) throw new Error('Agent does not support ACP v1');
      live.acceptsImages = asObject(asObject(init.agentCapabilities)?.promptCapabilities)?.image !== false;
      creationDispatched = true;
      const created = asObject(await client.request('session/new', { cwd: targetWorkspace, mcpServers: [] }, 20_000));
      if (typeof created?.sessionId !== 'string' || !created.sessionId) throw new Error('Agent did not return a session ID');
      if (live.client !== client) throw new Error('ACP connection closed during session creation');
      live.agentSessionId = created.sessionId;
      view.nativeSessionId = created.sessionId;
      view.configOptions = parseConfigOptions(created);
      this.cacheAgentOptions(agent, targetWorkspace, view.configOptions);

      if (initialConfig) {
        for (const [configId, value] of Object.entries(initialConfig)) {
          const opt = view.configOptions.find((item) => item.id === configId);
          if (!opt || opt.currentValue === value) continue;
          if (!opt.options.some((choice) => choice.value === value)) {
            throw new Error(`Unsupported value for ${configId}`);
          }
          view.configOptions = await this.applyAcpConfigChoice(client, live.agentSessionId, view.configOptions, opt, value);
        }
      }

      view.status = 'idle';
      this.touch(live);
      this.flush(live);
      return this.copy(view);
    } catch (error) {
      client.close();
      const rejected = error instanceof RequestError && [-32000, -32601, -32602].includes(error.code);
      if (creationDispatched && this.storageFailed) {
        this.cancelFlush(id);
        live.view.status = 'unknown';
        live.view.error = '本地存储失败，会话创建结果待确认';
        throw new Error('Local storage failed; session creation result is unknown');
      }
      if (creationDispatched && !rejected && !this.storageFailed) {
        live.view.status = 'unknown';
        live.view.error = '会话创建结果待确认，请检查工作设备后再重试';
        this.touch(live);
        this.flush(live);
        return this.copy(live.view);
      }
      this.cancelFlush(id);
      this.sessions.delete(id);
      try { this.store?.remove(id); } catch { this.storageFailed = true; }
      throw error;
    }
  }

  list(): SessionView[] {
    this.pruneExpired();
    return [...this.sessions.values()]
      .sort((a, b) => (b.view.updatedAt ?? 0) - (a.view.updatedAt ?? 0) || a.view.id.localeCompare(b.view.id))
      .map((session) => this.copy(session.view));
  }

  summaries(): SessionSummary[] {
    this.pruneExpired();
    return [...this.sessions.values()]
      .sort((a, b) => (b.view.updatedAt ?? 0) - (a.view.updatedAt ?? 0) || a.view.id.localeCompare(b.view.id))
      .map(({ view }) => this.toSummary(view));
  }

  getSyncList(sinceDeletedAt = 0): SessionSyncListResult {
    this.pruneExpired();
    const tombstones: SessionTombstone[] = [];
    for (const [id, deletedAt] of this.tombstones) {
      if (deletedAt > sinceDeletedAt) tombstones.push({ id, deletedAt });
    }
    tombstones.sort((a, b) => a.deletedAt - b.deletedAt);
    return {
      sessions: this.summaries(),
      tombstones,
      retentionDays: this.retentionDays,
      serverTime: this.now(),
    };
  }

  get(id: string): SessionView {
    return this.copy(this.require(id).view);
  }

  syncSession(
    id: string,
    options: { knownEpoch?: number; afterRevision?: number; pageSize?: number } = {},
  ): SessionSyncResult {
    const live = this.require(id);
    const view = live.view;
    const epoch = view.projectionEpoch ?? 1;
    const pageSize = Math.min(Math.max(options.pageSize ?? DEFAULT_SYNC_PAGE_SIZE, 1), 100);
    const persistedTotal = this.store?.countTimelineItems?.(id) ?? view.timeline.length;
    const hasPersistedOlder = persistedTotal > view.timeline.length;
    const canDelta =
      options.knownEpoch === epoch &&
      options.afterRevision !== undefined &&
      options.afterRevision >= live.minRetainedRevision &&
      options.afterRevision <= view.revision;

    if (canDelta) {
      const deltaItems = view.timeline.filter((item) => item.sequence > options.afterRevision!);
      const deltaBytes = deltaItems.reduce((sum, item) => sum + Buffer.byteLength(item.text, 'utf8'), 0);
      if (deltaItems.length <= pageSize * 2 && deltaBytes <= MAX_SYNC_PAGE_BYTES) {
        return {
          session: {
            ...this.toSummary(view),
            configOptions: view.configOptions ? structuredClone(view.configOptions) : undefined,
            approvals: structuredClone(view.approvals),
          },
          mode: 'delta',
          projectionEpoch: epoch,
          items: structuredClone(deltaItems),
          hasMoreOlder: deltaItems.length < view.timeline.length || hasPersistedOlder,
          oldestSequence: deltaItems[0]?.sequence ?? view.timeline[0]?.sequence ?? 0,
          serverTime: this.now(),
        };
      }
    }

    const { items, hasMoreOlder, oldestSequence } = sliceTailWindow(view.timeline, pageSize);
    return {
      session: {
        ...this.toSummary(view),
        configOptions: view.configOptions ? structuredClone(view.configOptions) : undefined,
        approvals: structuredClone(view.approvals),
      },
      mode: 'snapshot',
      projectionEpoch: epoch,
      items: structuredClone(items),
      hasMoreOlder: hasMoreOlder || hasPersistedOlder,
      oldestSequence,
      serverTime: this.now(),
    };
  }

  getHistoryPage(
    id: string,
    projectionEpoch: number,
    beforeSequence: number,
    limit = DEFAULT_HISTORY_PAGE_SIZE,
  ): SessionHistoryPageResult {
    const live = this.require(id);
    const epoch = live.view.projectionEpoch ?? 1;
    if (projectionEpoch !== epoch) {
      throw new Error('Projection epoch changed; resync required');
    }
    const pageSize = Number.isFinite(limit)
      ? Math.min(Math.max(Math.trunc(limit), 1), 100)
      : DEFAULT_HISTORY_PAGE_SIZE;
    const oldestInMemory = live.view.timeline[0]?.sequence ?? 0;

    // If requested cursor goes past the in-memory tail window, page directly from encrypted SQLite.
    if (this.store?.loadHistoryPage && (oldestInMemory === 0 || beforeSequence <= oldestInMemory)) {
      const persisted = this.store.loadHistoryPage(id, beforeSequence, pageSize, MAX_SYNC_PAGE_BYTES, {
        countVisibleOnly: true,
        maxRawItems: MAX_HISTORY_PAGE_RAW_ITEMS,
      });
      return {
        projectionEpoch: epoch,
        items: structuredClone(persisted.items),
        hasMoreOlder: persisted.hasMoreOlder,
        oldestSequence: persisted.oldestSequence,
      };
    }

    const earlier = live.view.timeline.filter((item) => item.sequence < beforeSequence);
    const memSlice = sliceTailWindow(earlier, pageSize, MAX_SYNC_PAGE_BYTES, {
      countVisibleOnly: true,
      maxRawItems: MAX_HISTORY_PAGE_RAW_ITEMS,
    });
    let combined = memSlice.items;
    let hasMoreOlder = memSlice.hasMoreOlder;
    let oldestSequence = memSlice.oldestSequence;

    if (!hasMoreOlder && this.store?.loadHistoryPage) {
      const memVisible = combined.reduce((sum, item) => sum + (isVisibleHistoryItem(item) ? 1 : 0), 0);
      const memBytes = combined.reduce((sum, item) => sum + estimateTimelineItemBytes(item), 0);
      const remainingVisible = pageSize - memVisible;
      const remainingRaw = MAX_HISTORY_PAGE_RAW_ITEMS - combined.length;
      const remainingBytes = MAX_SYNC_PAGE_BYTES - memBytes;
      const persistedCursor = oldestSequence > 0 ? oldestSequence : beforeSequence;

      if (remainingVisible > 0 && remainingRaw > 0 && (combined.length === 0 || remainingBytes > 0)) {
        const persisted = this.store.loadHistoryPage(
          id,
          persistedCursor,
          remainingVisible,
          combined.length === 0 ? MAX_SYNC_PAGE_BYTES : remainingBytes,
          { countVisibleOnly: true, maxRawItems: remainingRaw },
        );
        if (
          combined.length > 0
          && persisted.items.length === 1
          && memBytes + estimateTimelineItemBytes(persisted.items[0]) > MAX_SYNC_PAGE_BYTES
        ) {
          hasMoreOlder = true;
        } else {
          if (persisted.items.length > 0) {
            combined = [...persisted.items, ...combined];
            oldestSequence = persisted.oldestSequence;
          }
          hasMoreOlder = persisted.hasMoreOlder;
        }
      } else if (persistedCursor > 0) {
        const probe = this.store.loadHistoryPage(id, persistedCursor, 1, MAX_SYNC_PAGE_BYTES);
        hasMoreOlder = probe.items.length > 0;
      }
    }

    return {
      projectionEpoch: epoch,
      items: structuredClone(combined),
      hasMoreOlder,
      oldestSequence,
    };
  }

  deleteSession(id: string): void {
    const live = this.require(id);
    if (['starting', 'dispatching', 'running', 'waiting_approval', 'cancelling'].includes(live.view.status) || live.approvals.size > 0) {
      throw new Error('Cannot delete an active session; cancel or close it first');
    }
    this.cancelFlush(id);
    live.client?.close();
    this.sessions.delete(id);
    const deletedAt = this.now();
    this.tombstones.set(id, deletedAt);
    try {
      this.store?.remove(id, { tombstone: true, deletedAt });
    } catch {
      this.storageFailed = true;
    }
    try { rmSync(join(this.uploadsDir, id), { recursive: true, force: true }); } catch { /* ignore */ }
    for (const listener of this.listeners) {
      try { listener({ sessionId: id, revision: live.view.revision + 1, status: 'failed' }); } catch { /* ignore */ }
    }
  }

  async discoverNativeSessions(
    options: { agent?: AgentKind; workspace?: string; refresh?: boolean } = {},
  ): Promise<NativeDiscoveryResult> {
    if (options.agent !== undefined && !isAgentKind(options.agent)) throw new Error('Unsupported agent');
    const targetWorkspaces = options.workspace ? [this.resolveWorkspace(options.workspace)] : this.listWorkspaces();
    const targetAgents: AgentKind[] = options.agent ? [options.agent] : [...AGENT_IDS];
    const cacheKey = `${targetAgents.join(',')}|${targetWorkspaces.join(',')}`;
    const currentTime = this.now();
    const cutoff = currentTime - this.retentionMs;

    if (!options.refresh) {
      const cached = this.nativeDiscoveryCache.get(cacheKey);
      if (cached && currentTime - cached.at <= NATIVE_DISCOVERY_CACHE_MS) {
        return {
          ...structuredClone(cached.result),
          nativeSessions: this.decorateCandidates(cached.result.nativeSessions),
        };
      }
    }

    const candidates: NativeSessionCandidate[] = [];
    const unavailableAgents = new Set<AgentKind>();
    const seen = new Set<string>();

    for (const agent of targetAgents) {
      let probedAgent = false;
      for (const workspace of targetWorkspaces) {
        const config = this.resolveAgentCommand(agent, workspace);
        const client = new AcpClient({ command: config.command, args: config.args, cwd: workspace, env: this.resolveAgentEnv(agent) });
        try {
          const init = asObject(await client.initialize());
          if (init?.protocolVersion !== 1) continue;
          probedAgent = true;
          const caps = asObject(init.agentCapabilities);
          const sessionCaps = asObject(caps?.sessionCapabilities);
          if (!asObject(sessionCaps?.list)) continue;

          let cursor: string | undefined;
          for (let page = 0; page < 5 && candidates.length < 100; page++) {
            const resp = asObject(await client.request('session/list', cursor ? { cwd: workspace, cursor } : { cwd: workspace }, 10_000));
            const rawList = Array.isArray(resp?.sessions) ? resp.sessions : [];
            for (const entryRaw of rawList) {
              const entry = asObject(entryRaw);
              if (!entry || typeof entry.sessionId !== 'string' || !entry.sessionId) continue;
              const entryWorkspace = typeof entry.cwd === 'string' && entry.cwd.trim() ? entry.cwd : workspace;
              let resolvedWorkspace: string;
              try {
                resolvedWorkspace = this.resolveWorkspace(entryWorkspace);
              } catch {
                continue;
              }
              const updatedAt = this.parseTimestamp(entry.updatedAt);
              if (updatedAt === undefined || updatedAt < cutoff) {
                continue;
              }
              const dedupeKey = `${agent}:${entry.sessionId}`;
              if (seen.has(dedupeKey)) continue;
              seen.add(dedupeKey);
              const title = typeof entry.title === 'string' && entry.title.trim() ? entry.title.trim().slice(0, 80) : '外部会话';
              candidates.push({
                agent,
                agentSessionId: entry.sessionId,
                workspace: resolvedWorkspace,
                title,
                updatedAt,
              });
            }
            cursor = typeof resp?.nextCursor === 'string' && resp.nextCursor ? resp.nextCursor : undefined;
            if (!cursor) break;
          }
        } catch {
          if (!probedAgent) unavailableAgents.add(agent);
        } finally {
          client.close();
        }
      }
    }

    candidates.sort((a, b) => b.updatedAt - a.updatedAt);
    const result: NativeDiscoveryResult = {
      nativeSessions: candidates,
      unavailableAgents: [...unavailableAgents],
      retentionDays: this.retentionDays,
      serverTime: currentTime,
    };
    this.nativeDiscoveryCache.set(cacheKey, { at: currentTime, result: structuredClone(result) });
    return {
      ...result,
      nativeSessions: this.decorateCandidates(result.nativeSessions),
    };
  }

  async importNativeSession(params: {
    agent: AgentKind;
    agentSessionId: string;
    workspace: string;
    title?: string;
    updatedAt?: number;
    keepAlive?: boolean;
  }): Promise<SessionView> {
    if (!isAgentKind(params.agent)) throw new Error('Unsupported agent');
    if (this.storageFailed) throw new Error('Local storage is unavailable');
    if (!params.agentSessionId || params.agentSessionId.length > 256) throw new Error('Invalid native session ID');
    const targetWorkspace = this.resolveWorkspace(params.workspace);
    const cutoff = this.now() - this.retentionMs;
    if (params.updatedAt !== undefined && params.updatedAt < cutoff) {
      throw new Error(`只能同步近 ${this.retentionDays} 天内活跃的会话`);
    }

    const existing = [...this.sessions.values()].find(
      (s) => s.view.agent === params.agent && (s.agentSessionId === params.agentSessionId || s.view.nativeSessionId === params.agentSessionId),
    );
    if (existing) {
      if (existing.client) return this.copy(existing.view);
      if (params.keepAlive !== false && existing.view.canAttemptResume) return this.resume(existing.view.id);
      return this.copy(existing.view);
    }

    const activeCount = [...this.sessions.values()].filter((session) => session.client).length;
    const stayLive = params.keepAlive !== false && activeCount < this.maxSessions;

    const id = randomUUID();
    const view: SessionView = {
      id,
      agent: params.agent,
      workspace: targetWorkspace,
      title: params.title?.trim().slice(0, 80) || '已同步会话',
      status: 'starting',
      revision: 0,
      updatedAt: params.updatedAt ?? this.now(),
      projectionEpoch: 1,
      nativeSessionId: params.agentSessionId,
      timeline: [],
      historyTruncated: false,
      canAttemptResume: false,
      approvals: [],
      configOptions: [],
      permissionMode: 'default',
    };
    const live: LiveSession = {
      view,
      agentSessionId: params.agentSessionId,
      minRetainedRevision: 0,
      operations: new Map(),
      approvals: new Map(),
      dirtySequences: new Set(),
      replaceTimelineOnFlush: true,
    };
    this.sessions.set(id, live);
    const client = this.startAgent(live);
    try {
      const init = asObject(await client.initialize());
      if (init?.protocolVersion !== 1) throw new Error('Agent does not support ACP v1');
      if (asObject(init.agentCapabilities)?.loadSession !== true) {
        throw new Error('当前 Agent 不支持导入历史会话');
      }
      live.acceptsImages = asObject(asObject(init.agentCapabilities)?.promptCapabilities)?.image !== false;
      live.replay = { ...this.copy(view), timeline: [], historyTruncated: false };
      live.replayPending = undefined;
      const loaded = asObject(await client.request('session/load', {
        sessionId: params.agentSessionId,
        cwd: targetWorkspace,
        mcpServers: [],
      }, 20_000));
      if (live.client !== client) throw new Error('ACP connection closed during session import');
      this.flushReplayPending(live);
      const replay = live.replay;
      live.replay = undefined;
      live.replayPending = undefined;
      if (replay && replay.timeline.length > 0) {
        view.timeline = replay.timeline;
        view.historyTruncated = replay.historyTruncated;
        view.revision = Math.max(view.revision, replay.revision);
        live.replaceTimelineOnFlush = true;
      }
      const loadedConfig = parseConfigOptions(loaded);
      if (loadedConfig.length > 0) {
        view.configOptions = loadedConfig;
        this.cacheAgentOptions(params.agent, targetWorkspace, loadedConfig);
      }
      if (stayLive) {
        view.status = 'idle';
        view.canAttemptResume = false;
        view.error = undefined;
      } else {
        live.client = undefined;
        client.close();
        view.status = 'failed';
        view.canAttemptResume = true;
        view.error = undefined;
      }
      view.updatedAt = params.updatedAt ?? this.now();
      this.touch(live);
      this.flush(live);
      return this.copy(view);
    } catch (error) {
      live.replay = undefined;
      live.replayPending = undefined;
      live.client = undefined;
      client.close();
      this.cancelFlush(id);
      this.sessions.delete(id);
      throw error;
    }
  }

  async importAllNative(
    options: { agent?: AgentKind; workspace?: string; refresh?: boolean } = {},
  ): Promise<BatchImportResult> {
    const discovered = await this.discoverNativeSessions(options);
    const toImport = discovered.nativeSessions.filter((item) => !item.importedSessionId).slice(0, 30);
    const skippedCount = discovered.nativeSessions.length - toImport.length;
    const imported: SessionSummary[] = [];
    const errors: string[] = [];

    for (const candidate of toImport) {
      try {
        const view = await this.importNativeSession({
          ...candidate,
          keepAlive: false,
        });
        imported.push(this.toSummary(view));
      } catch (error) {
        errors.push(`${candidate.title}: ${error instanceof Error ? error.message : '导入失败'}`);
      }
    }

    return {
      importedCount: imported.length,
      skippedCount,
      failedCount: errors.length,
      sessions: imported,
      errors,
    };
  }

  async resume(id: string): Promise<SessionView> {
    const session = this.require(id);
    if (this.storageFailed) throw new Error('Local storage is unavailable');
    if (session.view.status === 'unknown') throw new Error('Previous result is unknown; inspect the work device first');
    if (session.client || !session.agentSessionId || !session.view.canAttemptResume) throw new Error('Session cannot be resumed');
    if (!this.registeredWorkspaces.has(session.view.workspace)) throw new Error('Session workspace is not currently registered');
    this.ensureLiveSlot();
    const previousView = this.copy(session.view);
    session.view.status = 'starting';
    session.view.error = undefined;
    this.touch(session);
    try {
      this.flush(session);
    } catch {
      session.view = previousView;
      throw new Error('Local storage is unavailable; session recovery was not started');
    }
    const client = this.startAgent(session);
    let loadDispatched = false;
    let unsupported = false;
    try {
      const init = asObject(await client.initialize());
      if (init?.protocolVersion !== 1) throw new Error('Agent does not support ACP v1');
      if (asObject(init.agentCapabilities)?.loadSession !== true) {
        unsupported = true;
        throw new Error('Agent does not support loading sessions');
      }
      session.acceptsImages = asObject(asObject(init.agentCapabilities)?.promptCapabilities)?.image !== false;
      session.replay = { ...this.copy(session.view), timeline: [], historyTruncated: false };
      session.replayPending = undefined;
      loadDispatched = true;
      const loaded = asObject(await client.request('session/load', { sessionId: session.agentSessionId, cwd: session.view.workspace, mcpServers: [] }, 20_000));
      if (session.client !== client) throw new Error('ACP connection closed during session recovery');
      this.flushReplayPending(session);
      const loadedConfig = parseConfigOptions(loaded);
      if (loadedConfig.length > 0) {
        session.view.configOptions = loadedConfig;
        this.cacheAgentOptions(session.view.agent, session.view.workspace, loadedConfig);
      }
      const replay = session.replay;
      session.replay = undefined;
      session.replayPending = undefined;
      if (replay && replay.timeline.length > 0) {
        for (const old of session.view.timeline) {
          if (!old.attachments?.length || old.kind !== 'user') continue;
          const match = replay.timeline.find((item) => item.kind === 'user' && !item.attachments?.length && old.attachments!.every((a) => item.text.includes(a.relativePath) || item.text.includes(a.relativePath.replaceAll('/', sep))));
          if (match) {
            match.attachments = old.attachments;
            match.text = old.text;
          }
        }
        if (!matchesTimedHistory(session.view, replay)) {
          session.view.timeline = replay.timeline;
          session.view.historyTruncated = replay.historyTruncated;
          session.view.projectionEpoch = (session.view.projectionEpoch ?? 1) + 1;
          session.minRetainedRevision = replay.timeline[0]?.sequence ? replay.timeline[0].sequence - 1 : 0;
          session.view.revision = Math.max(session.view.revision, replay.revision);
          session.replaceTimelineOnFlush = true;
        }
      } else if (session.view.timeline.length > 0) {
        session.view.error = 'Agent 未返回历史，已保留本地缓存';
      }
      session.view.status = 'idle';
      session.view.canAttemptResume = false;
      this.touch(session);
      this.flush(session);
      return this.copy(session.view);
    } catch (error) {
      session.replay = undefined;
      session.replayPending = undefined;
      client.close();
      const rejected = error instanceof RequestError && [-32000, -32601, -32602].includes(error.code);
      session.view.status = loadDispatched && !rejected ? 'unknown' : 'failed';
      session.view.canAttemptResume = session.view.status === 'failed' && !unsupported;
      session.view.error = unsupported ? '当前 Agent 不支持恢复历史会话' : session.view.status === 'unknown' ? '恢复结果待确认，请检查工作设备' : '无法恢复会话，请检查 Agent 登录和配置';
      this.touch(session);
      try { this.flush(session); } catch { /* Preserve the visible error and block new writes. */ }
      throw new Error(session.view.error);
    }
  }

  private readonly uploads = new Uploads();

  async media(method: string, p: Record<string, unknown>, owner = 'local') {
    const sessionId = String(p.sessionId ?? '');
    const session = sessionId ? this.require(sessionId).view : undefined;
    if (!session && !p.workspace) throw new Error('Media scope required');
    const workspace = this.resolveWorkspace(session?.workspace ?? String(p.workspace));
    if (method.startsWith('workspace.upload.')) {
      if (!session || session.permissionMode === 'read_only') throw new Error('Cannot upload in this session');
      const id = String(p.uploadId);
      switch (method) {
        case 'workspace.upload.open':
          return this.uploads.open(this.uploadsDir, sessionId, owner, p.name as string, p.mimeType as string, p.size as number, p.resumeKey);
        case 'workspace.upload.chunk': {
          if (typeof p.dataBase64 !== 'string' || p.dataBase64.length > 700_000) throw new Error('Invalid chunk');
          const chunk = Buffer.from(p.dataBase64, 'base64');
          if (chunk.toString('base64') !== p.dataBase64) throw new Error('Invalid upload encoding');
          return this.uploads.chunk(id, sessionId, owner, p.offset as number, chunk);
        }
        case 'workspace.upload.commit':
          return this.uploads.finish(id, sessionId, owner, p.sha256);
        case 'workspace.upload.abort':
          return this.uploads.abort(id, sessionId, owner);
        default:
          throw new Error('Unsupported upload operation');
      }
    }
    if (p.attachmentId !== undefined || method === 'session.attachment') {
      const attachment = session?.timeline.flatMap((item) => item.attachments ?? []).find((item) => item.id === p.attachmentId);
      if (!attachment) throw new Error('Unknown session attachment');
      return readMedia(this.uploadsDir, method, p, attachment);
    }
    return readMedia(workspace, method, p);
  }

  prompt(id: string, operationId: string, text: string, attachments: (PromptAttachment | { uploadId: string })[] = [], owner = 'local'): { runId: string; accepted: true } {
    const session = this.require(id);
    if (!/^[A-Za-z0-9_-]{8,128}$/.test(operationId)) throw new Error('Invalid operation ID');
    if (typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > 64 * 1024) throw new Error('Invalid message');
    if (!Array.isArray(attachments) || attachments.length > 5) throw new Error('Too many attachments');
    if (!text.trim() && attachments.length === 0) throw new Error('Invalid message');

    const normalizedAttachments = attachments.map((att) => {
      if (att && typeof att === 'object' && 'uploadId' in att) {
        const { bytes, ...saved } = this.uploads.staged(att.uploadId, id, owner, this.uploadsDir);
        return { name: saved.name, mimeType: saved.mimeType, bytes, saved };
      }
      if (!att || typeof att.name !== 'string' || typeof att.mimeType !== 'string' || typeof att.dataBase64 !== 'string') {
        throw new Error('Invalid attachment');
      }
      const cleanName = cleanFileName(att.name);
      const mimeType = att.mimeType.slice(0, 128) || 'application/octet-stream';
      const bytes = Buffer.from(att.dataBase64, 'base64');
      if (bytes.byteLength === 0 || bytes.byteLength > 2 * 1024 * 1024) {
        throw new Error(`附件 ${cleanName} 大小超出 2 MiB 限制`);
      }
      return { name: cleanName, mimeType, bytes, saved: undefined };
    });

    const hash = createHash('sha256').update(text, 'utf8');
    for (const att of normalizedAttachments) {
      hash.update(`|${att.name}|${att.mimeType}|`).update(att.saved && att.saved.size > 2 * 1024 * 1024 ? 'sha256:' + att.saved.sha256 : att.bytes);
    }
    const textHash = hash.digest('hex');
    const previous = session.operations.get(operationId);
    if (previous) {
      if (previous.textHash !== textHash) throw new Error('Operation ID conflicts with an earlier request');
      return { runId: previous.runId, accepted: true };
    }
    if (this.storageFailed) throw new Error('Local storage is unavailable');
    if ((session.view.permissionMode ?? 'default') === 'read_only') {
      throw new Error('当前会话处于只读权限，禁止发送新任务');
    }
    if (session.view.status !== 'idle') throw new Error('Session is not ready to receive a message');
    const client = session.client;
    if (!client) throw new Error('Session is not connected to an agent');
    if (session.operations.size >= 10_000) throw new Error('Session operation limit reached');
    const runId = randomUUID();
    const oldView = this.copy(session.view);

    const stagedSummaries: string[] = [];
    const promptBlocks: Array<Record<string, unknown>> = [];
    if (text.trim()) {
      promptBlocks.push({ type: 'text', text });
    }
    const media: MediaAttachment[] = [];
    if (normalizedAttachments.length > 0) {
      this.resolveWorkspace(session.view.workspace);
      for (const att of normalizedAttachments) {
        const file = att.saved ?? this.uploads.save(this.uploadsDir, id, att.name, att.mimeType, att.bytes, 'upload');
        media.push(file);
        const storedPath = join(this.uploadsDir, file.relativePath);
        stagedSummaries.push(`${att.name} -> ${storedPath} (${att.mimeType}, ${file.size} bytes)`);
        const mimeType = rasterMime(att.bytes);
        if (session.acceptsImages !== false && att.mimeType.startsWith('image/') && mimeType) {
          promptBlocks.push({ type: 'image', mimeType, data: att.bytes.toString('base64') });
        }
      }
      promptBlocks.push({
        type: 'text',
        text: `已附带上传文件：\n${stagedSummaries.map((line) => `- ${line}`).join('\n')}`,
      });
    }

    const attachmentLabel = normalizedAttachments.length > 0
      ? `[附件: ${normalizedAttachments.map((a) => a.name).join(', ')}]`
      : '';
    const visibleUserText = text.trim() && attachmentLabel
      ? `${text}\n\n${attachmentLabel}`
      : text.trim() ? text : attachmentLabel;

    session.operations.set(operationId, { textHash, runId });
    session.activeRunId = runId;
    session.view.status = 'dispatching';
    session.view.error = undefined;
    if (session.view.title === '新会话') {
      session.view.title = (text.trim() || normalizedAttachments[0]?.name || '新会话').replace(/\s+/g, ' ').slice(0, 60);
    }
    const startedAt = this.now();
    session.view.updatedAt = startedAt;
    this.appendView(session.view, 'user', visibleUserText, () => this.touch(session), false, session, { attachments: media });
    const promptSequence = session.view.revision;
    try {
      this.flush(session);
    } catch {
      session.operations.delete(operationId);
      session.activeRunId = undefined;
      session.view = oldView;
      throw new Error('Local storage is unavailable; message was not sent');
    }
    void client.request('session/prompt', {
      sessionId: session.agentSessionId,
      prompt: promptBlocks,
    }).then((result) => {
      if (session.activeRunId !== runId) return;
      const stopReason = asObject(result)?.stopReason;
      session.activeRunId = undefined;
      for (const approval of session.approvals.values()) client.rejectPermissionRequest(approval.requestId);
      session.approvals.clear();
      session.view.approvals = [];
      const notices: Record<string, { code: string; text: string }> = {
        cancelled: { code: 'turn.cancelled', text: 'Task cancelled' },
        end_turn: { code: 'turn.end', text: 'Turn completed' },
        max_tokens: { code: 'turn.max_tokens', text: 'Output limit reached' },
        max_turn_requests: { code: 'turn.max_turn_requests', text: 'Request limit reached' },
        refusal: { code: 'turn.refusal', text: 'Request declined by agent' },
        error: { code: 'turn.error', text: 'Turn failed' },
      };
      if (typeof stopReason !== 'string' || !Object.hasOwn(notices, stopReason)) {
        session.view.status = 'unknown';
        session.view.error = 'Agent 返回了无法识别的结束状态，请检查工作设备';
        this.touch(session);
      } else {
        session.view.status = 'idle';
        const notice = notices[stopReason];
        const endedAt = Math.max(startedAt, this.now());
        this.appendNotice(session, notice.code, notice.text, {
          runId,
          startedAt: String(startedAt),
          endedAt: String(endedAt),
          durationMs: String(endedAt - startedAt),
          ...turnRange(session.view.timeline, promptSequence, session.view.revision + 1),
        });
      }
    }).catch((error: unknown) => {
      if (session.activeRunId !== runId) return;
      session.activeRunId = undefined;
      for (const approval of session.approvals.values()) client.rejectPermissionRequest(approval.requestId);
      session.approvals.clear();
      session.view.approvals = [];
      const rejected = error instanceof RequestError && [-32000, -32600, -32601, -32602].includes(error.code);
      session.view.status = rejected && session.client ? 'idle' : 'unknown';
      session.view.error = rejected ? 'Agent 拒绝了请求，请检查登录状态和配置' : '未能确认本轮结果，请检查工作设备后再继续';
      this.touch(session);
    });
    return { runId, accepted: true };
  }

  approve(id: string, approvalId: string, optionId: string): void {
    const session = this.require(id);
    if ((session.view.permissionMode ?? 'default') === 'read_only') {
      throw new Error('当前会话处于只读权限，禁止批准操作');
    }
    const approval = session.approvals.get(approvalId);
    if (!approval) throw new Error('Approval is no longer pending');
    if (!session.client) throw new Error('Session is not connected to an agent');
    session.client.respondPermission(approval.requestId, optionId);
    session.approvals.delete(approvalId);
    session.view.approvals = [...session.approvals.values()].map((item) => item.public);
    session.view.status = session.approvals.size ? 'waiting_approval' : 'running';
    this.touch(session);
  }

  cancel(id: string): void {
    const session = this.require(id);
    if (!session.activeRunId) throw new Error('No active run');
    if (!session.client) throw new Error('Session is not connected to an agent');
    session.client.cancelTurn(session.agentSessionId);
    session.approvals.clear();
    session.view.approvals = [];
    session.view.status = 'cancelling';
    this.touch(session);
  }

  updateMetadata(id: string, patch: { title?: string; pinned?: boolean; archived?: boolean }): SessionView {
    const session = this.require(id);
    if (this.storageFailed) throw new Error('Local storage is unavailable');
    let changed = false;
    if (patch.title !== undefined) {
      const trimmed = patch.title.trim().replace(/\s+/g, ' ').slice(0, 80);
      if (!trimmed) throw new Error('Title cannot be empty');
      if (session.view.title !== trimmed) {
        session.view.title = trimmed;
        changed = true;
      }
    }
    if (patch.pinned !== undefined && Boolean(session.view.pinned) !== patch.pinned) {
      session.view.pinned = patch.pinned;
      changed = true;
    }
    if (patch.archived !== undefined && Boolean(session.view.archived) !== patch.archived) {
      session.view.archived = patch.archived;
      changed = true;
    }
    if (changed) {
      this.touch(session);
      this.flush(session);
    }
    return this.copy(session.view);
  }

  setPermissionMode(id: string, mode: PermissionMode): SessionView {
    if (!isPermissionMode(mode)) throw new Error('Invalid permission mode');
    const session = this.require(id);
    if (this.storageFailed) throw new Error('Local storage is unavailable');
    const current = session.view.permissionMode ?? 'default';
    if (current === mode) return this.copy(session.view);
    session.view.permissionMode = mode;
    if (mode === 'read_only' && session.approvals.size > 0) {
      for (const approval of session.approvals.values()) {
        session.client?.rejectPermissionRequest(approval.requestId);
      }
      session.approvals.clear();
      session.view.approvals = [];
      if (session.view.status === 'waiting_approval') {
        session.view.status = session.activeRunId ? 'running' : 'idle';
      }
    }
    this.appendNotice(session, 'permission.mode_changed', `Permission mode: ${mode}`, { mode });
    this.flush(session);
    return this.copy(session.view);
  }

  private async applyAcpConfigChoice(
    client: AcpClient,
    agentSessionId: string,
    currentOptions: SessionConfigOption[],
    option: SessionConfigOption,
    value: string,
  ): Promise<SessionConfigOption[]> {
    try {
      const updated = asObject(await client.request('session/set_config_option', {
        sessionId: agentSessionId,
        configId: option.id,
        value,
      }, 20_000));
      const nextOptions = parseConfigOptions(updated);
      if (nextOptions.length > 0) return nextOptions;
    } catch (error) {
      const isLegacyUnsupported = error instanceof RequestError && [-32601, -32602].includes(error.code);
      if (isLegacyUnsupported && option.id === 'mode') {
        await client.request('session/set_mode', { sessionId: agentSessionId, modeId: value }, 20_000);
      } else if (isLegacyUnsupported && option.id === 'model') {
        await client.request('session/set_model', { sessionId: agentSessionId, modelId: value }, 20_000);
      } else {
        throw error;
      }
    }
    option.currentValue = value;
    return currentOptions;
  }

  async setConfigOption(id: string, configId: string, value: string): Promise<SessionView> {
    const session = this.require(id);
    if (this.storageFailed) throw new Error('Local storage is unavailable');
    if (!session.client) throw new Error('Session is not connected to an agent');
    if (session.view.status !== 'idle') throw new Error('Session must be idle to change configuration');
    const currentOptions = session.view.configOptions ?? [];
    const option = currentOptions.find((item) => item.id === configId);
    if (!option) throw new Error('Unsupported config option');
    if (!option.options.some((choice) => choice.value === value)) throw new Error('Unsupported config option value');
    session.view.configOptions = await this.applyAcpConfigChoice(session.client, session.agentSessionId, currentOptions, option, value);
    this.cacheAgentOptions(session.view.agent, session.view.workspace, session.view.configOptions ?? []);
    this.touch(session);
    this.flush(session);
    return this.copy(session.view);
  }

  async listAgentSkills(agent: AgentKind, workspace?: string, sessionId?: string, refresh = false): Promise<AgentSkill[]> {
    if (!isAgentKind(agent)) throw new Error('Unsupported agent');
    const target = this.resolveWorkspace(workspace);
    if (sessionId) {
      const live = this.require(sessionId);
      if (live.view.agent !== agent || live.view.workspace !== target) throw new Error('Session does not match agent and workspace');
      return live.skills?.list(live.agentSessionId) ?? [];
    }
    const key = agent + ':' + target;
    if (this.pendingProbes.has(key)) await this.pendingProbes.get(key);
    else if (refresh || !this.skillProbes.has(key)) {
      const live = [...this.sessions.values()].find((s) => s.client && s.view.agent === agent && s.view.workspace === target);
      if (!refresh && live?.skills) return live.skills.list(live.agentSessionId);
      await this.probeAgentOptions(agent, target, true);
    }
    return structuredClone(await this.skillProbes.get(key) ?? []);
  }

  private cacheAgentOptions(agent: AgentKind, workspace: string, options: SessionConfigOption[]): void {
    this.agentOptionsCache.set(`${agent}:${workspace}`, { at: this.now(), options: structuredClone(options) });
  }

  async probeAgentOptions(agent: AgentKind, workspace?: string, forceRefresh = false): Promise<SessionConfigOption[]> {
    if (!isAgentKind(agent)) throw new Error('Unsupported agent');
    const targetWorkspace = this.resolveWorkspace(workspace);
    const cacheKey = `${agent}:${targetWorkspace}`;
    if (!forceRefresh) {
      const cached = this.agentOptionsCache.get(cacheKey);
      if (cached && this.now() - cached.at <= AGENT_OPTIONS_CACHE_MS) {
        return structuredClone(cached.options);
      }
    }
    const pending = this.pendingProbes.get(cacheKey);
    if (pending) return structuredClone(await pending);
    const probe = this.probeAgent(agent, targetWorkspace, cacheKey);
    this.pendingProbes.set(cacheKey, probe);
    try {
      return await probe;
    } finally {
      this.pendingProbes.delete(cacheKey);
    }
  }

  private async probeAgent(agent: AgentKind, targetWorkspace: string, cacheKey: string): Promise<SessionConfigOption[]> {
    const config = this.resolveAgentCommand(agent, targetWorkspace);
    const client = new AcpClient({ command: config.command, args: config.args, cwd: targetWorkspace, env: this.resolveAgentEnv(agent), maxLineBytes: 12 * 1024 * 1024 });
    const catalog = new SkillCatalog(client, agent, targetWorkspace, this.rawEnv);
    let collecting = false;
    try {
      const init = asObject(await client.initialize());
      if (init?.protocolVersion !== 1) throw new Error('Agent does not support ACP v1');
      const created = asObject(await client.request('session/new', { cwd: targetWorkspace, mcpServers: [] }, 30_000));
      const options = parseConfigOptions(created);
      this.cacheAgentOptions(agent, targetWorkspace, options);
      if (typeof created?.sessionId === 'string') {
        this.skillProbes.set(cacheKey, catalog.list(created.sessionId).finally(() => client.close()));
        collecting = true;
      }
      return options;
    } finally {
      if (!collecting) client.close();
    }
  }

  closeSession(id: string): void {
    const session = this.require(id);
    if (session.view.status !== 'idle' || !session.client) throw new Error('Only an idle session can be closed');
    session.client.close();
    session.view.error = 'Agent 已关闭；如支持历史恢复，可尝试恢复会话';
    this.touch(session);
  }

  forceStop(id: string): void {
    const session = this.require(id);
    if (session.view.status !== 'cancelling' || !session.activeRunId || !session.client) throw new Error('No cancellation waiting for the agent');
    const client = session.client;
    session.activeRunId = undefined;
    client.close();
    session.view.status = 'unknown';
    session.view.canAttemptResume = false;
    session.view.error = '已请求结束 Agent，执行结果待确认；请检查可能仍在运行的子进程';
    this.touch(session);
  }

  close(): void {
    this.uploads.close();
    this.closing = true;
    for (const session of this.sessions.values()) session.client?.close();
    for (const session of this.sessions.values()) {
      try { this.flush(session); } catch { /* The caller is already shutting down. */ }
    }
    this.store?.close();
    this.sessions.clear();
  }

  private require(id: string): LiveSession {
    const session = this.sessions.get(id);
    if (!session) throw new Error('Session not found');
    return session;
  }

  private resolveAgentCommand(agent: AgentKind, workspace?: string): { command: string; args: string[] } {
    const override = this.commandOverrides[agent];
    if (override) return override;
    return getAgentAdapter(agent).resolveCommand(this.rawEnv, workspace);
  }

  private resolveAgentEnv(agent?: AgentKind): NodeJS.ProcessEnv {
    return agentEnvironment(this.rawEnv, agent);
  }

  private startAgent(session: LiveSession): AcpClient {
    const config = this.resolveAgentCommand(session.view.agent, session.view.workspace);
    const client = new AcpClient({ command: config.command, args: config.args, cwd: session.view.workspace, env: this.resolveAgentEnv(session.view.agent), maxLineBytes: 12 * 1024 * 1024 });
    session.client = client;
    session.skills = new SkillCatalog(client, session.view.agent, session.view.workspace, this.rawEnv);
    client.on('update', (params: unknown) => this.onUpdate(session, params));
    client.on('permission', (permission: PermissionRequest) => this.onPermission(session, permission));
    client.on('closed', () => {
      if (session.client !== client) return;
      session.client = undefined;
      session.approvals.clear();
      session.view.approvals = [];
      session.view.status = session.activeRunId ? 'unknown' : 'failed';
      session.view.canAttemptResume = !session.activeRunId && Boolean(session.agentSessionId);
      session.view.error = session.activeRunId ? 'Agent 连接中断，执行结果待确认' : 'Agent 进程已退出';
      this.touch(session);
    });
    return client;
  }

  subscribe(listener: (event: SessionChangeEvent) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private touch(session: LiveSession): void {
    session.view.revision += 1;
    // Keep updatedAt unchanged during streaming/tool/status/metadata updates
    // so concurrently running sessions do not swap positions in sorted lists.
    const event: SessionChangeEvent = {
      sessionId: session.view.id,
      revision: session.view.revision,
      status: session.view.status,
    };
    for (const listener of this.listeners) {
      try { listener(event); } catch { /* Listener errors must not break session state updates. */ }
    }
    if (!this.store || this.closing || this.flushTimers.has(session.view.id)) return;
    const timer = setTimeout(() => {
      this.flushTimers.delete(session.view.id);
      try { this.flush(session); } catch {
        session.view.error = '本地存储不可用，已暂停新的任务';
        session.view.revision += 1;
      }
    }, 100);
    timer.unref();
    this.flushTimers.set(session.view.id, timer);
  }

  private cancelFlush(id: string): void {
    const timer = this.flushTimers.get(id);
    if (timer) clearTimeout(timer);
    this.flushTimers.delete(id);
  }

  private flush(session: LiveSession): void {
    this.cancelFlush(session.view.id);
    if (!this.store) return;
    const dirtySequences = session.replaceTimelineOnFlush
      ? undefined
      : (session.dirtySequences.size > 0 ? [...session.dirtySequences] : []);
    const replaceTimeline = session.replaceTimelineOnFlush;
    try {
      this.store.save(
        {
          view: session.view,
          agentSessionId: session.agentSessionId,
          creationOperationId: session.creationOperationId,
          operations: [...session.operations.entries()],
        },
        { dirtySequences, replaceTimeline },
      );
      session.dirtySequences.clear();
      session.replaceTimelineOnFlush = false;
    } catch (error) {
      this.storageFailed = true;
      throw error;
    }
  }

  private appendView(
    view: SessionView,
    kind: TimelineItem['kind'],
    text: string,
    changed: () => void,
    mergeUser = false,
    live?: LiveSession,
    meta?: { attachments?: MediaAttachment[]; code?: string; params?: Record<string, string> },
  ): void {
    const itemLimit = 64 * 1024;
    const totalLimit = 1024 * 1024;
    const hasPagedStore = Boolean(this.store?.loadHistoryPage);
    for (let offset = 0; offset < text.length;) {
      let end = Math.min(offset + itemLimit, text.length);
      if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end--;
      const part = text.slice(offset, end);
      const last = view.timeline.at(-1);
      if (
        !meta?.code &&
        !meta?.attachments?.length &&
        !last?.attachments?.length &&
        (kind === 'assistant' || kind === 'thought' || (kind === 'user' && mergeUser)) &&
        last?.kind === kind &&
        last.text.length + part.length <= itemLimit
      ) {
        last.text += part;
        last.sequence = view.revision + 1;
        live?.dirtySequences.add(last.sequence);
      } else {
        const nextSeq = view.revision + 1;
        view.timeline.push({
          id: randomUUID(),
          sequence: nextSeq,
          kind,
          text: part,
          ...(offset === 0 && meta?.attachments?.length ? { attachments: meta.attachments } : {}),
          ...(meta?.code ? { code: meta.code } : {}),
          ...(meta?.params && Object.keys(meta.params).length > 0 ? { params: meta.params } : {}),
        });
        live?.dirtySequences.add(nextSeq);
      }
      changed();
      offset = end;
    }
    let total = view.timeline.reduce((sum, item) => sum + item.text.length, 0);
    while (view.timeline.length > 2000 || total > totalLimit) {
      // Persist dirty tail before evicting from RAM when backed by paged encrypted SQLite.
      if (live && hasPagedStore && live.dirtySequences.size > 0) {
        try { this.flush(live); } catch { /* handled by storageFailed */ }
      }
      const shifted = view.timeline.shift();
      total -= shifted?.text.length ?? 0;
      if (live && shifted) live.minRetainedRevision = Math.max(live.minRetainedRevision, shifted.sequence);
      if (!hasPagedStore) {
        view.historyTruncated = true;
      }
    }
  }

  private append(session: LiveSession, kind: TimelineItem['kind'], text: string): void {
    this.appendView(session.view, kind, text, () => this.touch(session), false, session);
  }

  private appendNotice(session: LiveSession, code: string, text: string, params?: Record<string, string>): void {
    this.appendView(session.view, 'notice', text, () => this.touch(session), false, session, { code, params });
  }

  private resolveReplayImageAttachment(
    session: LiveSession,
    kind: 'user' | 'assistant',
    mimeType: string,
    bytes: Buffer,
    sha256: string,
    pendingAttachments: MediaAttachment[],
  ): MediaAttachment {
    const existing = pendingAttachments.find((file) => file.sha256 === sha256)
      ?? session.view.timeline.flatMap((item) => item.attachments ?? []).find((file) => file.sha256 === sha256)
      ?? session.replay?.timeline.flatMap((item) => item.attachments ?? []).find((file) => file.sha256 === sha256);
    if (existing) return existing;
    const targetSessionId = (session.replay ?? session.view).id;
    return this.uploads.save(this.uploadsDir, targetSessionId, 'image.' + mimeType.slice(6), mimeType, bytes, kind === 'user' ? 'upload' : 'agent');
  }

  private flushReplayPending(session: LiveSession): void {
    const replay = session.replay;
    const pending = session.replayPending;
    if (!replay || !pending) return;
    session.replayPending = undefined;
    const changed = () => { replay.revision += 1; };
    const { text: strippedText, images } = extractInlineDataImages(pending.text);

    if (pending.kind === 'user') {
      const matchedOld = session.view.timeline.find(
        (old) => old.kind === 'user' && old.attachments?.length && old.attachments.every((file) => strippedText.includes(file.relativePath) || strippedText.includes(file.relativePath.replaceAll('/', sep))),
      );
      if (matchedOld) {
        this.appendView(replay, 'user', matchedOld.text, changed, false, undefined, { attachments: matchedOld.attachments });
        return;
      }
    }

    const combinedAttachments: MediaAttachment[] = [...pending.attachments];
    for (const img of images) {
      try {
        const file = this.resolveReplayImageAttachment(session, pending.kind, img.mimeType, img.bytes, img.sha256, combinedAttachments);
        combinedAttachments.push(file);
      } catch {
        this.appendView(replay, 'notice', 'Image unavailable', changed);
      }
    }
    const attachments = dedupeAttachments(combinedAttachments);
    if (attachments.length > 0) {
      const visibleText = formatTextWithAttachments(strippedText, attachments);
      this.appendView(replay, pending.kind, visibleText, changed, false, undefined, { attachments });
    } else if (strippedText.length > 0) {
      this.appendView(replay, pending.kind, strippedText, changed, pending.kind === 'user');
    }
  }

  private onUpdate(session: LiveSession, params: unknown): void {
    const outer = asObject(params);
    if (outer?.sessionId !== session.agentSessionId) return;
    const update = asObject(outer.update);
    if (!update) return;
    const block = asObject(update.content);
    if (session.replay) {
      const replay = session.replay;
      const changed = () => { replay.revision += 1; };
      if (update.sessionUpdate === 'user_message_chunk' || update.sessionUpdate === 'agent_message_chunk') {
        const kind = update.sessionUpdate === 'user_message_chunk' ? 'user' : 'assistant';
        if (session.replayPending && session.replayPending.kind !== kind) {
          this.flushReplayPending(session);
        }
        if (block?.type === 'image') {
          session.replayPending ??= { kind, text: '', attachments: [] };
          try {
            if (typeof block.data !== 'string' || block.data.length > 12 * 1024 * 1024 ||
                typeof block.mimeType !== 'string' || !/^image\/(png|jpeg|webp|gif)$/.test(block.mimeType)) throw new Error();
            const bytes = Buffer.from(block.data, 'base64');
            if (bytes.length > 8 * 1024 * 1024 || rasterMime(bytes) !== block.mimeType) throw new Error();
            const sha256 = createHash('sha256').update(bytes).digest('hex');
            const file = this.resolveReplayImageAttachment(session, kind, block.mimeType, bytes, sha256, session.replayPending.attachments);
            if (!session.replayPending.attachments.some((existing) => existing.sha256 === file.sha256)) {
              session.replayPending.attachments.push(file);
            }
          } catch {
            this.flushReplayPending(session);
            this.appendView(replay, 'notice', 'Image unavailable', changed);
          }
        } else if (typeof block?.text === 'string') {
          if (session.replayPending && session.replayPending.text.length + block.text.length > REPLAY_PENDING_TEXT_LIMIT) {
            this.flushReplayPending(session);
          }
          session.replayPending ??= { kind, text: '', attachments: [] };
          session.replayPending.text += block.text;
        }
      } else if (update.sessionUpdate === 'agent_thought_chunk' && typeof block?.text === 'string') {
        this.flushReplayPending(session);
        this.appendView(replay, 'thought', block.text, changed);
      } else if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
        this.flushReplayPending(session);
        this.appendView(replay, 'tool', typeof update.title === 'string' ? update.title : '工具调用', changed);
      }
      return;
    }
    if (block?.type === 'image' && update.sessionUpdate === 'agent_message_chunk') {
      if (!session.activeRunId) return;
      const view = session.view;
      const changed = () => this.touch(session);
      try {
        if (typeof block.data !== 'string' || block.data.length > 12 * 1024 * 1024 ||
            typeof block.mimeType !== 'string' || !/^image\/(png|jpeg|webp|gif)$/.test(block.mimeType)) throw new Error();
        const bytes = Buffer.from(block.data, 'base64');
        if (bytes.length > 8 * 1024 * 1024 || rasterMime(bytes) !== block.mimeType) throw new Error();
        const file = this.uploads.save(this.uploadsDir, view.id, 'image.' + block.mimeType.slice(6), block.mimeType, bytes, 'agent');
        this.appendView(view, 'assistant', '[附件: ' + file.name + ']', changed, false, session, { attachments: [file] });
      } catch {
        this.appendView(view, 'notice', 'Image unavailable', changed);
      }
      return;
    }
    if (update.sessionUpdate === 'config_option_update') {
      const next = parseConfigOptions(update);
      if (next.length > 0) {
        session.view.configOptions = next;
        this.cacheAgentOptions(session.view.agent, session.view.workspace, next);
        this.touch(session);
      }
      return;
    }
    if (!session.activeRunId) return;
    if (session.view.status === 'dispatching') session.view.status = 'running';
    const content = asObject(update.content);
    if (update.sessionUpdate === 'agent_message_chunk' && typeof content?.text === 'string') {
      this.append(session, 'assistant', content.text);
    } else if (update.sessionUpdate === 'agent_thought_chunk' && typeof content?.text === 'string') {
      this.append(session, 'thought', content.text);
    } else if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
      const title = typeof update.title === 'string' ? update.title : '工具调用';
      const state = typeof update.status === 'string' ? ` · ${update.status}` : '';
      this.appendView(session.view, 'tool', `${title}${state}`, () => this.touch(session), false, session, {
        params: typeof update.status === 'string' ? { status: update.status } : undefined,
      });
    } else {
      this.touch(session);
    }
  }

  private onPermission(session: LiveSession, permission: PermissionRequest): void {
    if (permission.sessionId !== session.agentSessionId || !session.activeRunId) {
      session.client?.rejectPermissionRequest(permission.id);
      return;
    }
    const mode = session.view.permissionMode ?? 'default';
    const toolObj = asObject(permission.toolCall);
    const toolTitle = typeof toolObj?.title === 'string' && toolObj.title.trim() ? toolObj.title.trim() : 'Tool call';
    if (mode === 'read_only') {
      session.client?.rejectPermissionRequest(permission.id);
      this.appendNotice(session, 'permission.blocked_read_only', `Blocked (read-only): ${toolTitle}`, { tool: toolTitle });
      return;
    }
    if (mode === 'auto_approve') {
      const hasDetails = Boolean(toolObj && (toolObj.rawInput !== undefined || toolObj.locations !== undefined || toolObj.content !== undefined));
      const allowOnce = permission.options.find((opt) => opt.kind === 'allow_once');
      if (hasDetails && allowOnce) {
        session.client?.respondPermission(permission.id, allowOnce.optionId);
        this.appendNotice(session, 'permission.auto_approved', `Auto-approved: ${toolTitle}`, { tool: toolTitle });
        return;
      }
    }
    if (mode === 'full_access') {
      const allow = permission.options.find((opt) => opt.kind === 'allow_always')
        ?? permission.options.find((opt) => opt.kind === 'allow_once')
        ?? permission.options.find((opt) => opt.kind.startsWith('allow'));
      if (allow) {
        session.client?.respondPermission(permission.id, allow.optionId);
        this.appendNotice(session, 'permission.full_access_allowed', `Allowed (full access): ${toolTitle}`, { tool: toolTitle });
        return;
      }
    }
    const id = randomUUID();
    const approval = { id, toolCall: permission.toolCall, options: permission.options };
    session.approvals.set(id, { public: approval, requestId: permission.id });
    session.view.approvals = [...session.approvals.values()].map((item) => item.public);
    session.view.status = 'waiting_approval';
    this.touch(session);
  }

  private toSummary(view: SessionView): SessionSummary {
    return {
      id: view.id,
      agent: view.agent,
      workspace: view.workspace,
      title: view.title,
      status: view.status,
      revision: view.revision,
      updatedAt: view.updatedAt,
      projectionEpoch: view.projectionEpoch,
      nativeSessionId: view.nativeSessionId,
      historyTruncated: view.historyTruncated,
      canAttemptResume: view.canAttemptResume,
      permissionMode: view.permissionMode ?? 'default',
      pinned: view.pinned === true,
      archived: view.archived === true,
      error: view.error,
    };
  }

  private pruneExpired(force = false): void {
    const current = this.now();
    if (!force && Math.abs(current - this.lastPrunedAt) < 60_000) return;
    this.lastPrunedAt = current;
    const cutoff = current - this.retentionMs;
    for (const [id, live] of this.sessions) {
      const inactive = (live.view.status === 'idle' || live.view.status === 'failed') && live.approvals.size === 0 && !live.activeRunId;
      if (inactive && (live.view.updatedAt ?? current) < cutoff) {
        this.cancelFlush(id);
        live.client?.close();
        this.sessions.delete(id);
        this.tombstones.set(id, current);
        try { this.store?.remove(id, { tombstone: true, deletedAt: current }); } catch { this.storageFailed = true; }
        try { rmSync(join(this.uploadsDir, id), { recursive: true, force: true }); } catch { /* ignore */ }
      }
    }
    for (const [id, deletedAt] of this.tombstones) {
      if (deletedAt < cutoff) this.tombstones.delete(id);
    }
    try { this.store?.pruneTombstonesOlderThan?.(cutoff); } catch { /* ignore */ }
  }

  private parseTimestamp(value: unknown): number | undefined {
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
    if (typeof value === 'string' && value.trim()) {
      const parsed = Date.parse(value);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
    return undefined;
  }

  private decorateCandidates(candidates: NativeSessionCandidate[]): NativeSessionCandidate[] {
    return candidates.map((candidate) => {
      const existing = [...this.sessions.values()].find(
        (s) => s.view.agent === candidate.agent && (s.agentSessionId === candidate.agentSessionId || s.view.nativeSessionId === candidate.agentSessionId),
      );
      return {
        ...candidate,
        ...(existing ? { importedSessionId: existing.view.id } : {}),
      };
    });
  }

  private copy(view: SessionView): SessionView { return structuredClone(view); }
}
