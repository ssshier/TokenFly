/**
 * Shared Relay persistence contract & domain types.
 * Implemented by both Node SQLite (VPS) and Cloudflare D1 (Workers).
 */

export type AccountRole = 'admin' | 'user';
export type DeviceRole = 'host' | 'client' | '';

export const DEFAULT_RELAY_ADMIN_EMAIL = 'admin@tokenfly.local';

// Both SQLite and D1 must respect an administrator handover on restart.
// Look up the replacement and its role in a single snapshot.
export const ACTIVE_ADMIN_SQL = `
  SELECT a.id, a.username, a.display_name, a.role, a.disabled, a.created_at, a.updated_at,
         (SELECT COUNT(*) FROM endpoints e WHERE e.account_id = a.id AND e.revoked = 0) AS endpoint_count
  FROM accounts a
  WHERE a.role = 'admin' AND a.disabled = 0
  LIMIT 1
`;

export const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
export const MAX_SESSIONS = 512;
export const MAX_ENROLLMENT_TOKENS = 512;
export const ENROLLMENT_TTL_MS = 15 * 60 * 1000;

export const LEGACY_USERNAME_REGEX = /^[a-z0-9_.@+-]{2,128}$/;
const EMAIL_LOCAL_PART = /^[a-z0-9_+-]+(?:\.[a-z0-9_+-]+)*$/;
const EMAIL_DOMAIN_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export interface RelayEndpointRecord {
  id: string;
  publicKey: Uint8Array;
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

export interface MaintenanceCleanupResult {
  sessionsRemoved: number;
  enrollmentTokensRemoved: number;
  replayNoncesRemoved: number;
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

export function isAccountEmail(value: string): boolean {
  if (value.length > 254) return false;
  const [local, domain, extra] = value.split('@');
  if (!domain || extra !== undefined || local.length > 64 || !EMAIL_LOCAL_PART.test(local)) return false;
  const labels = domain.split('.');
  return labels.length > 1 && labels.every((label) => EMAIL_DOMAIN_LABEL.test(label));
}

export function normalizeAccountEmail(raw: string): string {
  const clean = raw.trim().toLowerCase();
  if (!isAccountEmail(clean)) {
    throw new Error('Invalid email address');
  }
  return clean;
}

export function validatePasswordStrength(password: string): void {
  if (typeof password !== 'string' || password.length < 12 || password.length > 1024) {
    throw new Error('Password must be 12-1024 characters');
  }
}

export interface RelayStore {
  getRelayId(): Promise<string>;
  ensureAdminAccount(usernameRaw: string, password: string, displayName?: string): Promise<RelayAccount>;
  createAccount(input: {
    username: string;
    password: string;
    displayName?: string;
    role?: AccountRole;
  }): Promise<RelayAccount>;
  authenticateAccount(usernameRaw: string, password: string): Promise<RelayAccount | undefined>;
  changePassword(accountId: string, currentPassword: string, newPassword: string): Promise<void>;
  listAccounts(): Promise<RelayAccount[]>;
  getAccountById(id: string): Promise<RelayAccount | undefined>;
  updateAccount(
    accountId: string,
    patch: { displayName?: string; role?: AccountRole; disabled?: boolean; password?: string },
  ): Promise<{ account: RelayAccount; revokedEndpointIds: string[] }>;
  deleteAccount(accountId: string, actorAccountId?: string): Promise<string[]>;
  createSession(accountId: string, ttlMs?: number): Promise<{ token: string; expiresAt: number }>;
  authenticateSession(rawToken: string): Promise<AccountSession | undefined>;
  deleteSession(rawToken: string): Promise<void>;
  createEnrollmentToken(
    accountId: string,
    options?: { maxUses?: number; ttlMs?: number },
  ): Promise<{ token: string; tokenId: string; expiresAt: number; remainingUses: number }>;
  listEnrollmentTokens(accountId: string): Promise<EnrollmentTokenRecord[]>;
  deleteEnrollmentToken(tokenId: string, ownerAccountId?: string): Promise<boolean>;
  validateEnrollmentToken(rawToken: string): Promise<EnrollmentTokenRecord | undefined>;
  consumeEnrollmentToken(rawToken: string): Promise<EnrollmentTokenRecord | undefined>;
  registerEndpoint(
    id: string,
    publicKey: Uint8Array,
    meta?: { accountId?: string; label?: string; deviceId?: string; deviceRole?: DeviceRole; allowReactivate?: boolean },
  ): Promise<{ status: 'created' | 'existing'; replacedEndpointIds: string[] }>;
  getEndpoint(id: string): Promise<RelayEndpointRecord | undefined>;
  listEndpoints(accountId?: string): Promise<Array<RelayEndpointRecord & { ownerUsername?: string }>>;
  touchEndpoint(id: string): Promise<void>;
  revokeEndpoint(id: string, ownerAccountId?: string): Promise<boolean>;
  deleteEndpoint(id: string, ownerAccountId?: string): Promise<boolean>;
  clearRevokedEndpoints(ownerAccountId?: string): Promise<number>;
  getIceConfig(): Promise<RelayIceConfig | undefined>;
  setIceConfig(config: RelayIceConfig): Promise<RelayIceConfig>;
  deleteIceConfig(): Promise<boolean>;
  cleanupExpiredData(): Promise<MaintenanceCleanupResult>;
}
