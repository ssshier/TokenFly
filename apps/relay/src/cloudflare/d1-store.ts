import { HttpStatusError } from '../core/ice.ts';
import {
  HEX_8,
  HEX_16,
  HEX_32,
  constantTimeEqualBytes,
  decryptConfigSecret,
  encryptConfigSecret,
  hashPasswordPbkdf2,
  parseConfigEncryptionKey,
  randomHex,
  sha256Hex,
  verifyPasswordPbkdf2,
} from '../core/crypto.ts';
import {
  ACTIVE_ADMIN_SQL,
  ENROLLMENT_TTL_MS,
  LEGACY_USERNAME_REGEX,
  MAX_ENROLLMENT_TOKENS,
  MAX_SESSIONS,
  SESSION_TTL_MS,
  isAccountEmail,
  normalizeAccountEmail,
  validatePasswordStrength,
  type AccountRole,
  type AccountSession,
  type DeviceRole,
  type EnrollmentTokenRecord,
  type MaintenanceCleanupResult,
  type RelayAccount,
  type RelayEndpointRecord,
  type RelayIceConfig,
  type RelayStore,
} from '../core/store.ts';
import type { D1Database } from './types.ts';

function toUint8Array(raw: unknown): Uint8Array {
  if (raw instanceof Uint8Array) return raw;
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (ArrayBuffer.isView(raw)) {
    return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  }
  if (Array.isArray(raw)) {
    return Uint8Array.from(raw as number[]);
  }
  throw new Error('Invalid binary column in D1');
}

function mapAccountRow(row: Record<string, unknown>): RelayAccount {
  return {
    id: String(row.id),
    username: String(row.username),
    displayName: String(row.display_name),
    role: row.role === 'admin' ? 'admin' : 'user',
    disabled: Number(row.disabled) === 1,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    endpointCount: Number(row.endpoint_count ?? 0),
  };
}

/** Isolate-level immutable relayId cache keyed by D1 binding so per-request D1RelayStore skips redundant reads. */
const relayIdCache = new WeakMap<D1Database, string>();

export interface EndpointWithAccount {
  endpoint: RelayEndpointRecord;
  accountDisabled: boolean;
}

/**
 * Cloudflare D1 implementation of `RelayStore`.
 * Uses PBKDF2-SHA256 (Web Crypto) for password hashing so it stays well within
 * Cloudflare Workers CPU budgets while remaining verifiable by Node SQLite too.
 */
export class D1RelayStore implements RelayStore {
  private readonly db: D1Database;
  private readonly configKey?: Uint8Array<ArrayBuffer>;
  private readonly requireEncryptedTurnSecrets: boolean;

  constructor(db: D1Database, options: { configKey?: string; requireEncryptedTurnSecrets?: boolean } = {}) {
    this.db = db;
    this.configKey = parseConfigEncryptionKey(options.configKey);
    this.requireEncryptedTurnSecrets = Boolean(options.requireEncryptedTurnSecrets);
  }

  async getRelayId(): Promise<string> {
    const cached = relayIdCache.get(this.db);
    if (cached) return cached;
    const existing = await this.db
      .prepare("SELECT value FROM relay_info WHERE key = 'relay-id'")
      .first<{ value: string }>();
    if (existing?.value && HEX_16.test(existing.value)) {
      relayIdCache.set(this.db, existing.value);
      return existing.value;
    }
    const generated = randomHex(16);
    await this.db
      .prepare("INSERT OR IGNORE INTO relay_info(key, value) VALUES ('relay-id', ?)")
      .bind(generated)
      .run();
    const row = await this.db
      .prepare("SELECT value FROM relay_info WHERE key = 'relay-id'")
      .first<{ value: string }>();
    if (!row?.value || !HEX_16.test(row.value)) {
      throw new Error('Failed to initialize relay identity in D1');
    }
    relayIdCache.set(this.db, row.value);
    return row.value;
  }

