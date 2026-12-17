import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { closeSync, mkdirSync, openSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { MediaAttachment } from '../../core/src/media.ts';
import {
  MAX_HISTORY_PAGE_RAW_ITEMS,
  estimateTimelineItemBytes,
  isVisibleHistoryItem,
} from '../../core/src/sessions/projector.ts';
import type {
  HistoryPageOptions,
  SessionSaveOptions,
  SessionView,
  TimelineItem,
} from '../../core/src/sessions/types.ts';

export const STORAGE_SCHEMA_VERSION = 2;
const DEFAULT_INITIAL_TIMELINE_WINDOW = 200;
const MAX_PAGE_BYTES = 256 * 1024;

export interface StoredSession {
  view: SessionView;
  agentSessionId: string;
  creationOperationId?: string;
  operations: Array<[string, { textHash: string; runId: string }]>;
}

export interface SessionTombstone {
  id: string;
  deletedAt: number;
}

export interface TimelineSearchMatch {
  sessionId: string;
  sequence: number;
  kind: TimelineItem['kind'];
  snippet: string;
}

interface EncryptedSessionMeta {
  workspace: string;
  title: string;
  agentSessionId: string;
  nativeSessionId?: string;
  permissionMode?: SessionView['permissionMode'];
  configOptions?: SessionView['configOptions'];
  error?: string;
  creationOperationId?: string;
  canAttemptResume: boolean;
  historyTruncated: boolean;
}

interface EncryptedTimelinePayload {
  text: string;
  code?: string;
  params?: Record<string, string>;
  attachments?: MediaAttachment[];
}

interface EncryptedAttachmentMeta {
  id: string;
  name: string;
  relativePath: string;
  source: MediaAttachment['source'];
}

/**
 * Schema v2 encrypted SQLite store:
 * - `sessions`: plaintext index columns + AES-256-GCM encrypted session metadata
 * - `timeline_items`: per-message encrypted rows supporting incremental upsert & paged lazy loading
 * - `session_operations`: idempotency keys stored outside the session metadata blob
 * - `attachments` & `attachment_refs`: content-addressed attachment dedup & ref-counting
 * - `tombstones` & `metadata`: sync tombstones & global config
 *
 * Legacy v1 databases (pre-release) are automatically wiped and reinitialized under v2.
 */
export class EncryptedStore {
  private readonly database: DatabaseSync;
  private readonly key: Buffer;

  constructor(directory: string, key: Uint8Array) {
    if (key.byteLength !== 32) throw new Error('Storage key must contain 32 bytes');
    this.key = Buffer.from(key);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const path = join(directory, 'tokenfly.sqlite');
    closeSync(openSync(path, 'a', 0o600));
    this.database = new DatabaseSync(path);
    this.database.exec(
      'PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA temp_store=MEMORY; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;',
    );
    this.database.exec('CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value BLOB NOT NULL);');

    const check = this.database.prepare('SELECT value FROM metadata WHERE key = ?').get('key-check');
    if (check) {
      const blob = check.value as Uint8Array;
      let validV2 = false;
      try {
        validV2 = this.decrypt('v2', 'key-check', blob).toString('utf8') === 'tokenfly-storage-v2';
      } catch {
        validV2 = false;
      }

      if (!validV2) {
        let validLegacyV1 = false;
        try {
          validLegacyV1 = this.decrypt('v1', 'key-check', blob).toString('utf8') === 'tokenfly-storage-v1';
        } catch {
          validLegacyV1 = false;
        }
        if (validLegacyV1) {
          // Pre-release v1 database detected with valid key: wipe legacy tables cleanly.
          this.wipeAllTables();
          this.writeV2Header();
        } else {
          this.database.close();
          this.key.fill(0);
          throw new Error('Storage key is incorrect or local data is damaged');
        }
      }
    } else {
      this.writeV2Header();
    }

    this.ensureSchemaV2();
  }

  private wipeAllTables(): void {
    this.database.exec(`
      PRAGMA foreign_keys=OFF;
      DROP TABLE IF EXISTS attachment_refs;
      DROP TABLE IF EXISTS attachments;
      DROP TABLE IF EXISTS session_operations;
      DROP TABLE IF EXISTS timeline_items;
      DROP TABLE IF EXISTS sessions;
      DROP TABLE IF EXISTS tombstones;
      DELETE FROM metadata;
      PRAGMA foreign_keys=ON;
    `);
  }

  private writeV2Header(): void {
    this.database
      .prepare('INSERT INTO metadata(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run('key-check', this.encrypt('key-check', Buffer.from('tokenfly-storage-v2')));
    this.database
      .prepare('INSERT INTO metadata(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run('schema-version', Buffer.from(String(STORAGE_SCHEMA_VERSION), 'utf8'));
  }

  private ensureSchemaV2(): void {
    this.database.exec(`
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        agent TEXT NOT NULL,
        status TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        revision INTEGER NOT NULL,
        projection_epoch INTEGER NOT NULL,
        pinned INTEGER NOT NULL DEFAULT 0,
        archived INTEGER NOT NULL DEFAULT 0,
        item_count INTEGER NOT NULL DEFAULT 0,
        meta_blob BLOB NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_sessions_updated ON sessions(updated_at DESC);

      CREATE TABLE IF NOT EXISTS timeline_items (
        session_id TEXT NOT NULL,
        sequence INTEGER NOT NULL,
        item_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        payload_blob BLOB NOT NULL,
        PRIMARY KEY (session_id, sequence),
        FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_timeline_session_seq ON timeline_items(session_id, sequence DESC);

      CREATE TABLE IF NOT EXISTS session_operations (
        session_id TEXT NOT NULL,
        operation_id TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        op_blob BLOB NOT NULL,
        PRIMARY KEY (session_id, operation_id),
        FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS attachments (
        sha256 TEXT PRIMARY KEY,
        mime_type TEXT NOT NULL,
        size INTEGER NOT NULL,
        ref_count INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        meta_blob BLOB NOT NULL
      );

      CREATE TABLE IF NOT EXISTS attachment_refs (
        session_id TEXT NOT NULL,
        sequence INTEGER NOT NULL,
        attachment_id TEXT NOT NULL,
        sha256 TEXT NOT NULL,
        PRIMARY KEY (session_id, sequence, attachment_id),
        FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE,
        FOREIGN KEY (sha256) REFERENCES attachments(sha256) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_attachment_refs_sha ON attachment_refs(sha256);

      CREATE TABLE IF NOT EXISTS tombstones (
        id TEXT PRIMARY KEY,
        deleted_at INTEGER NOT NULL
      );
    `);
  }

  load(): StoredSession[] {
    const sessionRows = this.database
      .prepare('SELECT id, agent, status, updated_at, revision, projection_epoch, pinned, archived, meta_blob FROM sessions ORDER BY updated_at DESC, id ASC')
      .all();

    const loadItemsStmt = this.database.prepare(
      'SELECT sequence, item_id, kind, payload_blob FROM timeline_items WHERE session_id = ? ORDER BY sequence DESC LIMIT ?',
    );
    const loadOpsStmt = this.database.prepare(
      'SELECT operation_id, op_blob FROM session_operations WHERE session_id = ?',
    );

    return sessionRows.map((row) => {
      const id = String(row.id);
      const meta = JSON.parse(
        this.decrypt('v2', `session-meta:${id}`, row.meta_blob as Uint8Array).toString('utf8'),
      ) as EncryptedSessionMeta;
      if (!meta || typeof meta !== 'object' || typeof meta.agentSessionId !== 'string') {
        throw new Error('Invalid stored session metadata');
      }

      const rawItems = loadItemsStmt.all(id, DEFAULT_INITIAL_TIMELINE_WINDOW).reverse();
      const timeline: TimelineItem[] = rawItems.map((itemRow) => this.decodeTimelineRow(id, itemRow));

      const opRows = loadOpsStmt.all(id);
      const operations: StoredSession['operations'] = opRows.map((opRow) => {
        const opId = String(opRow.operation_id);
        const decoded = JSON.parse(
          this.decrypt('v2', `session-op:${id}:${opId}`, opRow.op_blob as Uint8Array).toString('utf8'),
        ) as { textHash: string; runId: string };
        return [opId, decoded];
      });

      const view: SessionView = {
        id,
        agent: String(row.agent) as SessionView['agent'],
        workspace: meta.workspace,
        title: meta.title,
        status: String(row.status) as SessionView['status'],
        revision: Number(row.revision),
        updatedAt: Number(row.updated_at),
        projectionEpoch: Number(row.projection_epoch) || 1,
        ...(meta.nativeSessionId ? { nativeSessionId: meta.nativeSessionId } : {}),
        timeline,
        historyTruncated: Boolean(meta.historyTruncated),
        canAttemptResume: Boolean(meta.canAttemptResume),
        approvals: [],
        configOptions: meta.configOptions ?? [],
        permissionMode: meta.permissionMode ?? 'default',
        pinned: Number(row.pinned) === 1,
        archived: Number(row.archived) === 1,
        ...(meta.error ? { error: meta.error } : {}),
      };

      return {
        view,
        agentSessionId: meta.agentSessionId,
        ...(meta.creationOperationId ? { creationOperationId: meta.creationOperationId } : {}),
        operations,
      };
    });
  }

  save(session: StoredSession, options?: SessionSaveOptions): void {
    const view = session.view;
    const id = view.id;
    const now = typeof view.updatedAt === 'number' ? view.updatedAt : Date.now();
    const epoch = typeof view.projectionEpoch === 'number' ? view.projectionEpoch : 1;

    const meta: EncryptedSessionMeta = {
      workspace: view.workspace,
      title: view.title,
      agentSessionId: session.agentSessionId,
      ...(view.nativeSessionId ? { nativeSessionId: view.nativeSessionId } : {}),
      permissionMode: view.permissionMode ?? 'default',
      configOptions: view.configOptions ?? [],
      ...(view.error ? { error: view.error } : {}),
      ...(session.creationOperationId ? { creationOperationId: session.creationOperationId } : {}),
      canAttemptResume: Boolean(view.canAttemptResume),
      historyTruncated: Boolean(view.historyTruncated),
    };
    const metaBlob = this.encrypt(`session-meta:${id}`, Buffer.from(JSON.stringify(meta), 'utf8'));

    const existingSession = this.database
      .prepare('SELECT projection_epoch FROM sessions WHERE id = ?')
      .get(id) as { projection_epoch: number } | undefined;
    const epochChanged = Boolean(existingSession && Number(existingSession.projection_epoch) !== epoch);
    const shouldReplaceTimeline = Boolean(options?.replaceTimeline || epochChanged);

    const dirtySet = !shouldReplaceTimeline && options?.dirtySequences
      ? new Set(options.dirtySequences)
      : null;

    this.database.exec('BEGIN IMMEDIATE');
    try {
      this.database.prepare('DELETE FROM tombstones WHERE id = ?').run(id);
      this.database
        .prepare(`
          INSERT INTO sessions(
            id, agent, status, updated_at, created_at, revision, projection_epoch, pinned, archived, item_count, meta_blob
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            agent = excluded.agent,
            status = excluded.status,
            updated_at = excluded.updated_at,
            revision = excluded.revision,
            projection_epoch = excluded.projection_epoch,
            pinned = excluded.pinned,
            archived = excluded.archived,
            meta_blob = excluded.meta_blob
        `)
        .run(
          id,
          view.agent,
          view.status,
          now,
          now,
          view.revision,
          epoch,
          view.pinned ? 1 : 0,
          view.archived ? 1 : 0,
          view.timeline.length,
          metaBlob,
        );

      const touchedShas = new Set<string>();
      if (shouldReplaceTimeline) {
        const oldRefs = this.database
          .prepare('SELECT DISTINCT sha256 FROM attachment_refs WHERE session_id = ?')
          .all(id) as Array<{ sha256: string }>;
        for (const r of oldRefs) touchedShas.add(String(r.sha256));
        this.database.prepare('DELETE FROM attachment_refs WHERE session_id = ?').run(id);
        this.database.prepare('DELETE FROM timeline_items WHERE session_id = ?').run(id);
      }

      const upsertItemStmt = this.database.prepare(`
        INSERT INTO timeline_items(session_id, sequence, item_id, kind, created_at, payload_blob)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(session_id, sequence) DO UPDATE SET
          item_id = excluded.item_id,
          kind = excluded.kind,
          payload_blob = excluded.payload_blob
      `);
      const upsertAttachmentStmt = this.database.prepare(`
        INSERT INTO attachments(sha256, mime_type, size, ref_count, created_at, meta_blob)
        VALUES (?, ?, ?, 0, ?, ?)
        ON CONFLICT(sha256) DO NOTHING
      `);
      const upsertRefStmt = this.database.prepare(`
        INSERT OR IGNORE INTO attachment_refs(session_id, sequence, attachment_id, sha256)
        VALUES (?, ?, ?, ?)
      `);

      for (const item of view.timeline) {
        if (dirtySet && !dirtySet.has(item.sequence)) continue;
        const payload: EncryptedTimelinePayload = {
          text: item.text,
          ...(item.code ? { code: item.code } : {}),
          ...(item.params && Object.keys(item.params).length > 0 ? { params: item.params } : {}),
          ...(item.attachments?.length ? { attachments: item.attachments } : {}),
        };
        const payloadBlob = this.encrypt(
          `item:${id}:${item.sequence}`,
          Buffer.from(JSON.stringify(payload), 'utf8'),
        );
        upsertItemStmt.run(id, item.sequence, item.id, item.kind, now, payloadBlob);

        if (item.attachments?.length) {
          for (const att of item.attachments) {
            const attMeta: EncryptedAttachmentMeta = {
              id: att.id,
              name: att.name,
              relativePath: att.relativePath,
              source: att.source,
            };
            const attBlob = this.encrypt(`att:${att.sha256}`, Buffer.from(JSON.stringify(attMeta), 'utf8'));
            upsertAttachmentStmt.run(att.sha256, att.mimeType, att.size, now, attBlob);
            upsertRefStmt.run(id, item.sequence, att.id, att.sha256);
            touchedShas.add(att.sha256);
          }
        }
      }

      if (touchedShas.size > 0) {
        this.reconcileAttachmentRefCounts(touchedShas);
      }

      const upsertOpStmt = this.database.prepare(`
        INSERT OR IGNORE INTO session_operations(session_id, operation_id, created_at, op_blob)
        VALUES (?, ?, ?, ?)
      `);
      for (const [opId, opVal] of session.operations) {
        const opBlob = this.encrypt(`session-op:${id}:${opId}`, Buffer.from(JSON.stringify(opVal), 'utf8'));
        upsertOpStmt.run(id, opId, now, opBlob);
      }

      const countRow = this.database
        .prepare('SELECT COUNT(*) AS cnt FROM timeline_items WHERE session_id = ?')
        .get(id) as { cnt: number };
      this.database.prepare('UPDATE sessions SET item_count = ? WHERE id = ?').run(Number(countRow?.cnt ?? 0), id);

      this.database.exec('COMMIT');
    } catch (error) {
      try {
        this.database.exec('ROLLBACK');
      } catch {
        // Ignore rollback errors if transaction already aborted.
      }
      throw error;
    }
  }

  loadHistoryPage(
    sessionId: string,
    beforeSequence: number,
    limit: number,
    maxBytes = MAX_PAGE_BYTES,
    options?: HistoryPageOptions,
  ): { items: TimelineItem[]; hasMoreOlder: boolean; oldestSequence: number } {
    const safeLimit = Math.min(Math.max(limit, 1), 100);
    const countVisibleOnly = options?.countVisibleOnly === true;
    const maxRawItems = countVisibleOnly
      ? Math.max(options?.maxRawItems ?? MAX_HISTORY_PAGE_RAW_ITEMS, safeLimit)
      : safeLimit;
    const batchSize = countVisibleOnly ? Math.min(Math.max(safeLimit * 8, 64), 200) : safeLimit;
    const stmt = this.database.prepare(
      'SELECT sequence, item_id, kind, payload_blob FROM timeline_items WHERE session_id = ? AND sequence < ? ORDER BY sequence DESC LIMIT ?',
    );

    const decoded: TimelineItem[] = [];
    let bytes = 0;
    let counted = 0;
    let cursor = beforeSequence;
    let hasMoreOlder = false;

    while (true) {
      const remainingRaw = maxRawItems - decoded.length;
      if (remainingRaw <= 0) {
        hasMoreOlder = stmt.all(sessionId, cursor, 1).length > 0;
        break;
      }
      const fetchCount = Math.min(batchSize, remainingRaw);
      const rows = stmt.all(sessionId, cursor, fetchCount + 1);
      if (rows.length === 0) break;

      const batchHasMore = rows.length > fetchCount;
      const takeLimit = Math.min(rows.length, fetchCount);
      let stoppedEarly = false;
      for (let i = 0; i < takeLimit; i += 1) {
        const item = this.decodeTimelineRow(sessionId, rows[i]);
        const itemBytes = estimateTimelineItemBytes(item);
        if (decoded.length > 0 && bytes + itemBytes > maxBytes) {
          hasMoreOlder = true;
          stoppedEarly = true;
          break;
        }
        bytes += itemBytes;
        decoded.push(item);
        cursor = item.sequence;
        if (!countVisibleOnly || isVisibleHistoryItem(item)) {
          counted += 1;
          if (counted >= safeLimit) {
            hasMoreOlder = i + 1 < takeLimit || batchHasMore;
            stoppedEarly = true;
            break;
          }
        }
      }
      if (stoppedEarly || !batchHasMore) break;
    }

    decoded.reverse();
    return {
      items: decoded,
      hasMoreOlder,
      oldestSequence: decoded[0]?.sequence ?? 0,
    };
  }

  countTimelineItems(sessionId: string): number {
    const row = this.database
      .prepare('SELECT item_count FROM sessions WHERE id = ?')
      .get(sessionId) as { item_count: number } | undefined;
    return Number(row?.item_count ?? 0);
  }

  getAttachmentRefCount(sha256: string): number {
    const row = this.database
      .prepare('SELECT ref_count FROM attachments WHERE sha256 = ?')
      .get(sha256) as { ref_count: number } | undefined;
    return Number(row?.ref_count ?? 0);
  }

  /** Encrypted scan across timeline_items; foundation for future cross-session full-text search. */
  searchTimeline(query: string, options?: { sessionId?: string; limit?: number }): TimelineSearchMatch[] {
    const needle = query.trim().toLowerCase();
    if (!needle) return [];
    const maxMatches = Math.min(Math.max(options?.limit ?? 30, 1), 100);
    const rows = options?.sessionId
      ? this.database
          .prepare(
            'SELECT session_id, sequence, item_id, kind, payload_blob FROM timeline_items WHERE session_id = ? ORDER BY sequence DESC',
          )
          .all(options.sessionId)
      : this.database
          .prepare(`
            SELECT t.session_id, t.sequence, t.item_id, t.kind, t.payload_blob
            FROM timeline_items t
            JOIN sessions s ON s.id = t.session_id
            ORDER BY s.updated_at DESC, t.sequence DESC
          `)
          .all();

    const matches: TimelineSearchMatch[] = [];
    for (const row of rows) {
      const sid = String(row.session_id);
      const item = this.decodeTimelineRow(sid, row);
      const idx = item.text.toLowerCase().indexOf(needle);
      if (idx === -1) continue;
      const start = Math.max(0, idx - 40);
      const end = Math.min(item.text.length, idx + needle.length + 80);
      matches.push({
        sessionId: sid,
        sequence: item.sequence,
        kind: item.kind,
        snippet: item.text.slice(start, end),
      });
      if (matches.length >= maxMatches) break;
    }
    return matches;
  }

  remove(id: string, options?: { tombstone?: boolean; deletedAt?: number }): void {
    this.database.exec('BEGIN IMMEDIATE');
    try {
      const refs = this.database
        .prepare('SELECT DISTINCT sha256 FROM attachment_refs WHERE session_id = ?')
        .all(id) as Array<{ sha256: string }>;
      const touchedShas = new Set(refs.map((r) => String(r.sha256)));

      this.database.prepare('DELETE FROM sessions WHERE id = ?').run(id);

      if (touchedShas.size > 0) {
        this.reconcileAttachmentRefCounts(touchedShas);
      }

      if (options?.tombstone) {
        const deletedAt = options.deletedAt ?? Date.now();
        this.database
          .prepare('INSERT INTO tombstones(id, deleted_at) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET deleted_at = excluded.deleted_at')
          .run(id, deletedAt);
      }
      this.database.exec('COMMIT');
    } catch (error) {
      try {
        this.database.exec('ROLLBACK');
      } catch {
        // Ignore rollback errors.
      }
      throw error;
    }
  }

  loadTombstones(sinceMs = 0): SessionTombstone[] {
    const rows = this.database
      .prepare('SELECT id, deleted_at FROM tombstones WHERE deleted_at > ? ORDER BY deleted_at ASC')
      .all(sinceMs);
    return rows.map((row) => ({ id: String(row.id), deletedAt: Number(row.deleted_at) }));
  }

  pruneTombstonesOlderThan(cutoffMs: number): void {
    this.database.prepare('DELETE FROM tombstones WHERE deleted_at < ?').run(cutoffMs);
  }

  loadRegisteredWorkspaces(): string[] {
    const row = this.database.prepare('SELECT value FROM metadata WHERE key = ?').get('registered-workspaces');
    if (!row) return [];
    const parsed: unknown = JSON.parse(
      this.decrypt('v2', 'registered-workspaces', row.value as Uint8Array).toString('utf8'),
    );
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === 'string' && item.length > 0);
  }

  saveRegisteredWorkspaces(workspaces: string[]): void {
    const ciphertext = this.encrypt('registered-workspaces', Buffer.from(JSON.stringify(workspaces), 'utf8'));
    this.database
      .prepare('INSERT INTO metadata(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run('registered-workspaces', ciphertext);
  }

  close(): void {
    this.database.close();
    this.key.fill(0);
  }

  private decodeTimelineRow(sessionId: string, row: Record<string, unknown>): TimelineItem {
    const sequence = Number(row.sequence);
    const payload = JSON.parse(
      this.decrypt('v2', `item:${sessionId}:${sequence}`, row.payload_blob as Uint8Array).toString('utf8'),
    ) as EncryptedTimelinePayload;
    return {
      id: String(row.item_id),
      sequence,
      kind: String(row.kind) as TimelineItem['kind'],
      text: payload.text,
      ...(payload.code ? { code: payload.code } : {}),
      ...(payload.params ? { params: payload.params } : {}),
      ...(payload.attachments?.length ? { attachments: payload.attachments } : {}),
    };
  }

  private reconcileAttachmentRefCounts(shas: Set<string>): void {
    const countStmt = this.database.prepare('SELECT COUNT(*) AS cnt FROM attachment_refs WHERE sha256 = ?');
    const updateStmt = this.database.prepare('UPDATE attachments SET ref_count = ? WHERE sha256 = ?');
    const deleteStmt = this.database.prepare('DELETE FROM attachments WHERE sha256 = ?');
    for (const sha of shas) {
      const row = countStmt.get(sha) as { cnt: number } | undefined;
      const count = Number(row?.cnt ?? 0);
      if (count <= 0) {
        deleteStmt.run(sha);
      } else {
        updateStmt.run(count, sha);
      }
    }
  }

  private encrypt(context: string, plaintext: Uint8Array): Buffer {
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, nonce);
    cipher.setAAD(Buffer.from(`tokenfly-v2:${context}`, 'utf8'));
    const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    return Buffer.concat([nonce, cipher.getAuthTag(), encrypted]);
  }

  private decrypt(version: 'v1' | 'v2', context: string, value: Uint8Array): Buffer {
    const bytes = Buffer.from(value);
    if (bytes.length < 28) throw new Error('Invalid encrypted record');
    const decipher = createDecipheriv('aes-256-gcm', this.key, bytes.subarray(0, 12));
    decipher.setAAD(Buffer.from(`tokenfly-${version}:${context}`, 'utf8'));
    decipher.setAuthTag(bytes.subarray(12, 28));
    return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]);
  }
}

export function parseStorageKey(value: string): Buffer {
  if (!/^[A-Za-z0-9+/]{43}=$/.test(value)) throw new Error('TOKENFLY_STORAGE_KEY must be a base64-encoded 32-byte key');
  const key = Buffer.from(value, 'base64');
  if (key.byteLength !== 32 || key.toString('base64') !== value) throw new Error('TOKENFLY_STORAGE_KEY must be a base64-encoded 32-byte key');
  return key;
}
