import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createHash, createPublicKey, randomBytes, timingSafeEqual, verify } from 'node:crypto';
import { isIP } from 'node:net';
import { performance } from 'node:perf_hooks';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import { RelayIdentityStore, type AccountRole, type RelayAccount } from './identity-store.ts';
import { CONSOLE_CSS, CONSOLE_HTML, CONSOLE_JS } from './console-ui.ts';
import { connectionProof, registrationProof, type RelayRole } from '../../../packages/protocol/src/relay-auth.ts';

export { connectionProof, registrationProof } from '../../../packages/protocol/src/relay-auth.ts';

type Role = RelayRole;
type Room = Partial<Record<Role, { socket: WebSocket; endpointId: string }>>;
type BaseChallenge = { id: string; nonce: string; endpointId: string; deadline: number; wallDeadline: number };
type Challenge = (BaseChallenge & { purpose: 'register'; publicKey: string; accountId?: string; deviceId?: string; deviceRole?: 'host' | 'client'; label?: string; enrollmentToken?: string; pairingGrantHash?: string }) |
  (BaseChallenge & { purpose: 'connect'; roomId: string; role: Role });
class ChallengeCapacityError extends Error {}
class HttpStatusError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export const SERVER_SHUTDOWN_CLOSE_CODE = 4012;
export const SERVER_SHUTDOWN_CLOSE_REASON = 'SERVER_SHUTDOWN';
export const SLOW_CONSUMER_CLOSE_CODE = 4008;
export const SLOW_CONSUMER_CLOSE_REASON = 'SLOW_CONSUMER';
const DROPPED_ROOM_TTL_MS = 60_000;
const MAX_DROPPED_ROOMS = 4_096;
const MAX_RATE_BUCKETS = 4_096;
const MAX_PAIRING_GRANTS = 1_000;
const MAX_PAIRING_GRANT_TTL_MS = 300_000;

export interface AuthenticatedRelayOptions {
  adminToken: string;
  adminAccount?: {
    username: string;
    password: string;
    displayName?: string;
  };
  dataDir?: string;
  publicUrl?: string;
  allowedHosts?: readonly string[];
  trustedProxyIps?: readonly string[];
  apiRateLimitPerMin?: number;
  upgradeRateLimitPerMin?: number;
  maxFramesPer10s?: number;
  challengeTtlMs?: number;
  heartbeatMs?: number;
  maxChallenges?: number;
  maxClients?: number;
  /** Only for deterministic tests. Both clocks must advance in milliseconds. */
  clock?: { wall: () => number; monotonic: () => number };
}

const HEX_16 = /^[0-9a-f]{32}$/;
const HEX_32 = /^[0-9a-f]{64}$/;
const P256_PUBLIC = /^04[0-9a-f]{128}$/;
const P256_SIGNATURE = /^(?:[0-9a-f]{2}){8,72}$/;
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const P256_SPKI_PREFIX = Buffer.from('3059301306072a8648ce3d020106082a8648ce3d030107034200', 'hex');
const MAX_BODY = 8 * 1024;

function equalSecret(provided: string, expected: string): boolean {
  const left = Buffer.from(provided, 'utf8');
  const right = Buffer.from(expected, 'utf8');
  return left.length === right.length && timingSafeEqual(left, right);
}

function verifyProof(publicKey: Buffer, signature: string, message: Buffer): boolean {
  if (publicKey.length !== 65 || publicKey[0] !== 4 || !P256_SIGNATURE.test(signature)) return false;
  try {
    const key = createPublicKey({ key: Buffer.concat([P256_SPKI_PREFIX, publicKey]), format: 'der', type: 'spki' });
    return verify('sha256', message, key, Buffer.from(signature, 'hex'));
  } catch { return false; }
}

function validRequest(
  request: IncomingMessage,
  allowedOrigin: string | undefined,
  allowedHosts: ReadonlySet<string> | undefined,
  trustedProxyIps: ReadonlySet<string>,
): { ok: true; clientIp: string } | { ok: false } {
  const rawHost = request.headers.host ?? '';
  const host = (rawHost.startsWith('[') ? rawHost.slice(0, rawHost.indexOf(']') + 1) : rawHost.split(':')[0] ?? '').toLowerCase();
  const origin = request.headers.origin;
  const topLevelConsoleNavigation = request.method === 'GET'
    && (request.url === '/' || request.url === '/index.html')
    && request.headers['sec-fetch-mode'] === 'navigate'
    && request.headers['sec-fetch-dest'] === 'document';
  if (request.headers['sec-fetch-site'] === 'cross-site' && !topLevelConsoleNavigation) return { ok: false };
  if (origin) {
    const sameLocalOrigin = !allowedOrigin && origin.toLowerCase() === `http://${rawHost.toLowerCase()}`;
    if (origin !== allowedOrigin && !sameLocalOrigin) return { ok: false };
  }
  const resolvedIp = resolveClientIp(request, trustedProxyIps);
  if (resolvedIp === null) return { ok: false };
  if (!allowedHosts) {
    if (!LOOPBACK.has(request.socket.remoteAddress ?? '') || !host || !['127.0.0.1', 'localhost', '10.0.2.2'].includes(host)) {
      return { ok: false };
    }
    return { ok: true, clientIp: resolvedIp };
  }
  if (!host || !allowedHosts.has(host)) return { ok: false };
  return { ok: true, clientIp: resolvedIp };
}