  async ensureAdminAccount(usernameRaw: string, password: string, displayName = '管理员'): Promise<RelayAccount> {
    const username = normalizeAccountEmail(usernameRaw);
    const existing = await this.getAccountByUsername(username);
    if (existing?.role === 'admin') return existing;
    const legacy = existing ? undefined : await this.getAccountByUsername('admin');
    if (legacy?.role === 'admin') {
      await this.db
        .prepare('UPDATE accounts SET username = ?, updated_at = ? WHERE id = ?')
        .bind(username, Date.now(), legacy.id)
        .run();
      return (await this.getAccountById(legacy.id))!;
    }

    // Bootstrap credentials do not override a later demotion or deletion.
    const active = await this.db.prepare(ACTIVE_ADMIN_SQL).first();
    if (active) return mapAccountRow(active);
    if (existing) throw new Error(`Account "${username}" already exists with non-admin role`);
    return this.createAccount({ username, password, displayName, role: 'admin' });
  }

  async createAccount(input: {
    username: string;
    password: string;
    displayName?: string;
    role?: AccountRole;
  }): Promise<RelayAccount> {
    const username = normalizeAccountEmail(input.username);
    validatePasswordStrength(input.password);
    const role: AccountRole = input.role === 'admin' ? 'admin' : 'user';
    const displayName = (input.displayName ?? username).trim().slice(0, 64) || username;
    if (await this.getAccountByUsername(username)) {
      throw new Error('Account already exists');
    }
    const id = randomHex(16);
    const now = Date.now();
    const { salt, hash } = await hashPasswordPbkdf2(input.password);
    await this.db
      .prepare(
        'INSERT INTO accounts(id, username, display_name, role, password_salt, password_hash, disabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)',
      )
      .bind(id, username, displayName, role, salt, hash, now, now)
      .run();
    return (await this.getAccountById(id))!;
  }

  async authenticateAccount(usernameRaw: string, password: string): Promise<RelayAccount | undefined> {
    const username = usernameRaw.trim().toLowerCase();
    if ((!LEGACY_USERNAME_REGEX.test(username) && !isAccountEmail(username)) || !password || password.length > 1024) {
      return undefined;
    }
    const row = await this.db
      .prepare('SELECT id, password_salt, password_hash, disabled FROM accounts WHERE lower(username) = ?')
      .bind(username)
      .first<{ id: string; password_salt: string; password_hash: string; disabled: number }>();
    if (!row || Number(row.disabled) === 1) return undefined;
    if (!(await verifyPasswordPbkdf2(password, row.password_salt, row.password_hash))) {
      return undefined;
    }
    return this.getAccountById(row.id);
  }

  async changePassword(accountId: string, currentPassword: string, newPassword: string): Promise<void> {
    const row = await this.db
      .prepare('SELECT password_salt, password_hash, disabled FROM accounts WHERE id = ?')
      .bind(accountId)
      .first<{ password_salt: string; password_hash: string; disabled: number }>();
    if (!row || Number(row.disabled) === 1) throw new Error('Account unavailable');
    if (!(await verifyPasswordPbkdf2(currentPassword, row.password_salt, row.password_hash))) {
      throw new Error('Invalid current password');
    }
    validatePasswordStrength(newPassword);
    const { salt, hash } = await hashPasswordPbkdf2(newPassword);
    await this.db.batch([
      this.db
        .prepare('UPDATE accounts SET password_salt = ?, password_hash = ?, updated_at = ? WHERE id = ?')
        .bind(salt, hash, Date.now(), accountId),
      this.db.prepare('DELETE FROM account_sessions WHERE account_id = ?').bind(accountId),
    ]);
  }

  async listAccounts(): Promise<RelayAccount[]> {
    const res = await this.db
      .prepare(`
        SELECT a.id, a.username, a.display_name, a.role, a.disabled, a.created_at, a.updated_at,
               COUNT(CASE WHEN e.revoked = 0 THEN 1 END) AS endpoint_count
        FROM accounts a
        LEFT JOIN endpoints e ON e.account_id = a.id
        GROUP BY a.id
        ORDER BY a.created_at ASC
      `)
      .all<Record<string, unknown>>();
    return res.results.map(mapAccountRow);
  }

  async getAccountById(id: string): Promise<RelayAccount | undefined> {
    if (!HEX_16.test(id)) return undefined;
    const row = await this.db
      .prepare(`
        SELECT a.id, a.username, a.display_name, a.role, a.disabled, a.created_at, a.updated_at,
               COUNT(CASE WHEN e.revoked = 0 THEN 1 END) AS endpoint_count
        FROM accounts a
        LEFT JOIN endpoints e ON e.account_id = a.id
        WHERE a.id = ?
        GROUP BY a.id
      `)
      .bind(id)
      .first<Record<string, unknown>>();
    return row ? mapAccountRow(row) : undefined;
  }

