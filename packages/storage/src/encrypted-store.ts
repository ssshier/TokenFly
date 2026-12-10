import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { closeSync, mkdirSync, openSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { SessionView } from '../../core/src/sessions.ts';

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

/** Encrypts each complete snapshot before it reaches SQLite, including its WAL. */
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
    this.database.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA temp_store=MEMORY; PRAGMA busy_timeout=5000;');
    this.database.exec('CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value BLOB NOT NULL);');
    const check = this.database.prepare('SELECT value FROM metadata WHERE key = ?').get('key-check');
    if (check) {
      try {
        if (this.decrypt('key-check', check.value as Uint8Array).toString('utf8') !== 'tokenfly-storage-v1') throw new Error('Invalid key');
      } catch {
        this.database.close();
        this.key.fill(0);
        throw new Error('Storage key is incorrect or local data is damaged');
      }
    } else {
      this.database.prepare('INSERT INTO metadata(key, value) VALUES (?, ?)').run('key-check', this.encrypt('key-check', Buffer.from('tokenfly-storage-v1')));
    }
    this.database.exec('CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, updated_at INTEGER NOT NULL, snapshot BLOB NOT NULL);');
    this.database.exec('CREATE TABLE IF NOT EXISTS tombstones (id TEXT PRIMARY KEY, deleted_at INTEGER NOT NULL);');
  }

  load(): StoredSession[] {
    const rows = this.database.prepare('SELECT id, updated_at, snapshot FROM sessions ORDER BY updated_at DESC').all();
    return rows.map((row) => {
      const id = String(row.id);
      const value: unknown = JSON.parse(this.decrypt(`session:${id}`, row.snapshot as Uint8Array).toString('utf8'));
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid stored session');
      const record = value as StoredSession;
      if (record.view?.id !== id || !Array.isArray(record.view.timeline) || !Array.isArray(record.operations) || typeof record.agentSessionId !== 'string') {
        throw new Error('Invalid stored session');
      }
      if (typeof record.view.updatedAt !== 'number') {
        record.view.updatedAt = Number(row.updated_at);
      }
      if (typeof record.view.projectionEpoch !== 'number') {
        record.view.projectionEpoch = 1;
      }
      return record;
    });
  }

  save(session: StoredSession): void {
    const updatedAt = typeof session.view.updatedAt === 'number' ? session.view.updatedAt : Date.now();
    const ciphertext = this.encrypt(`session:${session.view.id}`, Buffer.from(JSON.stringify(session), 'utf8'));
    this.database.prepare('DELETE FROM tombstones WHERE id = ?').run(session.view.id);
    this.database.prepare('INSERT INTO sessions(id, updated_at, snapshot) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at, snapshot = excluded.snapshot')
      .run(session.view.id, updatedAt, ciphertext);
  }

  remove(id: string, options?: { tombstone?: boolean; deletedAt?: number }): void {
    this.database.prepare('DELETE FROM sessions WHERE id = ?').run(id);
    if (options?.tombstone) {
      const deletedAt = options.deletedAt ?? Date.now();
      this.database.prepare('INSERT INTO tombstones(id, deleted_at) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET deleted_at = excluded.deleted_at')
        .run(id, deletedAt);
    }
  }

  loadTombstones(sinceMs = 0): SessionTombstone[] {
    const rows = this.database.prepare('SELECT id, deleted_at FROM tombstones WHERE deleted_at > ? ORDER BY deleted_at ASC').all(sinceMs);
    return rows.map((row) => ({ id: String(row.id), deletedAt: Number(row.deleted_at) }));
  }

  pruneTombstonesOlderThan(cutoffMs: number): void {
    this.database.prepare('DELETE FROM tombstones WHERE deleted_at < ?').run(cutoffMs);
  }

  loadRegisteredWorkspaces(): string[] {
    const row = this.database.prepare('SELECT value FROM metadata WHERE key = ?').get('registered-workspaces');
    if (!row) return [];
    const parsed: unknown = JSON.parse(this.decrypt('registered-workspaces', row.value as Uint8Array).toString('utf8'));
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

  private encrypt(context: string, plaintext: Uint8Array): Buffer {
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, nonce);
    cipher.setAAD(Buffer.from(`tokenfly-v1:${context}`, 'utf8'));
    const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    return Buffer.concat([nonce, cipher.getAuthTag(), encrypted]);
  }

  private decrypt(context: string, value: Uint8Array): Buffer {
    const bytes = Buffer.from(value);
    if (bytes.length < 28) throw new Error('Invalid encrypted record');
    const decipher = createDecipheriv('aes-256-gcm', this.key, bytes.subarray(0, 12));
    decipher.setAAD(Buffer.from(`tokenfly-v1:${context}`, 'utf8'));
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