export function normalizeIp(value: string): string | null {
  const family = isIP(value);
  if (family === 4) return value.toLowerCase();
  if (family !== 6) return null;
  let canonical: string;
  try {
    canonical = new URL(`http://[${value}]/`).hostname.slice(1, -1);
  } catch {
    return null;
  }
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(canonical);
  if (!mapped) return canonical;
  const high = Number.parseInt(mapped[1], 16);
  const low = Number.parseInt(mapped[2], 16);
  return `${high >>> 8}.${high & 0xff}.${low >>> 8}.${low & 0xff}`;
}

export function normalizeTrustedProxyIps(values: readonly string[] = []): ReadonlySet<string> {
  const result = new Set<string>();
  for (const raw of values) {
    const value = raw.trim();
    if (!value) continue;
    const normalized = normalizeIp(value);
    if (normalized === null) {
      throw new Error(`Invalid trusted proxy IP "${raw}": expected a bare IPv4/IPv6 address.`);
    }
    result.add(normalized);
  }
  return result;
}

function readForwardedIp(request: IncomingMessage): string | null {
  const cfIp = request.headers['cf-connecting-ip'];
  if (typeof cfIp === 'string') {
    const normalizedCf = normalizeIp(cfIp.trim());
    if (normalizedCf !== null) return normalizedCf;
  }
  let value: string | undefined;
  let count = 0;
  const raw = request.rawHeaders;
  for (let i = 0; i + 1 < raw.length; i += 2) {
    if (raw[i].toLowerCase() !== 'x-forwarded-for') continue;
    count += 1;
    value = raw[i + 1];
  }
  if (count !== 1 || !value) return null;
  const firstHop = value.split(',')[0]?.trim() ?? '';
  return normalizeIp(firstHop);
}

function resolveClientIp(request: IncomingMessage, trustedProxyIps: ReadonlySet<string>): string | null {
  const peer = normalizeIp(request.socket.remoteAddress ?? '');
  if (peer === null) return null;
  if (!trustedProxyIps.has(peer)) return peer;
  return readForwardedIp(request) ?? peer;
}

function json(response: ServerResponse, status: number, body: unknown): void {
  const data = JSON.stringify(body);
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(data), 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  response.end(data);
}

function textAsset(response: ServerResponse, contentType: string, content: string): void {
  const data = Buffer.from(content, 'utf8');
  response.writeHead(200, {
    'content-type': contentType,
    'content-length': data.byteLength,
    'cache-control': 'no-cache',
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  });
  response.end(data);
}

function bearerOrCookieToken(request: IncomingMessage): string {
  const auth = request.headers.authorization ?? '';
  if (auth.startsWith('Bearer ')) return auth.slice(7).trim();
  const cookieHeader = request.headers.cookie ?? '';
  return /(?:^|;\s*)tokenfly_session=([0-9a-f]{64})/.exec(cookieHeader)?.[1] ?? '';
}

function sessionCookieHeader(token: string, maxAgeSec: number, secure: boolean): string {
  return `tokenfly_session=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSec}${secure ? '; Secure' : ''}`;
}

async function bodyObject(request: IncomingMessage): Promise<Record<string, unknown>> {
  if (!(request.headers['content-type'] ?? '').toLowerCase().startsWith('application/json')) throw new Error('Invalid body');
  if (Number(request.headers['content-length'] ?? 0) > MAX_BODY) throw new Error('Invalid body');
  const parts: Buffer[] = [];
  let size = 0;
  for await (const value of request) {
    const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
    size += chunk.length;
    if (size > MAX_BODY) throw new Error('Invalid body');
    parts.push(chunk);
  }
  const value: unknown = JSON.parse(Buffer.concat(parts).toString('utf8'));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid body');
  return value as Record<string, unknown>;
}

function frameSize(data: RawData): number {
  return Array.isArray(data) ? data.reduce((sum, item) => sum + item.byteLength, 0) : data.byteLength;
}

function notifyPeer(socket: WebSocket, type: 'peer-online' | 'peer-offline' | 'peer-unavailable'): void {
  if (socket.readyState !== WebSocket.OPEN) return;
  const message = JSON.stringify({ type });
  if (socket.bufferedAmount + Buffer.byteLength(message) > 1024 * 1024) {
    try { socket.close(SLOW_CONSUMER_CLOSE_CODE, SLOW_CONSUMER_CLOSE_REASON); } catch { /* ignore */ }
    socket.terminate();
    return;
  }
  socket.send(message, (error) => { if (error) socket.terminate(); });
}