  async getAccountByUsername(usernameRaw: string): Promise<RelayAccount | undefined> {
    const username = usernameRaw.trim().toLowerCase();
    const row = await this.db
      .prepare(`
        SELECT a.id, a.username, a.display_name, a.role, a.disabled, a.created_at, a.updated_at,
               COUNT(CASE WHEN e.revoked = 0 THEN 1 END) AS endpoint_count
        FROM accounts a
        LEFT JOIN endpoints e ON e.account_id = a.id
        WHERE lower(a.username) = ?
        GROUP BY a.id
      `)
      .bind(username)
      .first<Record<string, unknown>>();
    return row ? mapAccountRow(row) : undefined;
  }

  async updateAccount(
    accountId: string,
    patch: { displayName?: string; role?: AccountRole; disabled?: boolean; password?: string },
  ): Promise<{ account: RelayAccount; revokedEndpointIds: string[] }> {
    const existing = await this.getAccountById(accountId);
    if (!existing) throw new Error('Account not found');
    const nextRole = patch.role ?? existing.role;
    const nextDisabled = patch.disabled ?? existing.disabled;
    if (existing.role === 'admin' && !existing.disabled && (nextRole !== 'admin' || nextDisabled)) {
      const cntRow = await this.db
        .prepare("SELECT COUNT(*) AS cnt FROM accounts WHERE role = 'admin' AND disabled = 0")
        .first<{ cnt: number }>();
      if (Number(cntRow?.cnt ?? 0) <= 1) {
        throw new Error('Cannot disable or demote the last active admin');
      }
    }
    const nextDisplay = patch.displayName !== undefined
      ? (patch.displayName.trim().slice(0, 64) || existing.username)
      : existing.displayName;
    const now = Date.now();
    if (patch.password !== undefined) {
      validatePasswordStrength(patch.password);
      const { salt, hash } = await hashPasswordPbkdf2(patch.password);
      await this.db.batch([
        this.db
          .prepare(
            'UPDATE accounts SET display_name = ?, role = ?, disabled = ?, password_salt = ?, password_hash = ?, updated_at = ? WHERE id = ?',
          )
          .bind(nextDisplay, nextRole, nextDisabled ? 1 : 0, salt, hash, now, accountId),
        this.db.prepare('DELETE FROM account_sessions WHERE account_id = ?').bind(accountId),
      ]);
    } else {
      await this.db
        .prepare('UPDATE accounts SET display_name = ?, role = ?, disabled = ?, updated_at = ? WHERE id = ?')
        .bind(nextDisplay, nextRole, nextDisabled ? 1 : 0, now, accountId)
        .run();
    }
    let revokedEndpointIds: string[] = [];
    if (nextDisabled) {
      const results = await this.db.batch<{ id: string }>([
        this.db.prepare('DELETE FROM account_sessions WHERE account_id = ?').bind(accountId),
        this.db.prepare('DELETE FROM enrollment_tokens WHERE account_id = ?').bind(accountId),
        this.db.prepare('UPDATE endpoints SET revoked = 1 WHERE account_id = ? AND revoked = 0 RETURNING id').bind(accountId),
      ]);
      revokedEndpointIds = (results[2]?.results ?? []).map((r) => r.id);
    }
    return { account: (await this.getAccountById(accountId))!, revokedEndpointIds };
  }

  async deleteAccount(accountId: string, actorAccountId?: string): Promise<string[]> {
    const existing = await this.getAccountById(accountId);
    if (!existing) throw new Error('Account not found');
    if (actorAccountId && actorAccountId === accountId) {
      throw new Error('Cannot delete the active signed-in admin account');
    }
    if (existing.role === 'admin' && !existing.disabled) {
      const cntRow = await this.db
        .prepare("SELECT COUNT(*) AS cnt FROM accounts WHERE role = 'admin' AND disabled = 0")
        .first<{ cnt: number }>();
      if (Number(cntRow?.cnt ?? 0) <= 1) {
        throw new Error('Cannot delete the last active admin');
      }
    }
    const results = await this.db.batch<{ id: string }>([
      this.db.prepare('UPDATE endpoints SET revoked = 1 WHERE account_id = ? AND revoked = 0 RETURNING id').bind(accountId),
      this.db.prepare('DELETE FROM account_sessions WHERE account_id = ?').bind(accountId),
      this.db.prepare('DELETE FROM enrollment_tokens WHERE account_id = ?').bind(accountId),
      this.db.prepare('DELETE FROM accounts WHERE id = ?').bind(accountId),
    ]);
    return (results[0]?.results ?? []).map((r) => r.id);
  }

