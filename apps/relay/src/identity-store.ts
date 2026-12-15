import { closeSync, mkdirSync, openSync } from 'node:fs';
import { join } from 'node:path';
import { createCipheriv, createDecipheriv, createHash, pbkdf2Sync, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { CONFIG_SECRET_ENC_PREFIX, HEX_8, PBKDF2_ITERATIONS, PBKDF2_PREFIX, parseConfigEncryptionKey } from './core/crypto.ts';
import { HttpStatusError } from './core/ice.ts';
import { ACTIVE_ADMIN_SQL, type MaintenanceCleanupResult } from './core/store.ts';

export type AccountRole = 'admin' | 'user';
export type DeviceRole = 'host' | 'client' | '';
export const DEFAULT_RELAY_ADMIN_EMAIL = 'admin@tokenfly.local';

export interface RelayEndpoint {
  id: string;
  publicKey: Buffer;
  revoked: boolean;
  accountId?: string;
  deviceId: string;
  deviceRole: DeviceRole;
  label: string;
  createdAt: number;
  lastSeenAt?: number;
}

export interface RelayAccount {
  id: string;
  username: string;
  displayName: string;
  role: AccountRole;
  disabled: boolean;
  createdAt: number;
  updatedAt: number;
  endpointCount: number;
}

export interface AccountSession {
  account: RelayAccount;
  expiresAt: number;
}

export interface EnrollmentTokenRecord {
  tokenId: string;
  accountId: string;
  remainingUses: number;
  expiresAt: number;
}

export interface RelayIceConfig {
  stunUrls: string[];
  turnUrls: string[];
  turnSecret?: string;
  turnUsername?: string;
  turnPassword?: string;
  turnTtlSeconds: number;
  enableDefaultStun: boolean;
}

const HEX_16 = /^[0-9a-f]{32}$/;
const HEX_32 = /^[0-9a-f]{64}$/;
const LEGACY_USERNAME_REGEX = /^[a-z0-9_.@+-]{2,128}$/;
const EMAIL_LOCAL_PART = /^[a-z0-9_+-]+(?:\.[a-z0-9_+-]+)*$/;
const EMAIL_DOMAIN_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const MAX_SESSIONS = 512;
const MAX_ENROLLMENT_TOKENS = 512;
const ENROLLMENT_TTL_MS = 15 * 60 * 1000;

function hashToken(raw: string): string {
  return createHash('sha256').update(raw, 'utf8').digest('hex');
}

function hashPassword(password: string, salt = randomBytes(16).toString('hex')): { salt: string; hash: string } {
  const derived = pbkdf2Sync(password, salt, PBKDF2_ITERATIONS, 32, 'sha256').toString('hex');
  return { salt, hash: `${PBKDF2_PREFIX}${PBKDF2_ITERATIONS}$${derived}` };
}

function verifyPassword(password: string, salt: string, expectedHash: string): boolean {
  if (expectedHash.startsWith(PBKDF2_PREFIX)) {
    const parts = expectedHash.split('$');
    if (parts.length !== 3) return false;
    const iterations = Number(parts[1]);
    const hex = parts[2] ?? '';
    if (!Number.isSafeInteger(iterations) || iterations < 10_000 || iterations > 600_000 || !HEX_32.test(hex)) {
      return false;
    }
    const actual = pbkdf2Sync(password, salt, iterations, 32, 'sha256');
    const expected = Buffer.from(hex, 'hex');
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  }
  const actual = scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHash, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/**
 * Relay metadata, account directory, and hashed sessions.
 * No business payloads, E2EE private keys, or plaintext passwords are stored.
 */
const CONFIG_SECRET_AAD = Buffer.from('tokenfly-relay-v1:config-secret', 'utf8');

function encryptConfigSecretSync(key: Buffer, plaintext: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(CONFIG_SECRET_AAD);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${CONFIG_SECRET_ENC_PREFIX}${iv.toString('hex')}:${Buffer.concat([encrypted, tag]).toString('hex')}`;
}

function decryptConfigSecretSync(key: Buffer | undefined, stored: string): string | undefined {
  if (!stored.startsWith(CONFIG_SECRET_ENC_PREFIX)) return stored;
  if (!key) return undefined;
  const rest = stored.slice(CONFIG_SECRET_ENC_PREFIX.length);
  const parts = rest.split(':');
  if (parts.length !== 2 || parts[0]!.length !== 24 || parts[1]!.length < 32) return undefined;
  try {
    const iv = Buffer.from(parts[0]!, 'hex');
    const cipherAndTag = Buffer.from(parts[1]!, 'hex');
    if (iv.length !== 12 || cipherAndTag.length < 16) return undefined;
    const ciphertext = cipherAndTag.subarray(0, cipherAndTag.length - 16);
    const tag = cipherAndTag.subarray(cipherAndTag.length - 16);
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(CONFIG_SECRET_AAD);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch {
    return undefined;
  }
}

export class RelayIdentityStore {
  private readonly database: DatabaseSync;
  private readonly configKey?: Buffer;
  private readonly requireEncryptedTurnSecrets: boolean;
  readonly relayId: string;

  constructor(directory?: string, options: { configKey?: string; requireEncryptedTurnSecrets?: boolean } = {}) {
    const parsedConfigKey = parseConfigEncryptionKey(options.configKey);
    this.configKey = parsedConfigKey ? Buffer.from(parsedConfigKey) : undefined;
    this.requireEncryptedTurnSecrets = Boolean(options.requireEncryptedTurnSecrets);
    let path = ':memory:';
    if (directory) {
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      path = join(directory, 'relay.sqlite');
      closeSync(openSync(path, 'a', 0o600));
    }
    const database = new DatabaseSync(path);
    try {
      database.exec('PRAGMA busy_timeout=250; PRAGMA journal_mode=WAL; PRAGMA locking_mode=EXCLUSIVE; PRAGMA synchronous=FULL;');
      const version = Number(database.prepare('PRAGMA user_version').get()?.user_version);
      const hasTable = (name: string) =>
        Boolean(database.prepare("SELECT 1 AS present FROM sqlite_schema WHERE type = 'table' AND name = ?").get(name));
      const endpointTable = hasTable('endpoints');
      const metadataTable = hasTable('relay_metadata');
      const relayInfoTable = hasTable('relay_info');
      const accountsTable = hasTable('accounts');

      if (
        ![0, 1, 2, 3, 4].includes(version) ||
        (version === 0 && (endpointTable || metadataTable || relayInfoTable || accountsTable)) ||
        (version >= 1 && (!endpointTable || !metadataTable)) ||
        (version === 1 && (relayInfoTable || accountsTable)) ||
        (version === 2 && (!relayInfoTable || accountsTable)) ||
        (version >= 3 && (!relayInfoTable || !accountsTable))
      ) {
        throw new Error('Unsupported or damaged relay metadata schema');
      }

      const relayId = version >= 2
        ? database.prepare("SELECT value FROM relay_info WHERE key = 'relay-id'").get()?.value
        : randomBytes(16).toString('hex');
      if (typeof relayId !== 'string' || !HEX_16.test(relayId)) throw new Error('Invalid relay identity');

      database.exec(`BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS endpoints (
        id TEXT PRIMARY KEY,
        public_key BLOB NOT NULL CHECK(length(public_key) = 65),
        revoked INTEGER NOT NULL DEFAULT 0 CHECK(revoked IN (0, 1)),
        account_id TEXT,
        device_id TEXT NOT NULL DEFAULT '',
        device_role TEXT NOT NULL DEFAULT '',
        label TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        last_seen_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS relay_metadata (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS relay_info (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS accounts (
        id TEXT PRIMARY KEY,
        username TEXT UNIQUE NOT NULL,
        display_name TEXT NOT NULL,
        role TEXT NOT NULL CHECK(role IN ('admin', 'user')),
        password_salt TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        disabled INTEGER NOT NULL DEFAULT 0 CHECK(disabled IN (0, 1)),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS account_sessions (
        token_hash TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS enrollment_tokens (
        token_hash TEXT PRIMARY KEY,
        token_id TEXT NOT NULL,
        account_id TEXT NOT NULL,
        remaining_uses INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS replay_nonces (
        cache_key TEXT PRIMARY KEY,
        expires_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_replay_nonces_exp ON replay_nonces(expires_at);
      INSERT INTO relay_metadata(key, value) VALUES ('instance-lock', 1)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value;`);

      if (version >= 1 && version < 4) {
        const cols = database.prepare('PRAGMA table_info(endpoints)').all() as Array<{ name: string }>;
        const colNames = new Set(cols.map((c) => c.name));
        if (!colNames.has('account_id')) database.exec('ALTER TABLE endpoints ADD COLUMN account_id TEXT;');
        if (!colNames.has('device_id')) database.exec("ALTER TABLE endpoints ADD COLUMN device_id TEXT NOT NULL DEFAULT '';");
        if (!colNames.has('device_role')) database.exec("ALTER TABLE endpoints ADD COLUMN device_role TEXT NOT NULL DEFAULT '';");
        if (!colNames.has('label')) database.exec("ALTER TABLE endpoints ADD COLUMN label TEXT NOT NULL DEFAULT '';");
        if (!colNames.has('last_seen_at')) database.exec('ALTER TABLE endpoints ADD COLUMN last_seen_at INTEGER;');
      }

      if (version < 2) {
        database.prepare("INSERT INTO relay_info(key, value) VALUES ('relay-id', ?)").run(relayId);
      }
      database.exec('PRAGMA user_version=4; COMMIT;');
      this.relayId = relayId;
    } catch (error) {
      database.close();
      throw error;
    }
    this.database = database;
  }

  ensureAdminAccount(usernameRaw: string, password: string, displayName = '管理员'): RelayAccount {
    const username = normalizeAccountEmail(usernameRaw);
    const existing = this.getAccountByUsername(username);
    if (existing?.role === 'admin') return existing;
    const legacy = existing ? undefined : this.getAccountByUsername('admin');
    if (legacy?.role === 'admin') {
      // Preserve the original account ID, password, and device ownership during upgrade.
      this.database.prepare('UPDATE accounts SET username = ?, updated_at = ? WHERE id = ?')
        .run(username, Date.now(), legacy.id);
      return this.getAccountById(legacy.id)!;
    }

    // Bootstrap credentials do not override a later demotion or deletion.
    const active = this.database.prepare(ACTIVE_ADMIN_SQL).get();
    if (active) return mapAccountRow(active);
    if (existing) throw new Error(`Account "${username}" already exists with non-admin role`);
    return this.createAccount({ username, password, displayName, role: 'admin' });
  }

  createAccount(input: {
    username: string;
    password: string;
    displayName?: string;
    role?: AccountRole;
  }): RelayAccount {
    const username = normalizeAccountEmail(input.username);
    validatePasswordStrength(input.password);
    const role: AccountRole = input.role === 'admin' ? 'admin' : 'user';
    const displayName = (input.displayName ?? username).trim().slice(0, 64) || username;
    if (this.getAccountByUsername(username)) {
      throw new Error('Account already exists');
    }
    const id = randomBytes(16).toString('hex');
    const now = Date.now();
    const { salt, hash } = hashPassword(input.password);
    this.database.prepare(
      'INSERT INTO accounts(id, username, display_name, role, password_salt, password_hash, disabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)',
    ).run(id, username, displayName, role, salt, hash, now, now);
    return this.getAccountById(id)!;
  }

  authenticateAccount(usernameRaw: string, password: string): RelayAccount | undefined {
    const username = usernameRaw.trim().toLowerCase();
    if ((!LEGACY_USERNAME_REGEX.test(username) && !isAccountEmail(username)) || !password || password.length > 1024) return undefined;
    const row = this.database.prepare(
      'SELECT id, password_salt, password_hash, disabled FROM accounts WHERE lower(username) = ?',
    ).get(username) as { id: string; password_salt: string; password_hash: string; disabled: number } | undefined;
    if (!row || row.disabled === 1) return undefined;
    if (!verifyPassword(password, row.password_salt, row.password_hash)) return undefined;
    return this.getAccountById(row.id);
  }

  changePassword(accountId: string, currentPassword: string, newPassword: string): void {
    const row = this.database.prepare(
      'SELECT password_salt, password_hash, disabled FROM accounts WHERE id = ?',
    ).get(accountId) as { password_salt: string; password_hash: string; disabled: number } | undefined;
    if (!row || row.disabled === 1) throw new Error('Account unavailable');
    if (!verifyPassword(currentPassword, row.password_salt, row.password_hash)) {
      throw new Error('Invalid current password');
    }
    validatePasswordStrength(newPassword);
    const { salt, hash } = hashPassword(newPassword);
    this.database.prepare('UPDATE accounts SET password_salt = ?, password_hash = ?, updated_at = ? WHERE id = ?')
      .run(salt, hash, Date.now(), accountId);
    this.database.prepare('DELETE FROM account_sessions WHERE account_id = ?').run(accountId);
  }

  listAccounts(): RelayAccount[] {
    const rows = this.database.prepare(`
      SELECT a.id, a.username, a.display_name, a.role, a.disabled, a.created_at, a.updated_at,
             COUNT(CASE WHEN e.revoked = 0 THEN 1 END) AS endpoint_count
      FROM accounts a
      LEFT JOIN endpoints e ON e.account_id = a.id
      GROUP BY a.id
      ORDER BY a.created_at ASC
    `).all() as Array<Record<string, unknown>>;
    return rows.map(mapAccountRow);
  }

  getAccountById(id: string): RelayAccount | undefined {
    if (!HEX_16.test(id)) return undefined;
    const row = this.database.prepare(`
      SELECT a.id, a.username, a.display_name, a.role, a.disabled, a.created_at, a.updated_at,
             COUNT(CASE WHEN e.revoked = 0 THEN 1 END) AS endpoint_count
      FROM accounts a
      LEFT JOIN endpoints e ON e.account_id = a.id
      WHERE a.id = ?
      GROUP BY a.id
    `).get(id) as Record<string, unknown> | undefined;
    return row ? mapAccountRow(row) : undefined;
  }

  getAccountByUsername(usernameRaw: string): RelayAccount | undefined {
    const username = usernameRaw.trim().toLowerCase();
    const row = this.database.prepare(`
      SELECT a.id, a.username, a.display_name, a.role, a.disabled, a.created_at, a.updated_at,
             COUNT(CASE WHEN e.revoked = 0 THEN 1 END) AS endpoint_count
      FROM accounts a
      LEFT JOIN endpoints e ON e.account_id = a.id
      WHERE lower(a.username) = ?
      GROUP BY a.id
    `).get(username) as Record<string, unknown> | undefined;
    return row ? mapAccountRow(row) : undefined;
  }

  updateAccount(
    accountId: string,
    patch: { displayName?: string; role?: AccountRole; disabled?: boolean; password?: string },
  ): { account: RelayAccount; revokedEndpointIds: string[] } {
    const existing = this.getAccountById(accountId);
    if (!existing) throw new Error('Account not found');
    const nextRole = patch.role ?? existing.role;
    const nextDisabled = patch.disabled ?? existing.disabled;
    if ((existing.role === 'admin' && !existing.disabled) && (nextRole !== 'admin' || nextDisabled)) {
      const activeAdmins = Number(
        (this.database.prepare("SELECT COUNT(*) AS cnt FROM accounts WHERE role = 'admin' AND disabled = 0").get() as { cnt: number }).cnt,
      );
      if (activeAdmins <= 1) {
        throw new Error('Cannot disable or demote the last active admin');
      }
    }
    const nextDisplay = patch.displayName !== undefined
      ? (patch.displayName.trim().slice(0, 64) || existing.username)
      : existing.displayName;
    const now = Date.now();
    if (patch.password !== undefined) {
      validatePasswordStrength(patch.password);
      const { salt, hash } = hashPassword(patch.password);
      this.database.prepare(
        'UPDATE accounts SET display_name = ?, role = ?, disabled = ?, password_salt = ?, password_hash = ?, updated_at = ? WHERE id = ?',
      ).run(nextDisplay, nextRole, nextDisabled ? 1 : 0, salt, hash, now, accountId);
      this.database.prepare('DELETE FROM account_sessions WHERE account_id = ?').run(accountId);
    } else {
      this.database.prepare(
        'UPDATE accounts SET display_name = ?, role = ?, disabled = ?, updated_at = ? WHERE id = ?',
      ).run(nextDisplay, nextRole, nextDisabled ? 1 : 0, now, accountId);
    }
    let revokedEndpointIds: string[] = [];
    if (nextDisabled) {
      this.database.prepare('DELETE FROM account_sessions WHERE account_id = ?').run(accountId);
      this.database.prepare('DELETE FROM enrollment_tokens WHERE account_id = ?').run(accountId);
      const rows = this.database.prepare('SELECT id FROM endpoints WHERE account_id = ? AND revoked = 0').all(accountId) as Array<{ id: string }>;
      revokedEndpointIds = rows.map((r) => r.id);
      this.database.prepare('UPDATE endpoints SET revoked = 1 WHERE account_id = ?').run(accountId);
    }
    return { account: this.getAccountById(accountId)!, revokedEndpointIds };
  }

  deleteAccount(accountId: string, actorAccountId?: string): string[] {
    const existing = this.getAccountById(accountId);
    if (!existing) throw new Error('Account not found');
    if (actorAccountId && actorAccountId === accountId) {
      throw new Error('Cannot delete the active signed-in admin account');
    }
    if (existing.role === 'admin' && !existing.disabled) {
      const activeAdmins = Number(
        (this.database.prepare("SELECT COUNT(*) AS cnt FROM accounts WHERE role = 'admin' AND disabled = 0").get() as { cnt: number }).cnt,
      );
      if (activeAdmins <= 1) {
        throw new Error('Cannot delete the last active admin');
      }
    }
    const rows = this.database.prepare('SELECT id FROM endpoints WHERE account_id = ? AND revoked = 0').all(accountId) as Array<{ id: string }>;
    const revokedEndpointIds = rows.map((r) => r.id);
    this.database.exec('BEGIN IMMEDIATE;');
    try {
      this.database.prepare('UPDATE endpoints SET revoked = 1 WHERE account_id = ?').run(accountId);
      this.database.prepare('DELETE FROM account_sessions WHERE account_id = ?').run(accountId);
      this.database.prepare('DELETE FROM enrollment_tokens WHERE account_id = ?').run(accountId);
      this.database.prepare('DELETE FROM accounts WHERE id = ?').run(accountId);
      this.database.exec('COMMIT;');
    } catch (error) {
      this.database.exec('ROLLBACK;');
      throw error;
    }
    return revokedEndpointIds;
  }

  createSession(accountId: string, ttlMs = SESSION_TTL_MS): { token: string; expiresAt: number } {
    const now = Date.now();
    this.database.prepare('DELETE FROM account_sessions WHERE expires_at <= ?').run(now);
    const activeCount = Number((this.database.prepare('SELECT COUNT(*) AS cnt FROM account_sessions').get() as { cnt: number }).cnt);
    if (activeCount >= MAX_SESSIONS) {
      this.database.prepare(
        'DELETE FROM account_sessions WHERE token_hash IN (SELECT token_hash FROM account_sessions ORDER BY expires_at ASC LIMIT ?)',
      ).run(activeCount - MAX_SESSIONS + 1);
    }
    const token = randomBytes(32).toString('hex');
    const expiresAt = now + ttlMs;
    this.database.prepare('INSERT INTO account_sessions(token_hash, account_id, expires_at) VALUES (?, ?, ?)')
      .run(hashToken(token), accountId, expiresAt);
    return { token, expiresAt };
  }

  authenticateSession(rawToken: string): AccountSession | undefined {
    if (!rawToken || rawToken.length > 256) return undefined;
    const now = Date.now();
    const row = this.database.prepare('SELECT account_id, expires_at FROM account_sessions WHERE token_hash = ?')
      .get(hashToken(rawToken)) as { account_id: string; expires_at: number } | undefined;
    if (!row || row.expires_at <= now) {
      if (row) this.database.prepare('DELETE FROM account_sessions WHERE token_hash = ?').run(hashToken(rawToken));
      return undefined;
    }
    const account = this.getAccountById(row.account_id);
    if (!account || account.disabled) return undefined;
    return { account, expiresAt: row.expires_at };
  }

  deleteSession(rawToken: string): void {
    if (!rawToken) return;
    this.database.prepare('DELETE FROM account_sessions WHERE token_hash = ?').run(hashToken(rawToken));
  }

  createEnrollmentToken(
    accountId: string,
    options: { maxUses?: number; ttlMs?: number } = {},
  ): { token: string; tokenId: string; expiresAt: number; remainingUses: number } {
    const account = this.getAccountById(accountId);
    if (!account || account.disabled) throw new Error('Account unavailable');
    const now = Date.now();
    this.database.prepare('DELETE FROM enrollment_tokens WHERE expires_at <= ? OR remaining_uses <= 0').run(now);
    const count = Number((this.database.prepare('SELECT COUNT(*) AS cnt FROM enrollment_tokens').get() as { cnt: number }).cnt);
    if (count >= MAX_ENROLLMENT_TOKENS) {
      throw new Error('Enrollment token limit reached');
    }
    // 64-hex matches RelayClient (Android) & AuthenticatedRelayClient (Node) token validation seamlessly.
    const token = randomBytes(32).toString('hex');
    const tokenId = randomBytes(8).toString('hex');
    const remainingUses = Math.max(1, Math.min(20, Math.floor(options.maxUses ?? 2)));
    const expiresAt = now + Math.max(60_000, Math.min(24 * 60 * 60 * 1000, options.ttlMs ?? ENROLLMENT_TTL_MS));
    this.database.prepare(
      'INSERT INTO enrollment_tokens(token_hash, token_id, account_id, remaining_uses, expires_at) VALUES (?, ?, ?, ?, ?)',
    ).run(hashToken(token), tokenId, accountId, remainingUses, expiresAt);
    return { token, tokenId, expiresAt, remainingUses };
  }

  listEnrollmentTokens(accountId: string): EnrollmentTokenRecord[] {
    const now = Date.now();
    this.database.prepare('DELETE FROM enrollment_tokens WHERE expires_at <= ? OR remaining_uses <= 0').run(now);
    const rows = this.database.prepare(
      'SELECT token_id, account_id, remaining_uses, expires_at FROM enrollment_tokens WHERE account_id = ? ORDER BY expires_at ASC',
    ).all(accountId) as Array<{ token_id: string; account_id: string; remaining_uses: number; expires_at: number }>;
    return rows.map((row) => ({
      tokenId: row.token_id,
      accountId: row.account_id,
      remainingUses: row.remaining_uses,
      expiresAt: row.expires_at,
    }));
  }

  deleteEnrollmentToken(tokenId: string, ownerAccountId?: string): boolean {
    if (!HEX_8.test(tokenId)) return false;
    const row = this.database.prepare(
      'SELECT account_id FROM enrollment_tokens WHERE token_id = ?',
    ).get(tokenId) as { account_id: string } | undefined;
    if (!row) return false;
    if (ownerAccountId !== undefined && row.account_id !== ownerAccountId) {
      throw new Error('Forbidden enrollment token deletion');
    }
    const result = this.database.prepare('DELETE FROM enrollment_tokens WHERE token_id = ?').run(tokenId);
    return Number(result.changes) > 0;
  }

  validateEnrollmentToken(rawToken: string): EnrollmentTokenRecord | undefined {
    if (!HEX_32.test(rawToken)) return undefined;
    const now = Date.now();
    const row = this.database.prepare(
      'SELECT token_id, account_id, remaining_uses, expires_at FROM enrollment_tokens WHERE token_hash = ?',
    ).get(hashToken(rawToken)) as { token_id: string; account_id: string; remaining_uses: number; expires_at: number } | undefined;
    if (!row || row.expires_at <= now || row.remaining_uses <= 0) return undefined;
    const account = this.getAccountById(row.account_id);
    if (!account || account.disabled) return undefined;
    return {
      tokenId: row.token_id,
      accountId: row.account_id,
      remainingUses: row.remaining_uses,
      expiresAt: row.expires_at,
    };
  }

  consumeEnrollmentToken(rawToken: string): EnrollmentTokenRecord | undefined {
    if (!HEX_32.test(rawToken)) return undefined;
    const hash = hashToken(rawToken);
    const now = Date.now();
    this.database.exec('BEGIN IMMEDIATE;');
    try {
      const row = this.database.prepare(
        'SELECT token_id, account_id, remaining_uses, expires_at FROM enrollment_tokens WHERE token_hash = ?',
      ).get(hash) as { token_id: string; account_id: string; remaining_uses: number; expires_at: number } | undefined;
      if (!row || row.expires_at <= now || row.remaining_uses <= 0) {
        this.database.exec('ROLLBACK;');
        return undefined;
      }
      const account = this.getAccountById(row.account_id);
      if (!account || account.disabled) {
        this.database.exec('ROLLBACK;');
        return undefined;
      }
      const nextUses = row.remaining_uses - 1;
      if (nextUses <= 0) {
        this.database.prepare('DELETE FROM enrollment_tokens WHERE token_hash = ?').run(hash);
      } else {
        this.database.prepare('UPDATE enrollment_tokens SET remaining_uses = ? WHERE token_hash = ?').run(nextUses, hash);
      }
      this.database.exec('COMMIT;');
      return {
        tokenId: row.token_id,
        accountId: row.account_id,
        remainingUses: nextUses,
        expiresAt: row.expires_at,
      };
    } catch (error) {
      this.database.exec('ROLLBACK;');
      throw error;
    }
  }

  register(
    id: string,
    publicKey: Buffer,
    meta: { accountId?: string; label?: string; deviceId?: string; deviceRole?: DeviceRole; allowReactivate?: boolean } = {},
  ): 'created' | 'existing' {
    return this.registerEndpoint(id, publicKey, meta).status;
  }

  registerEndpoint(
    id: string,
    publicKey: Buffer,
    meta: { accountId?: string; label?: string; deviceId?: string; deviceRole?: DeviceRole; allowReactivate?: boolean } = {},
  ): { status: 'created' | 'existing'; replacedEndpointIds: string[] } {
    if (!HEX_16.test(id) || publicKey.length !== 65 || publicKey[0] !== 4) throw new Error('Invalid endpoint');
    const cleanLabel = (meta.label ?? '').trim().slice(0, 64);
    const cleanDeviceId = meta.deviceId && HEX_16.test(meta.deviceId) ? meta.deviceId : '';
    const cleanDeviceRole: DeviceRole = meta.deviceRole === 'host' || meta.deviceRole === 'client' ? meta.deviceRole : '';
    const now = Date.now();
    const existing = this.get(id);
    if (existing) {
      if (!timingSafeEqual(existing.publicKey, publicKey)) throw new Error('Endpoint unavailable');
      if (meta.accountId && existing.accountId && existing.accountId !== meta.accountId) {
        throw new Error('Endpoint owned by another account');
      }
      if (existing.revoked && !meta.allowReactivate) throw new Error('Endpoint unavailable');
      let replacedEndpointIds: string[] = [];
      this.database.exec('BEGIN IMMEDIATE;');
      try {
        this.database.prepare(`
          UPDATE endpoints
          SET revoked = 0,
              account_id = COALESCE(account_id, ?),
              device_id = CASE WHEN ? != '' THEN ? ELSE device_id END,
              device_role = CASE WHEN ? != '' THEN ? ELSE device_role END,
              label = CASE WHEN ? != '' THEN ? ELSE label END,
              last_seen_at = ?
          WHERE id = ?
        `).run(meta.accountId ?? null, cleanDeviceId, cleanDeviceId, cleanDeviceRole, cleanDeviceRole, cleanLabel, cleanLabel, now, id);
        if (meta.accountId && cleanDeviceId) {
          const rows = this.database.prepare(
            'SELECT id FROM endpoints WHERE account_id = ? AND device_id = ? AND device_role = ? AND id != ?',
          ).all(meta.accountId, cleanDeviceId, cleanDeviceRole, id) as Array<{ id: string }>;
          replacedEndpointIds = rows.map((r) => r.id);
          this.database.prepare(
            'DELETE FROM endpoints WHERE account_id = ? AND device_id = ? AND device_role = ? AND id != ?',
          ).run(meta.accountId, cleanDeviceId, cleanDeviceRole, id);
        }
        this.database.exec('COMMIT;');
      } catch (error) {
        this.database.exec('ROLLBACK;');
        throw error;
      }
      return { status: 'existing', replacedEndpointIds };
    }
    let replacedEndpointIds: string[] = [];
    this.database.exec('BEGIN IMMEDIATE;');
    try {
      if (meta.accountId && cleanDeviceId) {
        const rows = this.database.prepare(
          'SELECT id FROM endpoints WHERE account_id = ? AND device_id = ? AND device_role = ?',
        ).all(meta.accountId, cleanDeviceId, cleanDeviceRole) as Array<{ id: string }>;
        replacedEndpointIds = rows.map((r) => r.id);
        this.database.prepare(
          'DELETE FROM endpoints WHERE account_id = ? AND device_id = ? AND device_role = ?',
        ).run(meta.accountId, cleanDeviceId, cleanDeviceRole);
      }
      this.database.prepare(
        'INSERT INTO endpoints(id, public_key, account_id, device_id, device_role, label, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      ).run(id, publicKey, meta.accountId ?? null, cleanDeviceId, cleanDeviceRole, cleanLabel, now, now);
      this.database.exec('COMMIT;');
    } catch (error) {
      this.database.exec('ROLLBACK;');
      throw error;
    }
    return { status: 'created', replacedEndpointIds };
  }

  get(id: string): RelayEndpoint | undefined {
    if (!HEX_16.test(id)) return undefined;
    const row = this.database.prepare(
      'SELECT public_key, revoked, account_id, device_id, device_role, label, created_at, last_seen_at FROM endpoints WHERE id = ?',
    ).get(id) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    const role = row.device_role === 'host' || row.device_role === 'client' ? row.device_role : '';
    return {
      id,
      publicKey: Buffer.from(row.public_key as Uint8Array),
      revoked: row.revoked === 1,
      accountId: typeof row.account_id === 'string' ? row.account_id : undefined,
      deviceId: typeof row.device_id === 'string' ? row.device_id : '',
      deviceRole: role,
      label: typeof row.label === 'string' ? row.label : '',
      createdAt: Number(row.created_at),
      lastSeenAt: typeof row.last_seen_at === 'number' ? row.last_seen_at : undefined,
    };
  }

  listEndpoints(accountId?: string): Array<RelayEndpoint & { ownerUsername?: string }> {
    const sql = accountId
      ? `SELECT e.id, e.public_key, e.revoked, e.account_id, e.device_id, e.device_role, e.label, e.created_at, e.last_seen_at, a.username AS owner_username
         FROM endpoints e LEFT JOIN accounts a ON a.id = e.account_id WHERE e.account_id = ? ORDER BY COALESCE(e.last_seen_at, e.created_at) DESC`
      : `SELECT e.id, e.public_key, e.revoked, e.account_id, e.device_id, e.device_role, e.label, e.created_at, e.last_seen_at, a.username AS owner_username
         FROM endpoints e LEFT JOIN accounts a ON a.id = e.account_id ORDER BY COALESCE(e.last_seen_at, e.created_at) DESC`;
    const rows = (accountId ? this.database.prepare(sql).all(accountId) : this.database.prepare(sql).all()) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      publicKey: Buffer.from(row.public_key as Uint8Array),
      revoked: row.revoked === 1,
      accountId: typeof row.account_id === 'string' ? row.account_id : undefined,
      deviceId: typeof row.device_id === 'string' ? row.device_id : '',
      deviceRole: row.device_role === 'host' || row.device_role === 'client' ? row.device_role : '',
      label: typeof row.label === 'string' ? row.label : '',
      createdAt: Number(row.created_at),
      lastSeenAt: typeof row.last_seen_at === 'number' ? row.last_seen_at : undefined,
      ownerUsername: typeof row.owner_username === 'string' ? row.owner_username : undefined,
    }));
  }

  touchEndpoint(id: string): void {
    if (!HEX_16.test(id)) return;
    this.database.prepare('UPDATE endpoints SET last_seen_at = ? WHERE id = ?').run(Date.now(), id);
  }

  revoke(id: string, ownerAccountId?: string): boolean {
    if (!HEX_16.test(id)) return false;
    const existing = this.get(id);
    if (!existing) return false;
    if (ownerAccountId !== undefined && existing.accountId !== ownerAccountId) {
      throw new Error('Forbidden endpoint revocation');
    }
    const result = this.database.prepare('UPDATE endpoints SET revoked = 1 WHERE id = ?').run(id);
    return Number(result.changes) > 0;
  }

  deleteEndpoint(id: string, ownerAccountId?: string): boolean {
    if (!HEX_16.test(id)) return false;
    const existing = this.get(id);
    if (!existing) return false;
    if (ownerAccountId !== undefined && existing.accountId !== ownerAccountId) {
      throw new Error('Forbidden endpoint deletion');
    }
    this.database.exec('BEGIN IMMEDIATE;');
    try {
      const result = this.database.prepare('DELETE FROM endpoints WHERE id = ?').run(id);
      this.database.prepare('DELETE FROM replay_nonces WHERE cache_key LIKE ?').run(`${id}:%`);
      this.database.exec('COMMIT;');
      return Number(result.changes) > 0;
    } catch (error) {
      this.database.exec('ROLLBACK;');
      throw error;
    }
  }

  clearRevokedEndpoints(ownerAccountId?: string): number {
    const result = ownerAccountId !== undefined
      ? this.database.prepare('DELETE FROM endpoints WHERE revoked = 1 AND account_id = ?').run(ownerAccountId)
      : this.database.prepare('DELETE FROM endpoints WHERE revoked = 1').run();
    return Number(result.changes);
  }

  consumeReplayNonce(
    endpointId: string,
    nonce: string,
    wallMs: number,
    ttlMs: number,
    maxEntries: number,
  ): boolean {
    const cacheKey = `${endpointId}:${nonce}`;
    const expiresAt = wallMs + ttlMs;
    this.database.exec('BEGIN IMMEDIATE;');
    try {
      this.database.prepare('DELETE FROM replay_nonces WHERE expires_at <= ?').run(wallMs);
      const existing = this.database.prepare('SELECT 1 AS present FROM replay_nonces WHERE cache_key = ?').get(cacheKey);
      if (existing) {
        this.database.exec('COMMIT;');
        return false;
      }
      const count = Number((this.database.prepare('SELECT COUNT(*) AS cnt FROM replay_nonces').get() as { cnt: number }).cnt);
      if (count >= maxEntries) {
        this.database.exec('COMMIT;');
        return false;
      }
      this.database.prepare('INSERT INTO replay_nonces(cache_key, expires_at) VALUES (?, ?)').run(cacheKey, expiresAt);
      this.database.exec('COMMIT;');
      return true;
    } catch (error) {
      this.database.exec('ROLLBACK;');
      throw error;
    }
  }

  getIceConfig(): RelayIceConfig | undefined {
    const row = this.database.prepare("SELECT value FROM relay_info WHERE key = 'ice-config'").get() as { value?: string } | undefined;
    if (!row?.value) return undefined;
    try {
      const parsed = JSON.parse(row.value) as Partial<RelayIceConfig>;
      const turnSecret = typeof parsed.turnSecret === 'string' && parsed.turnSecret
        ? decryptConfigSecretSync(this.configKey, parsed.turnSecret)
        : undefined;
      const turnPassword = typeof parsed.turnPassword === 'string' && parsed.turnPassword
        ? decryptConfigSecretSync(this.configKey, parsed.turnPassword)
        : undefined;
      return {
        stunUrls: Array.isArray(parsed.stunUrls) ? parsed.stunUrls.filter((s): s is string => typeof s === 'string') : [],
        turnUrls: Array.isArray(parsed.turnUrls) ? parsed.turnUrls.filter((s): s is string => typeof s === 'string') : [],
        ...(turnSecret ? { turnSecret } : {}),
        ...(typeof parsed.turnUsername === 'string' && parsed.turnUsername ? { turnUsername: parsed.turnUsername } : {}),
        ...(turnPassword ? { turnPassword } : {}),
        turnTtlSeconds: typeof parsed.turnTtlSeconds === 'number' && Number.isSafeInteger(parsed.turnTtlSeconds) ? parsed.turnTtlSeconds : 300,
        enableDefaultStun: parsed.enableDefaultStun !== false,
      };
    } catch {
      return undefined;
    }
  }

  setIceConfig(config: RelayIceConfig): RelayIceConfig {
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
        ? { turnSecret: encryptConfigSecretSync(this.configKey, normalized.turnSecret) }
        : {}),
      ...(normalized.turnPassword && this.configKey
        ? { turnPassword: encryptConfigSecretSync(this.configKey, normalized.turnPassword) }
        : {}),
    };
    this.database.prepare(
      "INSERT INTO relay_info(key, value) VALUES ('ice-config', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    ).run(JSON.stringify(stored));
    return normalized;
  }

  deleteIceConfig(): boolean {
    const result = this.database.prepare("DELETE FROM relay_info WHERE key = 'ice-config'").run();
    return Number(result.changes) > 0;
  }

  cleanupExpiredData(): MaintenanceCleanupResult {
    const now = Date.now();
    this.database.exec('BEGIN IMMEDIATE;');
    try {
      const sessions = this.database.prepare('DELETE FROM account_sessions WHERE expires_at <= ?').run(now);
      const tokens = this.database.prepare('DELETE FROM enrollment_tokens WHERE expires_at <= ? OR remaining_uses <= 0').run(now);
      const nonces = this.database.prepare('DELETE FROM replay_nonces WHERE expires_at <= ?').run(now);
      this.database.exec('COMMIT;');
      return {
        sessionsRemoved: Number(sessions.changes),
        enrollmentTokensRemoved: Number(tokens.changes),
        replayNoncesRemoved: Number(nonces.changes),
      };
    } catch (error) {
      this.database.exec('ROLLBACK;');
      throw error;
    }
  }

  close(): void {
    this.configKey?.fill(0);
    this.database.close();
  }
}

function isAccountEmail(value: string): boolean {
  if (value.length > 254) return false;
  const [local, domain, extra] = value.split('@');
  if (!domain || extra !== undefined || local.length > 64 || !EMAIL_LOCAL_PART.test(local)) return false;
  const labels = domain.split('.');
  return labels.length > 1 && labels.every((label) => EMAIL_DOMAIN_LABEL.test(label));
}

function normalizeAccountEmail(raw: string): string {
  const clean = raw.trim().toLowerCase();
  if (!isAccountEmail(clean)) {
    throw new Error('Invalid email address');
  }
  return clean;
}

function validatePasswordStrength(password: string): void {
  if (typeof password !== 'string' || password.length < 12 || password.length > 1024) {
    throw new Error('Password must be 12-1024 characters');
  }
}

function mapAccountRow(row: Record<string, unknown>): RelayAccount {
  return {
    id: String(row.id),
    username: String(row.username),
    displayName: String(row.display_name),
    role: row.role === 'admin' ? 'admin' : 'user',
    disabled: row.disabled === 1,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    endpointCount: Number(row.endpoint_count ?? 0),
  };
}