/**
 * TokenFly authenticated E2EE relay server. Supports loopback development mode
 * by default, or reverse-proxied public HTTPS/WSS deployment via `publicUrl`
 * / `allowedHosts` + `trustedProxyIps`.
 */
export function createAuthenticatedDevelopmentRelay(options: AuthenticatedRelayOptions): { server: Server; relayId: string; close: () => Promise<void> } {
  if (!HEX_32.test(options.adminToken)) throw new Error('Development registration token must be 32 random bytes in hex');
  const ttl = options.challengeTtlMs ?? 30_000;
  const heartbeat = options.heartbeatMs ?? 30_000;
  const maxChallenges = options.maxChallenges ?? 1_000;
  const maxClients = options.maxClients ?? 100;
  const apiRateLimitPerMin = options.apiRateLimitPerMin ?? 240;
  const upgradeRateLimitPerMin = options.upgradeRateLimitPerMin ?? 60;
  const maxFramesPer10s = options.maxFramesPer10s ?? 240;
  if (![ttl, heartbeat, maxChallenges, maxClients, apiRateLimitPerMin, upgradeRateLimitPerMin, maxFramesPer10s].every((value) => Number.isSafeInteger(value) && value > 0)) {
    throw new Error('Invalid relay limits');
  }
  const publicOriginUrl = options.publicUrl ? new URL(options.publicUrl) : undefined;
  if (publicOriginUrl && (!['http:', 'https:'].includes(publicOriginUrl.protocol) || publicOriginUrl.username || publicOriginUrl.password || publicOriginUrl.pathname !== '/' || publicOriginUrl.search || publicOriginUrl.hash)) {
    throw new Error('publicUrl must be an HTTP(S) origin');
  }
  const allowedOrigin = publicOriginUrl?.origin;
  const explicitHosts = [
    ...(publicOriginUrl ? [publicOriginUrl.hostname.toLowerCase()] : []),
    ...(options.allowedHosts ?? []).map((h) => h.trim().toLowerCase()).filter(Boolean),
  ];
  const allowedHosts = explicitHosts.length > 0 ? new Set(explicitHosts) : undefined;
  const trustedProxyIps = normalizeTrustedProxyIps(options.trustedProxyIps);
  const clock = options.clock ?? { wall: () => Date.now(), monotonic: () => performance.now() };
  const identities = new RelayIdentityStore(options.dataDir);
  if (options.adminAccount) {
    identities.ensureAdminAccount(
      options.adminAccount.username,
      options.adminAccount.password,
      options.adminAccount.displayName,
    );
  }
  const challenges = new Map<string, Challenge>();
  const pairingGrants = new Map<string, { start: number; wallStart: number; deadline: number; wallDeadline: number; accountId?: string }>();
  const rooms = new Map<string, Room>();
  const droppedRooms = new Map<string, number>();
  const clients = new Map<WebSocket, string>();
  const rateBuckets = new Map<string, { count: number; until: number }>();
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 60 * 1024, perMessageDeflate: false });
  let closed = false;

  function pairingGrantIsValid(grant: { start: number; wallStart: number; deadline: number; wallDeadline: number }): boolean {
    const now = clock.monotonic();
    const wall = clock.wall();
    return now >= grant.start && now < grant.deadline && wall >= grant.wallStart && wall < grant.wallDeadline;
  }

  function allowRate(bucketKey: string, limitPerMin: number): boolean {
    const now = clock.monotonic();
    for (const [k, v] of rateBuckets) {
      if (now < v.until - 60_000 || now >= v.until) rateBuckets.delete(k);
    }
    let entry = rateBuckets.get(bucketKey);
    if (!entry) {
      if (rateBuckets.size >= MAX_RATE_BUCKETS) return false;
      entry = { count: 0, until: now + 60_000 };
      rateBuckets.set(bucketKey, entry);
    }
    return ++entry.count <= limitPerMin;
  }

  function recordDroppedRoom(roomId: string): void {
    const now = clock.monotonic();
    for (const [id, until] of droppedRooms) {
      if (now < until - DROPPED_ROOM_TTL_MS || now >= until) droppedRooms.delete(id);
    }
    while (droppedRooms.size >= MAX_DROPPED_ROOMS) {
      const oldest = droppedRooms.keys().next().value;
      if (!oldest) break;
      droppedRooms.delete(oldest);
    }
    droppedRooms.set(roomId, now + DROPPED_ROOM_TTL_MS);
  }

  function isDroppedRoom(roomId: string): boolean {
    const until = droppedRooms.get(roomId);
    if (until === undefined) return false;
    const now = clock.monotonic();
    if (now < until - DROPPED_ROOM_TTL_MS || now >= until) {
      droppedRooms.delete(roomId);
      return false;
    }
    return true;
  }

  function issue(
    input:
      | { purpose: 'register'; endpointId: string; publicKey: string; accountId?: string; deviceId?: string; deviceRole?: 'host' | 'client'; label?: string; enrollmentToken?: string; pairingGrantHash?: string }
      | { purpose: 'connect'; endpointId: string; roomId: string; role: Role },
  ): Challenge {
    const now = clock.monotonic();
    const wall = clock.wall();
    for (const [id, entry] of challenges) if (now >= entry.deadline || wall >= entry.wallDeadline) challenges.delete(id);
    if (challenges.size >= maxChallenges) throw new ChallengeCapacityError('Challenge limit reached');
    const challenge = { ...input, id: randomBytes(16).toString('hex'), nonce: randomBytes(32).toString('hex'), deadline: now + ttl, wallDeadline: wall + ttl } as Challenge;
    challenges.set(challenge.id, challenge);
    return challenge;
  }

  function take(id: string): Challenge | undefined {
    const challenge = challenges.get(id);
    challenges.delete(id); // Every attempted use consumes the challenge, including invalid proofs.
    if (!challenge || clock.monotonic() >= challenge.deadline || clock.wall() >= challenge.wallDeadline) return undefined;
    return challenge;
  }

  function isAdmin(request: IncomingMessage): boolean {
    const auth = request.headers.authorization ?? '';
    return auth.startsWith('Bearer ') && equalSecret(auth.slice(7), options.adminToken);
  }

  function requireAccount(request: IncomingMessage, requiredRole?: AccountRole): RelayAccount {
    const session = identities.authenticateSession(bearerOrCookieToken(request));
    if (!session) throw new HttpStatusError(401, 'Authentication required');
    if (requiredRole && session.account.role !== requiredRole) {
      throw new HttpStatusError(403, 'Admin role required');
    }
    return session.account;
  }

  function resolveRegistrationAuth(request: IncomingMessage):
    | { kind: 'server_admin' }
    | { kind: 'session'; accountId: string }
    | { kind: 'enrollment'; accountId: string; rawToken: string }
    | { kind: 'pairing'; grantHash: string; accountId?: string }
    | undefined {
    const token = bearerOrCookieToken(request);
    if (!token) return undefined;
    if (equalSecret(token, options.adminToken)) return { kind: 'server_admin' };
    if (HEX_16.test(token)) {
      const grantHash = createHash('sha256').update(token, 'utf8').digest('hex');
      const grant = pairingGrants.get(grantHash);
      if (grant && pairingGrantIsValid(grant)) {
        return { kind: 'pairing', grantHash, ...(grant.accountId ? { accountId: grant.accountId } : {}) };
      }
      pairingGrants.delete(grantHash);
    }
    const session = identities.authenticateSession(token);
    if (session) return { kind: 'session', accountId: session.account.id };
    const enrollment = identities.validateEnrollmentToken(token);
    if (enrollment) return { kind: 'enrollment', accountId: enrollment.accountId, rawToken: token };
    return undefined;
  }

  function terminateEndpoint(endpointId: string): void {
    for (const [id, challenge] of challenges) if (challenge.endpointId === endpointId) challenges.delete(id);
    for (const [socket, id] of clients) if (id === endpointId) socket.terminate();
  }

  function isEndpointDisabled(endpointId: string, accountId?: string): boolean {
    if (!accountId) return false;
    const owner = identities.getAccountById(accountId);
    return !owner || owner.disabled;
  }

  function onlineEndpointSet(): Set<string> {
    return new Set(clients.values());
  }

  const secureCookies = publicOriginUrl?.protocol === 'https:';

  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    if (request.method === 'GET' && (url.pathname === '/health' || url.pathname === '/healthz' || url.pathname === '/ready')) {
      json(response, 200, { status: 'ok' });
      return;
    }
    const validation = validRequest(request, allowedOrigin, allowedHosts, trustedProxyIps);
    if (!validation.ok) { json(response, 403, { error: 'Forbidden' }); return; }
    if (!allowRate(`api:${validation.clientIp}`, apiRateLimitPerMin)) {
      response.setHeader('retry-after', '60');
      json(response, 429, { error: 'Rate limit exceeded' });
      return;
    }
    if (request.method === 'GET') {
      if (url.pathname === '/' || url.pathname === '/index.html') {
        textAsset(response, 'text/html; charset=utf-8', CONSOLE_HTML);
        return;
      }
      if (url.pathname === '/app.css') {
        textAsset(response, 'text/css; charset=utf-8', CONSOLE_CSS);
        return;
      }
      if (url.pathname === '/app.js') {
        textAsset(response, 'text/javascript; charset=utf-8', CONSOLE_JS);
        return;
      }
    }
    try {
      if (request.method === 'GET' && url.pathname === '/api/v1/auth/me') {
        const account = requireAccount(request);
        json(response, 200, { account, relayId: identities.relayId });
        return;
      }
      if (request.method === 'POST' && url.pathname === '/api/v1/auth/login') {
        if (!allowRate(`login:${validation.clientIp}`, 20)) {
          response.setHeader('retry-after', '60');
          json(response, 429, { error: 'Too many login attempts' });
          return;
        }
        const body = await bodyObject(request);
        if (typeof body.username !== 'string' || typeof body.password !== 'string') throw new HttpStatusError(400, 'Username and password required');
        const account = identities.authenticateAccount(body.username, body.password);
        if (!account) { json(response, 401, { error: 'Invalid credentials or disabled account' }); return; }
        const session = identities.createSession(account.id);
        response.setHeader('set-cookie', sessionCookieHeader(session.token, 8 * 3600, secureCookies));
        json(response, 200, { account, token: session.token, expiresAt: session.expiresAt, relayId: identities.relayId });
        return;
      }
      if (request.method === 'POST' && url.pathname === '/api/v1/auth/logout') {
        identities.deleteSession(bearerOrCookieToken(request));
        response.setHeader('set-cookie', sessionCookieHeader('', 0, secureCookies));
        json(response, 200, { ok: true });
        return;
      }
      if (request.method === 'POST' && url.pathname === '/api/v1/auth/password') {
        const account = requireAccount(request);
        const body = await bodyObject(request);
        if (typeof body.currentPassword !== 'string' || typeof body.newPassword !== 'string') throw new HttpStatusError(400, 'Invalid password change payload');
        identities.changePassword(account.id, body.currentPassword, body.newPassword);
        response.setHeader('set-cookie', sessionCookieHeader('', 0, secureCookies));
        json(response, 200, { ok: true });
        return;
      }
      if (request.method === 'GET' && url.pathname === '/api/v1/account/endpoints') {
        const account = requireAccount(request);
        const online = onlineEndpointSet();
        const items = identities.listEndpoints(account.id).map((e) => ({
          id: e.id, deviceId: e.deviceId || undefined, deviceRole: e.deviceRole || undefined, label: e.label, revoked: e.revoked, online: !e.revoked && online.has(e.id), createdAt: e.createdAt, lastSeenAt: e.lastSeenAt,
        }));
        json(response, 200, { items, relayId: identities.relayId });
        return;
      }
      if (request.method === 'POST' && url.pathname === '/api/v1/account/enrollment-tokens') {
        const account = requireAccount(request);
        const body = await bodyObject(request);
        const maxUses = typeof body.maxUses === 'number' ? body.maxUses : undefined;
        const ttlMs = typeof body.ttlMs === 'number' ? body.ttlMs : undefined;
        const issued = identities.createEnrollmentToken(account.id, { maxUses, ttlMs });
        json(response, 201, issued);
        return;
      }
      const accountRevokeMatch = /^\/api\/v1\/account\/endpoints\/([0-9a-f]{32})\/revoke$/.exec(url.pathname);
      if (request.method === 'POST' && accountRevokeMatch) {
        const account = requireAccount(request);
        const endpointId = accountRevokeMatch[1];
        try {
          if (!identities.revoke(endpointId, account.id)) throw new HttpStatusError(404, 'Endpoint not found');
        } catch (err) {
          if (err instanceof HttpStatusError) throw err;
          throw new HttpStatusError(403, 'Forbidden endpoint revocation');
        }
        terminateEndpoint(endpointId);
        json(response, 200, { revoked: true });
        return;
      }
      if (url.pathname.startsWith('/api/v1/admin/')) {
        const admin = requireAccount(request, 'admin');
        if (request.method === 'GET' && url.pathname === '/api/v1/admin/accounts') {
          json(response, 200, { items: identities.listAccounts() });
          return;
        }
        if (request.method === 'POST' && url.pathname === '/api/v1/admin/accounts') {
          const body = await bodyObject(request);
          if (typeof body.username !== 'string' || typeof body.password !== 'string') {
            throw new HttpStatusError(400, 'Username and password required');
          }
          const role: AccountRole = body.role === 'admin' ? 'admin' : 'user';
          const displayName = typeof body.displayName === 'string' ? body.displayName : undefined;
          const created = identities.createAccount({ username: body.username, password: body.password, displayName, role });
          json(response, 201, { account: created });
          return;
        }
        const adminAccountMatch = /^\/api\/v1\/admin\/accounts\/([0-9a-f]{32})$/.exec(url.pathname);
        if (adminAccountMatch) {
          const targetId = adminAccountMatch[1];
          if (request.method === 'PATCH') {
            const body = await bodyObject(request);
            const patch: { displayName?: string; role?: AccountRole; disabled?: boolean; password?: string } = {};
            if (typeof body.displayName === 'string') patch.displayName = body.displayName;
            if (body.role === 'admin' || body.role === 'user') patch.role = body.role;
            if (typeof body.disabled === 'boolean') patch.disabled = body.disabled;
            if (typeof body.password === 'string') patch.password = body.password;
            const { account: updated, revokedEndpointIds } = identities.updateAccount(targetId, patch);
            for (const eid of revokedEndpointIds) terminateEndpoint(eid);
            json(response, 200, { account: updated, revokedEndpoints: revokedEndpointIds.length });
            return;
          }
          if (request.method === 'DELETE') {
            const revokedIds = identities.deleteAccount(targetId, admin.id);
            for (const eid of revokedIds) terminateEndpoint(eid);
            json(response, 200, { deleted: true, revokedEndpoints: revokedIds.length });
            return;
          }
        }
        if (request.method === 'GET' && url.pathname === '/api/v1/admin/endpoints') {
          const online = onlineEndpointSet();
          const items = identities.listEndpoints().map((e) => ({
            id: e.id, accountId: e.accountId, ownerUsername: e.ownerUsername, deviceId: e.deviceId || undefined, deviceRole: e.deviceRole || undefined, label: e.label,
            revoked: e.revoked, online: !e.revoked && online.has(e.id), createdAt: e.createdAt, lastSeenAt: e.lastSeenAt,
          }));
          json(response, 200, { items, activeRooms: rooms.size });
          return;
        }
        const adminRevokeMatch = /^\/api\/v1\/admin\/endpoints\/([0-9a-f]{32})\/revoke$/.exec(url.pathname);
        if (request.method === 'POST' && adminRevokeMatch) {
          const endpointId = adminRevokeMatch[1];
          if (!identities.revoke(endpointId)) throw new HttpStatusError(404, 'Endpoint not found');
          terminateEndpoint(endpointId);
          json(response, 200, { revoked: true });
          return;
        }
        json(response, 404, { error: 'Not found' });
        return;
      }

      if (request.method !== 'POST') { json(response, 404, { error: 'Not found' }); return; }
      if (url.pathname === '/v1/pairing-enrollments') {
        const session = identities.authenticateSession(bearerOrCookieToken(request));
        if (!session && !isAdmin(request)) { json(response, 401, { error: 'Unauthorized' }); return; }
        const body = await bodyObject(request);
        const grantTtl = body.ttlMs;
        if (typeof grantTtl !== 'number' || !Number.isSafeInteger(grantTtl) || grantTtl < 1_000 || grantTtl > MAX_PAIRING_GRANT_TTL_MS) {
          throw new Error('Invalid pairing enrollment lifetime');
        }
        const now = clock.monotonic();
        const wall = clock.wall();
        for (const [key, grant] of pairingGrants) {
          if (!pairingGrantIsValid(grant)) pairingGrants.delete(key);
        }
        if (pairingGrants.size >= MAX_PAIRING_GRANTS) { json(response, 503, { error: 'Pairing enrollment capacity reached' }); return; }
        const pairingToken = randomBytes(16).toString('hex');
        const grantHash = createHash('sha256').update(pairingToken, 'utf8').digest('hex');
        pairingGrants.set(grantHash, {
          start: now,
          wallStart: wall,
          deadline: now + grantTtl,
          wallDeadline: wall + grantTtl,
          ...(session ? { accountId: session.account.id } : {}),
        });
        json(response, 201, { relayId: identities.relayId, pairingToken, expiresInMs: grantTtl });
      } else if (url.pathname === '/v1/registrations/challenge') {
        const regAuth = resolveRegistrationAuth(request);
        if (!regAuth) { json(response, 401, { error: 'Unauthorized' }); return; }
        const body = await bodyObject(request);
        if (typeof body.endpointId !== 'string' || !HEX_16.test(body.endpointId) || typeof body.publicKey !== 'string' || !P256_PUBLIC.test(body.publicKey)) throw new Error('Invalid request');
        const deviceId = typeof body.deviceId === 'string' && HEX_16.test(body.deviceId) ? body.deviceId : undefined;
        const deviceRole = body.deviceRole === 'host' || body.deviceRole === 'client' ? body.deviceRole : undefined;
        const challenge = issue({
          purpose: 'register',
          endpointId: body.endpointId,
          publicKey: body.publicKey,
          ...((regAuth.kind === 'session' || regAuth.kind === 'enrollment' || (regAuth.kind === 'pairing' && regAuth.accountId)) ? { accountId: regAuth.accountId } : {}),
          ...(regAuth.kind === 'enrollment' ? { enrollmentToken: regAuth.rawToken } : {}),
          ...(regAuth.kind === 'pairing' ? { pairingGrantHash: regAuth.grantHash } : {}),
          ...(deviceId ? { deviceId } : {}),
          ...(deviceRole ? { deviceRole } : {}),
          ...(typeof body.label === 'string' ? { label: body.label } : {}),
        });
        json(response, 200, { relayId: identities.relayId, challengeId: challenge.id, nonce: challenge.nonce, expiresInMs: ttl });
      } else if (url.pathname === '/v1/registrations/complete') {
        const regAuth = resolveRegistrationAuth(request);
        if (!regAuth) { json(response, 401, { error: 'Unauthorized' }); return; }
        const body = await bodyObject(request);
        if (typeof body.challengeId !== 'string' || !HEX_16.test(body.challengeId)) throw new Error('Invalid request');
        const challenge = take(body.challengeId);
        if (!challenge || challenge.purpose !== 'register' || typeof body.signature !== 'string' ||
            !verifyProof(Buffer.from(challenge.publicKey, 'hex'), body.signature, registrationProof(identities.relayId, challenge.endpointId, challenge.publicKey, challenge.id, challenge.nonce))) {
          json(response, 401, { error: 'Invalid or expired proof' }); return;
        }
        if (challenge.pairingGrantHash) {
          const grant = pairingGrants.get(challenge.pairingGrantHash);
          if (!grant || !pairingGrantIsValid(grant)) {
            pairingGrants.delete(challenge.pairingGrantHash);
            json(response, 401, { error: 'Pairing enrollment expired or already used' }); return;
          }
          if (regAuth.kind !== 'pairing' || regAuth.grantHash !== challenge.pairingGrantHash) {
            json(response, 401, { error: 'Invalid pairing enrollment' }); return;
          }
        } else if (regAuth.kind === 'pairing') {
          json(response, 401, { error: 'Invalid pairing enrollment' }); return;
        }
        if (challenge.enrollmentToken) {
          const consumed = identities.consumeEnrollmentToken(challenge.enrollmentToken);
          if (!consumed || consumed.accountId !== challenge.accountId) {
            json(response, 401, { error: 'Enrollment token expired or exhausted' });
            return;
          }
        }
        const result = identities.register(challenge.endpointId, Buffer.from(challenge.publicKey, 'hex'), {
          accountId: challenge.accountId,
          deviceId: challenge.deviceId,
          deviceRole: challenge.deviceRole,
          label: challenge.label,
        });
        if (challenge.pairingGrantHash) {
          pairingGrants.delete(challenge.pairingGrantHash);
        }
        json(response, result === 'created' ? 201 : 200, { registered: true });
      } else if (url.pathname === '/v1/connections/challenge') {
        const body = await bodyObject(request);
        if (typeof body.endpointId !== 'string' || !HEX_16.test(body.endpointId) || typeof body.roomId !== 'string' || !HEX_16.test(body.roomId) ||
            (body.role !== 'a' && body.role !== 'b')) throw new Error('Invalid request');
        const endpoint = identities.get(body.endpointId);
        if (!endpoint || endpoint.revoked || isEndpointDisabled(endpoint.id, endpoint.accountId)) { json(response, 401, { error: 'Endpoint unavailable' }); return; }
        const challenge = issue({ purpose: 'connect', endpointId: body.endpointId, roomId: body.roomId, role: body.role });
        json(response, 200, { relayId: identities.relayId, challengeId: challenge.id, nonce: challenge.nonce, expiresInMs: ttl });
      } else {
        const revoke = /^\/v1\/endpoints\/([0-9a-f]{32})\/revoke$/.exec(url.pathname);
        if (!revoke) { json(response, 404, { error: 'Not found' }); return; }
        const endpointId = revoke[1];
        if (isAdmin(request)) {
          if (!identities.revoke(endpointId)) { json(response, 404, { error: 'Not found' }); return; }
        } else {
          const session = identities.authenticateSession(bearerOrCookieToken(request));
          if (!session) { json(response, 401, { error: 'Unauthorized' }); return; }
          try {
            if (!identities.revoke(endpointId, session.account.id)) { json(response, 404, { error: 'Not found' }); return; }
          } catch {
            json(response, 403, { error: 'Forbidden endpoint revocation' });
            return;
          }
        }
        terminateEndpoint(endpointId);
        json(response, 200, { revoked: true });
      }
    } catch (error) {
      // No request bodies, signatures, or application payloads are logged or reflected.
      if (error instanceof HttpStatusError) json(response, error.status, { error: error.message });
      else if (error instanceof ChallengeCapacityError) json(response, 503, { error: 'Challenge capacity reached' });
      else json(response, 400, { error: error instanceof Error && error.message.length <= 120 ? error.message : 'Invalid request or unavailable endpoint' });
    }
  });
  server.headersTimeout = 10_000;
  server.requestTimeout = 15_000;
  server.keepAliveTimeout = 5_000;
  server.maxHeadersCount = 64;

  server.on('upgrade', (request, socket, head) => {
    socket.on('error', () => socket.destroy());
    const deny = (status: number, label: string) => socket.end(`HTTP/1.1 ${status} ${label}\r\nConnection: close\r\n\r\n`);
    const validation = validRequest(request, allowedOrigin, allowedHosts, trustedProxyIps);
    if (!validation.ok) { deny(403, 'Forbidden'); return; }
    if (!allowRate(`ws:${validation.clientIp}`, upgradeRateLimitPerMin)) { deny(429, 'Too Many Requests'); return; }
    const match = /^\/v1\/rooms\/([0-9a-f]{32})\/(a|b)$/.exec(request.url ?? '');
    const endpointId = request.headers['x-tokenfly-endpoint'];
    const challengeId = request.headers['x-tokenfly-challenge'];
    const signature = request.headers['x-tokenfly-signature'];
    if (!match || typeof endpointId !== 'string' || !HEX_16.test(endpointId) || typeof challengeId !== 'string' || !HEX_16.test(challengeId) || typeof signature !== 'string') {
      deny(401, 'Unauthorized'); return;
    }
    const challenge = take(challengeId);
    const endpoint = identities.get(endpointId);
    const roomId = match[1];
    const role = match[2] as Role;
    if (!challenge || challenge.purpose !== 'connect' || challenge.endpointId !== endpointId || challenge.roomId !== roomId || challenge.role !== role ||
        !endpoint || endpoint.revoked || isEndpointDisabled(endpoint.id, endpoint.accountId) || !verifyProof(endpoint.publicKey, signature, connectionProof(identities.relayId, endpointId, roomId, role, challenge.id, challenge.nonce))) {
      deny(401, 'Unauthorized'); return;
    }
    if (clients.size >= maxClients) { deny(503, 'Service Unavailable'); return; }
    const room = rooms.get(roomId) ?? {};
    const otherRole: Role = role === 'a' ? 'b' : 'a';
    if (room[role] || room[otherRole]?.endpointId === endpointId) { deny(409, 'Conflict'); return; }
    sockets.handleUpgrade(request, socket, head, (client) => {
      clients.set(client, endpointId);
      identities.touchEndpoint(endpointId);
      droppedRooms.delete(roomId);
      room[role] = { socket: client, endpointId };
      rooms.set(roomId, room);
      const peer = room[otherRole]?.socket;
      if (peer?.readyState === WebSocket.OPEN) {
        notifyPeer(client, 'peer-online');
        notifyPeer(peer, 'peer-online');
      }
      let alive = true;
      let frameCount = 0;
      let frameWindow = clock.monotonic();
      const timer = setInterval(() => {
        if (!alive) { client.terminate(); return; }
        alive = false;
        if (client.readyState === WebSocket.OPEN) client.ping();
      }, heartbeat);
      timer.unref();
      client.on('pong', () => { alive = true; });
      client.on('message', (data, binary) => {
        if (!binary || frameSize(data) === 0) { client.close(1003, 'Binary payload required'); return; }
        const now = clock.monotonic();
        if (now < frameWindow || now - frameWindow >= 10_000) { frameWindow = now; frameCount = 0; }
        if (++frameCount > maxFramesPer10s) { client.close(1008, 'Frame rate limit'); return; }
        const destination = room[otherRole]?.socket;
        if (!destination || destination.readyState !== WebSocket.OPEN) {
          if (!isDroppedRoom(roomId)) {
            notifyPeer(client, 'peer-unavailable');
          }
          return;
        }
        if (destination.bufferedAmount + frameSize(data) > 1024 * 1024) {
          try { destination.close(SLOW_CONSUMER_CLOSE_CODE, SLOW_CONSUMER_CLOSE_REASON); } catch { /* ignore */ }
          destination.terminate();
          client.close(1013, 'Peer is too slow');
          return;
        }
        destination.send(data, { binary: true }, (error) => { if (error) destination.terminate(); });
      });
      client.on('error', () => client.terminate());
      client.on('close', () => {
        clearInterval(timer);
        clients.delete(client);
        if (room[role]?.socket === client) delete room[role];
        const destination = room[otherRole]?.socket;
        if (destination) notifyPeer(destination, 'peer-offline');
        if (!room.a && !room.b) {
          rooms.delete(roomId);
          recordDroppedRoom(roomId);
        }
      });
    });
  });

  return {
    server,
    relayId: identities.relayId,
    close: async () => {
      if (closed) return;
      closed = true;
      challenges.clear();
      for (const client of clients.keys()) {
        try {
          if (client.readyState === WebSocket.OPEN) {
            client.close(SERVER_SHUTDOWN_CLOSE_CODE, SERVER_SHUTDOWN_CLOSE_REASON);
          } else {
            client.terminate();
          }
        } catch {
          client.terminate();
        }
        const timer = setTimeout(() => {
          if (client.readyState !== WebSocket.CLOSED) client.terminate();
        }, 500);
        timer.unref();
      }
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      sockets.close();
      identities.close();
    },
  };
}