  async createSession(accountId: string, ttlMs = SESSION_TTL_MS): Promise<{ token: string; expiresAt: number }> {
    const now = Date.now();
    await this.db.prepare('DELETE FROM account_sessions WHERE expires_at <= ?').bind(now).run();
    const countRow = await this.db
      .prepare('SELECT COUNT(*) AS cnt FROM account_sessions')
      .first<{ cnt: number }>();
    const activeCount = Number(countRow?.cnt ?? 0);
    if (activeCount >= MAX_SESSIONS) {
      await this.db
        .prepare(
          'DELETE FROM account_sessions WHERE token_hash IN (SELECT token_hash FROM account_sessions ORDER BY expires_at ASC LIMIT ?)',
        )
        .bind(activeCount - MAX_SESSIONS + 1)
        .run();
    }
    const token = randomHex(32);
    const expiresAt = now + ttlMs;
    await this.db
      .prepare('INSERT INTO account_sessions(token_hash, account_id, expires_at) VALUES (?, ?, ?)')
      .bind(await sha256Hex(token), accountId, expiresAt)
      .run();
    return { token, expiresAt };
  }

  async authenticateSession(rawToken: string): Promise<AccountSession | undefined> {
    if (!rawToken || rawToken.length > 256) return undefined;
    const now = Date.now();
    const tokenHash = await sha256Hex(rawToken);
    const row = await this.db
      .prepare('SELECT account_id, expires_at FROM account_sessions WHERE token_hash = ?')
      .bind(tokenHash)
      .first<{ account_id: string; expires_at: number }>();
    if (!row || Number(row.expires_at) <= now) {
      if (row) {
        await this.db.prepare('DELETE FROM account_sessions WHERE token_hash = ?').bind(tokenHash).run();
      }
      return undefined;
    }
    const account = await this.getAccountById(row.account_id);
    if (!account || account.disabled) return undefined;
    return { account, expiresAt: Number(row.expires_at) };
  }

  async deleteSession(rawToken: string): Promise<void> {
    if (!rawToken) return;
    await this.db
      .prepare('DELETE FROM account_sessions WHERE token_hash = ?')
      .bind(await sha256Hex(rawToken))
      .run();
  }

  async createEnrollmentToken(
    accountId: string,
    options: { maxUses?: number; ttlMs?: number } = {},
  ): Promise<{ token: string; tokenId: string; expiresAt: number; remainingUses: number }> {
    const account = await this.getAccountById(accountId);
    if (!account || account.disabled) throw new Error('Account unavailable');
    const now = Date.now();
    await this.db
      .prepare('DELETE FROM enrollment_tokens WHERE expires_at <= ? OR remaining_uses <= 0')
      .bind(now)
      .run();
    const countRow = await this.db
      .prepare('SELECT COUNT(*) AS cnt FROM enrollment_tokens')
      .first<{ cnt: number }>();
    if (Number(countRow?.cnt ?? 0) >= MAX_ENROLLMENT_TOKENS) {
      throw new Error('Enrollment token limit reached');
    }
    const token = randomHex(32);
    const tokenId = randomHex(8);
    const remainingUses = Math.max(1, Math.min(20, Math.floor(options.maxUses ?? 2)));
    const expiresAt = now + Math.max(60_000, Math.min(24 * 60 * 60 * 1000, options.ttlMs ?? ENROLLMENT_TTL_MS));
    await this.db
      .prepare(
        'INSERT INTO enrollment_tokens(token_hash, token_id, account_id, remaining_uses, expires_at) VALUES (?, ?, ?, ?, ?)',
      )
      .bind(await sha256Hex(token), tokenId, accountId, remainingUses, expiresAt)
      .run();
    return { token, tokenId, expiresAt, remainingUses };
  }

  async listEnrollmentTokens(accountId: string): Promise<EnrollmentTokenRecord[]> {
    const now = Date.now();
    await this.db
      .prepare('DELETE FROM enrollment_tokens WHERE expires_at <= ? OR remaining_uses <= 0')
      .bind(now)
      .run();
    const res = await this.db
      .prepare(
        'SELECT token_id, account_id, remaining_uses, expires_at FROM enrollment_tokens WHERE account_id = ? ORDER BY expires_at ASC',
      )
      .bind(accountId)
      .all<{ token_id: string; account_id: string; remaining_uses: number; expires_at: number }>();
    return res.results.map((row) => ({
      tokenId: row.token_id,
      accountId: row.account_id,
      remainingUses: Number(row.remaining_uses),
      expiresAt: Number(row.expires_at),
    }));
  }

  async deleteEnrollmentToken(tokenId: string, ownerAccountId?: string): Promise<boolean> {
    if (!HEX_8.test(tokenId)) return false;
    const row = await this.db
      .prepare('SELECT account_id FROM enrollment_tokens WHERE token_id = ?')
      .bind(tokenId)
      .first<{ account_id: string }>();
    if (!row) return false;
    if (ownerAccountId !== undefined && row.account_id !== ownerAccountId) {
      throw new Error('Forbidden enrollment token deletion');
    }
    const res = await this.db.prepare('DELETE FROM enrollment_tokens WHERE token_id = ?').bind(tokenId).run();
    return Number(res.meta?.changes ?? 0) > 0;
  }

  async validateEnrollmentToken(rawToken: string): Promise<EnrollmentTokenRecord | undefined> {
    if (!HEX_32.test(rawToken)) return undefined;
    const now = Date.now();
    const row = await this.db
      .prepare('SELECT token_id, account_id, remaining_uses, expires_at FROM enrollment_tokens WHERE token_hash = ?')
      .bind(await sha256Hex(rawToken))
      .first<{ token_id: string; account_id: string; remaining_uses: number; expires_at: number }>();
    if (!row || Number(row.expires_at) <= now || Number(row.remaining_uses) <= 0) return undefined;
    const account = await this.getAccountById(row.account_id);
    if (!account || account.disabled) return undefined;
    return {
      tokenId: row.token_id,
      accountId: row.account_id,
      remainingUses: Number(row.remaining_uses),
      expiresAt: Number(row.expires_at),
    };
  }

  async consumeEnrollmentToken(rawToken: string): Promise<EnrollmentTokenRecord | undefined> {
    if (!HEX_32.test(rawToken)) return undefined;
    const hash = await sha256Hex(rawToken);
    const now = Date.now();
    // Atomic decrement in SQLite/D1 via conditional UPDATE ... RETURNING.
    const updated = await this.db
      .prepare(
        'UPDATE enrollment_tokens SET remaining_uses = remaining_uses - 1 WHERE token_hash = ? AND expires_at > ? AND remaining_uses > 0 RETURNING token_id, account_id, remaining_uses, expires_at',
      )
      .bind(hash, now)
      .first<{ token_id: string; account_id: string; remaining_uses: number; expires_at: number }>();
    if (!updated) return undefined;
    const nextUses = Number(updated.remaining_uses);
    if (nextUses <= 0) {
      await this.db.prepare('DELETE FROM enrollment_tokens WHERE token_hash = ?').bind(hash).run();
    }
    const account = await this.getAccountById(updated.account_id);
    if (!account || account.disabled) return undefined;
    return {
      tokenId: updated.token_id,
      accountId: updated.account_id,
      remainingUses: nextUses,
      expiresAt: Number(updated.expires_at),
    };
  }

  async registerEndpoint(
    id: string,
    publicKey: Uint8Array,
    meta: { accountId?: string; label?: string; deviceId?: string; deviceRole?: DeviceRole; allowReactivate?: boolean } = {},
  ): Promise<{ status: 'created' | 'existing'; replacedEndpointIds: string[] }> {
    if (!HEX_16.test(id) || publicKey.byteLength !== 65 || publicKey[0] !== 4) {
      throw new Error('Invalid endpoint');
    }
    const cleanLabel = (meta.label ?? '').trim().slice(0, 64);
    const cleanDeviceId = meta.deviceId && HEX_16.test(meta.deviceId) ? meta.deviceId : '';
    const cleanDeviceRole: DeviceRole = meta.deviceRole === 'host' || meta.deviceRole === 'client' ? meta.deviceRole : '';
    const now = Date.now();
    const existing = await this.getEndpoint(id);
    if (existing) {
      if (!constantTimeEqualBytes(existing.publicKey, publicKey)) throw new Error('Endpoint unavailable');
      if (meta.accountId && existing.accountId && existing.accountId !== meta.accountId) {
        throw new Error('Endpoint owned by another account');
      }
      if (existing.revoked && !meta.allowReactivate) throw new Error('Endpoint unavailable');
      const statements = [
        this.db
          .prepare(`
            UPDATE endpoints
            SET revoked = 0,
                account_id = COALESCE(account_id, ?),
                device_id = CASE WHEN ? != '' THEN ? ELSE device_id END,
                device_role = CASE WHEN ? != '' THEN ? ELSE device_role END,
                label = CASE WHEN ? != '' THEN ? ELSE label END,
                last_seen_at = ?
            WHERE id = ?
          `)
          .bind(
            meta.accountId ?? null,
            cleanDeviceId,
            cleanDeviceId,
            cleanDeviceRole,
            cleanDeviceRole,
            cleanLabel,
            cleanLabel,
            now,
            id,
          ),
      ];
      if (meta.accountId && cleanDeviceId) {
        statements.push(
          this.db
            .prepare('DELETE FROM endpoints WHERE account_id = ? AND device_id = ? AND device_role = ? AND id != ? RETURNING id')
            .bind(meta.accountId, cleanDeviceId, cleanDeviceRole, id),
        );
      }
      const results = await this.db.batch<{ id: string }>(statements);
      const replacedEndpointIds = meta.accountId && cleanDeviceId ? (results[1]?.results ?? []).map((r) => r.id) : [];
      return { status: 'existing', replacedEndpointIds };
    }
    const statements = [];
    if (meta.accountId && cleanDeviceId) {
      statements.push(
        this.db
          .prepare('DELETE FROM endpoints WHERE account_id = ? AND device_id = ? AND device_role = ? RETURNING id')
          .bind(meta.accountId, cleanDeviceId, cleanDeviceRole),
      );
    }
    statements.push(
      this.db
        .prepare(
          'INSERT INTO endpoints(id, public_key, account_id, device_id, device_role, label, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .bind(id, publicKey, meta.accountId ?? null, cleanDeviceId, cleanDeviceRole, cleanLabel, now, now),
    );
    const results = await this.db.batch<{ id: string }>(statements);
    const replacedEndpointIds = meta.accountId && cleanDeviceId ? (results[0]?.results ?? []).map((r) => r.id) : [];
    return { status: 'created', replacedEndpointIds };
  }

  async getEndpoint(id: string): Promise<RelayEndpointRecord | undefined> {
    if (!HEX_16.test(id)) return undefined;
    const row = await this.db
      .prepare(
        'SELECT public_key, revoked, account_id, device_id, device_role, label, created_at, last_seen_at FROM endpoints WHERE id = ?',
      )
      .bind(id)
      .first<Record<string, unknown>>();
    if (!row) return undefined;
    const role: DeviceRole = row.device_role === 'host' || row.device_role === 'client' ? row.device_role : '';
    return {
      id,
      publicKey: toUint8Array(row.public_key),
      revoked: Number(row.revoked) === 1,
      accountId: typeof row.account_id === 'string' ? row.account_id : undefined,
      deviceId: typeof row.device_id === 'string' ? row.device_id : '',
      deviceRole: role,
      label: typeof row.label === 'string' ? row.label : '',
      createdAt: Number(row.created_at),
      lastSeenAt: typeof row.last_seen_at === 'number' ? row.last_seen_at : undefined,
    };
  }

  /** Fetches endpoint record and owner account disabled status in a single D1 query. */
  async getEndpointWithAccount(id: string): Promise<EndpointWithAccount | undefined> {
    if (!HEX_16.test(id)) return undefined;
    const row = await this.db
      .prepare(`
        SELECT e.public_key, e.revoked, e.account_id, e.device_id, e.device_role, e.label, e.created_at, e.last_seen_at,
               a.id AS owner_id, a.disabled AS owner_disabled
        FROM endpoints e
        LEFT JOIN accounts a ON a.id = e.account_id
        WHERE e.id = ?
      `)
      .bind(id)
      .first<Record<string, unknown>>();
    if (!row) return undefined;
    const role: DeviceRole = row.device_role === 'host' || row.device_role === 'client' ? row.device_role : '';
    const accountId = typeof row.account_id === 'string' ? row.account_id : undefined;
    const accountDisabled = accountId !== undefined && (row.owner_id === null || row.owner_id === undefined || Number(row.owner_disabled) === 1);
    return {
      endpoint: {
        id,
        publicKey: toUint8Array(row.public_key),
        revoked: Number(row.revoked) === 1,
        accountId,
        deviceId: typeof row.device_id === 'string' ? row.device_id : '',
        deviceRole: role,
        label: typeof row.label === 'string' ? row.label : '',
        createdAt: Number(row.created_at),
        lastSeenAt: typeof row.last_seen_at === 'number' ? row.last_seen_at : undefined,
      },
      accountDisabled,
    };
  }

  async listEndpoints(accountId?: string): Promise<Array<RelayEndpointRecord & { ownerUsername?: string }>> {
    const stmt = accountId
      ? this.db
          .prepare(`
            SELECT e.id, e.public_key, e.revoked, e.account_id, e.device_id, e.device_role, e.label, e.created_at, e.last_seen_at, a.username AS owner_username
            FROM endpoints e LEFT JOIN accounts a ON a.id = e.account_id
            WHERE e.account_id = ?
            ORDER BY COALESCE(e.last_seen_at, e.created_at) DESC
          `)
          .bind(accountId)
      : this.db.prepare(`
          SELECT e.id, e.public_key, e.revoked, e.account_id, e.device_id, e.device_role, e.label, e.created_at, e.last_seen_at, a.username AS owner_username
          FROM endpoints e LEFT JOIN accounts a ON a.id = e.account_id
          ORDER BY COALESCE(e.last_seen_at, e.created_at) DESC
        `);
    const res = await stmt.all<Record<string, unknown>>();
    return res.results.map((row) => ({
      id: String(row.id),
      publicKey: toUint8Array(row.public_key),
      revoked: Number(row.revoked) === 1,
      accountId: typeof row.account_id === 'string' ? row.account_id : undefined,
      deviceId: typeof row.device_id === 'string' ? row.device_id : '',
      deviceRole: row.device_role === 'host' || row.device_role === 'client' ? row.device_role : '',
      label: typeof row.label === 'string' ? row.label : '',
      createdAt: Number(row.created_at),
      lastSeenAt: typeof row.last_seen_at === 'number' ? row.last_seen_at : undefined,
      ownerUsername: typeof row.owner_username === 'string' ? row.owner_username : undefined,
    }));
  }

  async touchEndpoint(id: string): Promise<void> {
    if (!HEX_16.test(id)) return;
    await this.db.prepare('UPDATE endpoints SET last_seen_at = ? WHERE id = ?').bind(Date.now(), id).run();
  }

  async revokeEndpoint(id: string, ownerAccountId?: string): Promise<boolean> {
    if (!HEX_16.test(id)) return false;
    const existing = await this.getEndpoint(id);
    if (!existing) return false;
    if (ownerAccountId !== undefined && existing.accountId !== ownerAccountId) {
      throw new Error('Forbidden endpoint revocation');
    }
    const res = await this.db.prepare('UPDATE endpoints SET revoked = 1 WHERE id = ?').bind(id).run();
    return Number(res.meta?.changes ?? 0) > 0;
  }

  async deleteEndpoint(id: string, ownerAccountId?: string): Promise<boolean> {
    if (!HEX_16.test(id)) return false;
    const existing = await this.getEndpoint(id);
    if (!existing) return false;
    if (ownerAccountId !== undefined && existing.accountId !== ownerAccountId) {
      throw new Error('Forbidden endpoint deletion');
    }
    const res = await this.db.prepare('DELETE FROM endpoints WHERE id = ?').bind(id).run();
    return Number(res.meta?.changes ?? 0) > 0;
  }

  async clearRevokedEndpoints(ownerAccountId?: string): Promise<number> {
    const res = ownerAccountId !== undefined
      ? await this.db.prepare('DELETE FROM endpoints WHERE revoked = 1 AND account_id = ?').bind(ownerAccountId).run()
      : await this.db.prepare('DELETE FROM endpoints WHERE revoked = 1').run();
    return Number(res.meta?.changes ?? 0);
  }

  async getIceConfig(): Promise<RelayIceConfig | undefined> {
    const row = await this.db
      .prepare("SELECT value FROM relay_info WHERE key = 'ice-config'")
      .first<{ value?: string }>();
    if (!row?.value) return undefined;
    try {
      const parsed = JSON.parse(row.value) as Partial<RelayIceConfig>;
      const turnSecret = typeof parsed.turnSecret === 'string' && parsed.turnSecret
        ? await decryptConfigSecret(this.configKey, parsed.turnSecret)
        : undefined;
      const turnPassword = typeof parsed.turnPassword === 'string' && parsed.turnPassword
        ? await decryptConfigSecret(this.configKey, parsed.turnPassword)
        : undefined;
      return {
        stunUrls: Array.isArray(parsed.stunUrls) ? parsed.stunUrls.filter((s): s is string => typeof s === 'string') : [],
        turnUrls: Array.isArray(parsed.turnUrls) ? parsed.turnUrls.filter((s): s is string => typeof s === 'string') : [],
        ...(turnSecret ? { turnSecret } : {}),
        ...(typeof parsed.turnUsername === 'string' && parsed.turnUsername ? { turnUsername: parsed.turnUsername } : {}),
        ...(turnPassword ? { turnPassword } : {}),
        turnTtlSeconds: typeof parsed.turnTtlSeconds === 'number' && Number.isSafeInteger(parsed.turnTtlSeconds) ? parsed.turnTtlSeconds : 3600,
        enableDefaultStun: parsed.enableDefaultStun !== false,
      };
    } catch {
      return undefined;
    }
  }

  async setIceConfig(config: RelayIceConfig): Promise<RelayIceConfig> {
    const normalized: RelayIceConfig = {
      stunUrls: config.stunUrls,
      turnUrls: config.turnUrls,
      ...(config.turnSecret ? { turnSecret: config.turnSecret } : {}),
      ...(config.turnUsername ? { turnUsername: config.turnUsername } : {}),
      ...(config.turnPassword ? { turnPassword: config.turnPassword } : {}),
      turnTtlSeconds: config.turnTtlSeconds,
      enableDefaultStun: config.enableDefaultStun,
    };
    if ((normalized.turnSecret || normalized.turnPassword) && !this.configKey && this.requireEncryptedTurnSecrets) {
      throw new HttpStatusError(400, 'TOKENFLY_RELAY_CONFIG_KEY must be configured before storing TURN credentials');
    }
    const stored: RelayIceConfig = {
      ...normalized,
      ...(normalized.turnSecret && this.configKey
        ? { turnSecret: await encryptConfigSecret(this.configKey, normalized.turnSecret) }
        : {}),
      ...(normalized.turnPassword && this.configKey
        ? { turnPassword: await encryptConfigSecret(this.configKey, normalized.turnPassword) }
        : {}),
    };
    await this.db
      .prepare("INSERT INTO relay_info(key, value) VALUES ('ice-config', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .bind(JSON.stringify(stored))
      .run();
    return normalized;
  }

  async deleteIceConfig(): Promise<boolean> {
    const res = await this.db.prepare("DELETE FROM relay_info WHERE key = 'ice-config'").run();
    return Number(res.meta?.changes ?? 0) > 0;
  }

  async cleanupExpiredData(): Promise<MaintenanceCleanupResult> {
    const now = Date.now();
    const results = await this.db.batch([
      this.db.prepare('DELETE FROM account_sessions WHERE expires_at <= ?').bind(now),
      this.db.prepare('DELETE FROM enrollment_tokens WHERE expires_at <= ? OR remaining_uses <= 0').bind(now),
    ]);
    return {
      sessionsRemoved: Number(results[0]?.meta?.changes ?? 0),
      enrollmentTokensRemoved: Number(results[1]?.meta?.changes ?? 0),
      replayNoncesRemoved: 0,
    };
  }
}
