import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createHash, createHmac, createPublicKey, randomBytes, timingSafeEqual, verify } from 'node:crypto';
import { isIP } from 'node:net';
import { performance } from 'node:perf_hooks';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import { countryAllowed, parseAllowedCountries } from './core/country-policy.ts';
import { isCloudflareEdge } from './cloudflare/edge-ips.ts';
import { RelayIdentityStore, type AccountRole, type RelayAccount, type RelayIceConfig } from './identity-store.ts';
import { CONSOLE_CSS, CONSOLE_HTML, CONSOLE_ICON_SVG, CONSOLE_DARK_ICON_SVG, CONSOLE_JS } from './console-ui.ts';
import {
  ChallengeCapacityError,
  DEFAULT_ICE_CONFIG,
  DEFAULT_STUN_URLS,
  HttpStatusError,
  parseIceConfigUpdate,
  redactIceConfig,
} from './core/ice.ts';
import {
  connectionProof,
  directConnectionProof,
  iceConfigProof,
  multiplexConnectionProof,
  registrationProof,
  type RelayRole,
} from '../../../packages/protocol/src/relay-auth.ts';

export { connectionProof, directConnectionProof, iceConfigProof, multiplexConnectionProof, registrationProof } from '../../../packages/protocol/src/relay-auth.ts';

type Role = RelayRole;
type RoomParticipant = { socket: WebSocket; endpointId: string; accountId?: string; multiplexed: boolean; joinedRooms?: Set<string>; supportsReconnected?: boolean };
type Room = Partial<Record<Role, RoomParticipant>>;
type BaseChallenge = { id: string; nonce: string; endpointId: string; deadline: number; wallDeadline: number };
type Challenge = (BaseChallenge & { purpose: 'register'; publicKey: string; accountId?: string; deviceId?: string; deviceRole?: 'host' | 'client'; label?: string; enrollmentToken?: string; pairingGrantHash?: string }) |
  (BaseChallenge & { purpose: 'connect'; roomId: string; role: Role });

export const SERVER_SHUTDOWN_CLOSE_CODE = 4012;
export const SERVER_SHUTDOWN_CLOSE_REASON = 'SERVER_SHUTDOWN';
export const SLOW_CONSUMER_CLOSE_CODE = 4008;
export const SLOW_CONSUMER_CLOSE_REASON = 'SLOW_CONSUMER';
const DROPPED_ROOM_TTL_MS = 60_000;
const MAX_DROPPED_ROOMS = 4_096;
const MAX_RATE_BUCKETS = 4_096;
const MAX_PAIRING_GRANTS = 1_000;
const MAX_PAIRING_GRANT_TTL_MS = 300_000;
const DIRECT_AUTH_WINDOW_MS = 30_000;
const USED_NONCE_TTL_MS = 65_000;
const MAX_USED_NONCES = 8_192;
const MAX_RELAY_FRAME_BYTES = 60 * 1024;
const MULTIPLEX_ROOM_ID_BYTES = 16;
const MAX_MULTIPLEX_ROOMS = 1_024;
const MAX_MULTIPLEX_CONTROL_BYTES = 16_384;
const RATE_LIMIT_NOTICE_INTERVAL_MS = 2_000;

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
  allowedCountries?: string;
  /** Exact TCP peers running cloudflared, never a shared NAT gateway. */
  cloudflaredIps?: readonly string[];
  apiRateLimitPerMin?: number;
  upgradeRateLimitPerMin?: number;
  maxFramesPer10s?: number;
  challengeTtlMs?: number;
  heartbeatMs?: number;
  maxChallenges?: number;
  maxClients?: number;
  maxReplayNonces?: number;
  configKey?: string;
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
  resolvedIp: string | null,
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

function resolveClientIp(
  request: IncomingMessage,
  trustedProxyIps: ReadonlySet<string>,
  cloudflaredIps: ReadonlySet<string>,
  allowedCountries?: ReadonlySet<string>,
): string | null {
  const peer = normalizeIp(request.socket.remoteAddress ?? '');
  if (peer === null) return null;
  const proxied = trustedProxyIps.has(peer);
  if (!allowedCountries) return proxied ? readForwardedIp(request) ?? peer : peer;

  // The trusted reverse proxy must replace X-Forwarded-For with its TCP peer.
  // A forwarded chain, a missing address or a direct origin request is not a CDN hop.
  const forwarded = request.headers['x-forwarded-for'];
  const edge = proxied ? normalizeIp(typeof forwarded === 'string' ? forwarded.trim() : '') : peer;
  // A Tunnel connector is itself the trusted peer. Its forwarded address is the visitor.
  if (!cloudflaredIps.has(peer) && (!edge || !isCloudflareEdge(edge))) return null;
  const country = request.headers['cf-ipcountry'];
  if (typeof country !== 'string' || !countryAllowed(allowedCountries, country)) return null;
  const visitor = request.headers['cf-connecting-ip'];
  return typeof visitor === 'string' ? normalizeIp(visitor.trim()) : null;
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
    'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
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

function toBuffer(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
}

function notifyParticipant(participant: RoomParticipant, roomId: string, type: 'peer-online' | 'peer-offline' | 'peer-unavailable' | 'peer-reconnected' | 'rate-limited'): void {
  const { socket } = participant;
  if (socket.readyState !== WebSocket.OPEN) return;
  const message = participant.multiplexed ? JSON.stringify({ type, roomId }) : JSON.stringify({ type });
  if (socket.bufferedAmount + Buffer.byteLength(message) > 1024 * 1024) {
    try { socket.close(SLOW_CONSUMER_CLOSE_CODE, SLOW_CONSUMER_CLOSE_REASON); } catch { /* ignore */ }
    socket.terminate();
    return;
  }
  socket.send(message, (error) => { if (error) socket.terminate(); });
}

function notifyPeerPresenceAfterTakeover(peer: RoomParticipant, roomId: string, superseded: boolean): void {
  if (superseded && peer.supportsReconnected) {
    notifyParticipant(peer, roomId, 'peer-reconnected');
    return;
  }
  if (superseded) notifyParticipant(peer, roomId, 'peer-offline');
  notifyParticipant(peer, roomId, 'peer-online');
}

function forwardBinaryToParticipant(participant: RoomParticipant, roomId: string, payload: Buffer): boolean {
  const { socket } = participant;
  const out = participant.multiplexed ? Buffer.concat([Buffer.from(roomId, 'hex'), payload]) : payload;
  if (socket.bufferedAmount + out.byteLength > 1024 * 1024) {
    try { socket.close(SLOW_CONSUMER_CLOSE_CODE, SLOW_CONSUMER_CLOSE_REASON); } catch { /* ignore */ }
    socket.terminate();
    return false;
  }
  socket.send(out, { binary: true }, (error) => { if (error) socket.terminate(); });
  return true;
}

function mintIceServers(config: RelayIceConfig = DEFAULT_ICE_CONFIG, wallMs: number): Array<{ urls: string[]; username?: string; credential?: string }> {
  const servers: Array<{ urls: string[]; username?: string; credential?: string }> = [];
  const stunUrls = config.stunUrls.length > 0
    ? config.stunUrls
    : (config.enableDefaultStun ? DEFAULT_STUN_URLS : []);
  if (stunUrls.length > 0) {
    servers.push({ urls: [...stunUrls] });
  }
  if (config.turnUrls.length > 0 && config.turnSecret) {
    const ttlSeconds = Math.max(60, Math.min(86_400, config.turnTtlSeconds || 3600));
    const expiry = Math.floor(wallMs / 1000) + ttlSeconds;
    const username = `${expiry}:tf-${randomBytes(4).toString('hex')}`;
    const credential = createHmac('sha1', config.turnSecret).update(username).digest('base64');
    servers.push({ urls: [...config.turnUrls], username, credential });
  } else if (config.turnUrls.length > 0) {
    servers.push({
      urls: [...config.turnUrls],
      ...(config.turnUsername ? { username: config.turnUsername } : {}),
      ...(config.turnPassword ? { credential: config.turnPassword } : {}),
    });
  }
  return servers;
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
  const maxReplayNonces = options.maxReplayNonces ?? MAX_USED_NONCES;
  if (![ttl, heartbeat, maxChallenges, maxClients, apiRateLimitPerMin, upgradeRateLimitPerMin, maxFramesPer10s, maxReplayNonces].every((value) => Number.isSafeInteger(value) && value > 0)) {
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
  const allowedCountries = parseAllowedCountries(options.allowedCountries);
  const cloudflaredIps = normalizeTrustedProxyIps(options.cloudflaredIps);
  function allowedClientIp(request: IncomingMessage): string | null {
    return resolveClientIp(request, trustedProxyIps, cloudflaredIps, allowedCountries);
  }

  const identities = new RelayIdentityStore(options.dataDir, {
    configKey: options.configKey,
    requireEncryptedTurnSecrets: Boolean(allowedHosts),
  });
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
  const sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_RELAY_FRAME_BYTES + MULTIPLEX_ROOM_ID_BYTES, perMessageDeflate: false });
  sockets.on('headers', (headers, req) => {
    const pathname = (req.url ?? '').split('?', 1)[0];
    if (pathname === '/v1/host/multiplex') {
      headers.push('X-TokenFly-Features: join-batch,peer-reconnected');
    }
  });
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
      while (rateBuckets.size >= MAX_RATE_BUCKETS) {
        const oldest = rateBuckets.keys().next().value;
        if (!oldest) break;
        rateBuckets.delete(oldest);
      }
      entry = { count: 0, until: now + 60_000 };
      rateBuckets.set(bucketKey, entry);
    } else {
      // Refresh insertion order for LRU eviction.
      rateBuckets.delete(bucketKey);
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

  function validateDirectTimestamp(timestampHeader: string, nonce: string): number | null {
    if (!HEX_16.test(nonce)) return null;
    if (!/^\d{9,13}$/.test(timestampHeader)) return null;
    const tsSec = Number(timestampHeader);
    if (!Number.isSafeInteger(tsSec) || tsSec <= 0) return null;
    const wallSec = Math.floor(clock.wall() / 1000);
    if (Math.abs(wallSec - tsSec) > Math.ceil(DIRECT_AUTH_WINDOW_MS / 1000)) return null;
    return tsSec;
  }

  function consumeReplayNonce(endpointId: string, nonce: string): boolean {
    return identities.consumeReplayNonce(endpointId, nonce, clock.wall(), USED_NONCE_TTL_MS, maxReplayNonces);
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
      const peer = normalizeIp(request.socket.remoteAddress ?? '');
      const localProbe = peer && LOOPBACK.has(peer) && !trustedProxyIps.has(peer) && !cloudflaredIps.has(peer);
      if (allowedCountries && !localProbe && !allowedClientIp(request)) {
        json(response, 403, { error: 'Forbidden' });
        return;
      }
      json(response, 200, { status: 'ok' });
      return;
    }
    const validation = validRequest(request, allowedOrigin, allowedHosts, allowedClientIp(request));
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
      if (url.pathname === '/favicon.svg' || url.pathname === '/favicon.ico') {
        textAsset(response, 'image/svg+xml; charset=utf-8', url.searchParams.get('theme') === 'dark' ? CONSOLE_DARK_ICON_SVG : CONSOLE_ICON_SVG);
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
        const loginUser = body.username.trim().toLowerCase();
        if (loginUser && !allowRate(`login-user:${loginUser}`, 20)) {
          response.setHeader('retry-after', '60');
          json(response, 429, { error: 'Too many login attempts' });
          return;
        }
        const account = identities.authenticateAccount(body.username, body.password);
        if (!account) { json(response, 401, { error: 'Invalid credentials or disabled account' }); return; }
        const session = identities.createSession(account.id);
        const cookieOnly = body.cookieOnly === true;
        response.setHeader('set-cookie', sessionCookieHeader(session.token, 8 * 3600, secureCookies));
        json(
          response,
          200,
          cookieOnly
            ? { account, expiresAt: session.expiresAt, relayId: identities.relayId }
            : { account, token: session.token, expiresAt: session.expiresAt, relayId: identities.relayId },
        );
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
      if (request.method === 'GET' && url.pathname === '/api/v1/account/enrollment-tokens') {
        const account = requireAccount(request);
        json(response, 200, { items: identities.listEnrollmentTokens(account.id) });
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
      const accountEnrollmentDeleteMatch = /^\/api\/v1\/account\/enrollment-tokens\/([0-9a-f]{16})$/.exec(url.pathname);
      if (request.method === 'DELETE' && accountEnrollmentDeleteMatch) {
        const account = requireAccount(request);
        const tokenId = accountEnrollmentDeleteMatch[1];
        try {
          if (!identities.deleteEnrollmentToken(tokenId, account.id)) {
            throw new HttpStatusError(404, 'Enrollment token not found');
          }
        } catch (err) {
          if (err instanceof HttpStatusError) throw err;
          throw new HttpStatusError(403, 'Forbidden enrollment token deletion');
        }
        json(response, 200, { deleted: true });
        return;
      }
      if (request.method === 'POST' && url.pathname === '/api/v1/account/endpoints/clear-revoked') {
        const account = requireAccount(request);
        const deletedCount = identities.clearRevokedEndpoints(account.id);
        json(response, 200, { deletedCount });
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
      const accountDeleteEndpointMatch = /^\/api\/v1\/account\/endpoints\/([0-9a-f]{32})$/.exec(url.pathname);
      if (request.method === 'DELETE' && accountDeleteEndpointMatch) {
        const account = requireAccount(request);
        const endpointId = accountDeleteEndpointMatch[1];
        try {
          if (!identities.deleteEndpoint(endpointId, account.id)) throw new HttpStatusError(404, 'Endpoint not found');
        } catch (err) {
          if (err instanceof HttpStatusError) throw err;
          throw new HttpStatusError(403, 'Forbidden endpoint deletion');
        }
        terminateEndpoint(endpointId);
        json(response, 200, { deleted: true });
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
        if (request.method === 'GET' && url.pathname === '/api/v1/admin/ice-config') {
          json(response, 200, { config: redactIceConfig(identities.getIceConfig()) });
          return;
        }
        if (request.method === 'PUT' && url.pathname === '/api/v1/admin/ice-config') {
          const body = await bodyObject(request);
          const next = parseIceConfigUpdate(body, identities.getIceConfig());
          identities.setIceConfig(next);
          json(response, 200, { config: redactIceConfig(next) });
          return;
        }
        if (request.method === 'DELETE' && url.pathname === '/api/v1/admin/ice-config') {
          identities.deleteIceConfig();
          json(response, 200, { deleted: true, config: redactIceConfig(undefined) });
          return;
        }
        if (request.method === 'POST' && url.pathname === '/api/v1/admin/maintenance/cleanup') {
          const cleaned = identities.cleanupExpiredData();
          json(response, 200, { cleaned });
          return;
        }
        if (request.method === 'POST' && url.pathname === '/api/v1/admin/endpoints/clear-revoked') {
          const deletedCount = identities.clearRevokedEndpoints();
          json(response, 200, { deletedCount });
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
        const adminDeleteEndpointMatch = /^\/api\/v1\/admin\/endpoints\/([0-9a-f]{32})$/.exec(url.pathname);
        if (request.method === 'DELETE' && adminDeleteEndpointMatch) {
          const endpointId = adminDeleteEndpointMatch[1];
          if (!identities.deleteEndpoint(endpointId)) throw new HttpStatusError(404, 'Endpoint not found');
          terminateEndpoint(endpointId);
          json(response, 200, { deleted: true });
          return;
        }
        json(response, 404, { error: 'Not found' });
        return;
      }

      if (request.method === 'GET' && url.pathname === '/v1/ice-servers') {
        const endpointId = request.headers['x-tokenfly-endpoint'];
        const timestamp = request.headers['x-tokenfly-timestamp'];
        const nonce = request.headers['x-tokenfly-nonce'];
        const signature = request.headers['x-tokenfly-signature'];
        if (
          typeof endpointId !== 'string' || !HEX_16.test(endpointId) ||
          typeof timestamp !== 'string' || typeof nonce !== 'string' || typeof signature !== 'string'
        ) {
          json(response, 401, { error: 'Unauthorized' });
          return;
        }
        const endpoint = identities.get(endpointId);
        const tsSec = validateDirectTimestamp(timestamp, nonce);
        if (
          !endpoint || endpoint.revoked || isEndpointDisabled(endpoint.id, endpoint.accountId) ||
          tsSec === null ||
          !verifyProof(endpoint.publicKey, signature, iceConfigProof(identities.relayId, endpointId, tsSec, nonce)) ||
          !consumeReplayNonce(endpointId, nonce)
        ) {
          json(response, 401, { error: 'Unauthorized' });
          return;
        }
        const nowWall = clock.wall();
        const iceConfig = identities.getIceConfig();
        const ttlSeconds = iceConfig && iceConfig.turnUrls.length > 0 && iceConfig.turnSecret
          ? Math.max(60, Math.min(86_400, iceConfig.turnTtlSeconds || 3600))
          : 300;
        json(response, 200, { iceServers: mintIceServers(iceConfig, nowWall), fetchedAt: nowWall, ttlSeconds });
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
          if (regAuth.kind !== 'pairing' || regAuth.grantHash !== challenge.pairingGrantHash) {
            json(response, 401, { error: 'Invalid pairing enrollment' }); return;
          }
          const grant = pairingGrants.get(challenge.pairingGrantHash);
          pairingGrants.delete(challenge.pairingGrantHash);
          if (!grant || !pairingGrantIsValid(grant)) {
            json(response, 401, { error: 'Pairing enrollment expired or already used' }); return;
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
        const { status, replacedEndpointIds } = identities.registerEndpoint(challenge.endpointId, Buffer.from(challenge.publicKey, 'hex'), {
          accountId: challenge.accountId,
          deviceId: challenge.deviceId,
          deviceRole: challenge.deviceRole,
          label: challenge.label,
          allowReactivate: Boolean(challenge.pairingGrantHash || regAuth.kind === 'server_admin'),
        });
        for (const oldId of replacedEndpointIds) {
          terminateEndpoint(oldId);
        }
        json(response, status === 'created' ? 201 : 200, { registered: true });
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
    const validation = validRequest(request, allowedOrigin, allowedHosts, allowedClientIp(request));
    if (!validation.ok) { deny(403, 'Forbidden'); return; }
    if (!allowRate(`ws:${validation.clientIp}`, upgradeRateLimitPerMin)) { deny(429, 'Too Many Requests'); return; }
    const reqUrl = request.url ?? '';
    const endpointId = request.headers['x-tokenfly-endpoint'];
    const signature = request.headers['x-tokenfly-signature'];
    if (typeof endpointId !== 'string' || !HEX_16.test(endpointId) || typeof signature !== 'string') {
      deny(401, 'Unauthorized'); return;
    }
    const endpoint = identities.get(endpointId);
    if (!endpoint || endpoint.revoked || isEndpointDisabled(endpoint.id, endpoint.accountId)) {
      deny(401, 'Unauthorized'); return;
    }

    // Phase 3: Host single-WSS multiplexing (/v1/host/multiplex).
    if (reqUrl === '/v1/host/multiplex') {
      const timestamp = request.headers['x-tokenfly-timestamp'];
      const nonce = request.headers['x-tokenfly-nonce'];
      const tsSec = typeof timestamp === 'string' && typeof nonce === 'string'
        ? validateDirectTimestamp(timestamp, nonce)
        : null;
      if (
        tsSec === null || typeof nonce !== 'string' ||
        !verifyProof(endpoint.publicKey, signature, multiplexConnectionProof(identities.relayId, endpointId, tsSec, nonce)) ||
        !consumeReplayNonce(endpointId, nonce)
      ) {
        deny(401, 'Unauthorized'); return;
      }
      if (clients.size >= maxClients) { deny(503, 'Service Unavailable'); return; }
      const featuresHeader = String(request.headers['x-tokenfly-features'] ?? '');
      const supportsReconnected = featuresHeader.split(',').map((s) => s.trim()).includes('peer-reconnected');
      sockets.handleUpgrade(request, socket, head, (client) => {
        clients.set(client, endpointId);
        identities.touchEndpoint(endpointId);
        const joinedRooms = new Set<string>();
        const selfParticipant: RoomParticipant = {
          socket: client,
          endpointId,
          ...(endpoint.accountId ? { accountId: endpoint.accountId } : {}),
          multiplexed: true,
          joinedRooms,
          ...(supportsReconnected ? { supportsReconnected: true } : {}),
        };
        let alive = true;
        let frameCount = 0;
        let frameWindow = clock.monotonic();
        const roomFrameCounters = new Map<string, { count: number; window: number; lastNoticeMs: number }>();
        let controlCount = 0;
        let controlWindow = clock.monotonic();
        const joinRoom = (roomId: string, supersededSockets?: Set<WebSocket>) => {
          const room = rooms.get(roomId) ?? {};
          if (joinedRooms.has(roomId) && room.a?.socket === client) {
            notifyParticipant(selfParticipant, roomId, room.b?.socket.readyState === WebSocket.OPEN ? 'peer-online' : 'peer-offline');
            return;
          }
          if (!joinedRooms.has(roomId) && joinedRooms.size >= MAX_MULTIPLEX_ROOMS) {
            notifyParticipant(selfParticipant, roomId, 'peer-unavailable');
            return;
          }
          const superseded = room.a && room.a.socket !== client ? room.a : undefined;
          if (
            (superseded && superseded.endpointId !== endpointId) ||
            room.b?.endpointId === endpointId ||
            (room.b && (room.b.accountId ?? '') !== (endpoint.accountId ?? ''))
          ) {
            notifyParticipant(selfParticipant, roomId, 'peer-unavailable');
            return;
          }
          droppedRooms.delete(roomId);
          room.a = selfParticipant;
          rooms.set(roomId, room);
          joinedRooms.add(roomId);
          if (superseded) {
            if (superseded.multiplexed && superseded.joinedRooms) {
              superseded.joinedRooms.delete(roomId);
              supersededSockets?.add(superseded.socket);
              if (superseded.joinedRooms.size === 0) superseded.socket.terminate();
            } else {
              superseded.socket.terminate();
            }
          }
          if (room.b?.socket.readyState === WebSocket.OPEN) {
            notifyPeerPresenceAfterTakeover(room.b, roomId, Boolean(superseded));
            notifyParticipant(selfParticipant, roomId, 'peer-online');
          }
        };
        const timer = setInterval(() => {
          if (!alive) { client.terminate(); return; }
          alive = false;
          if (client.readyState === WebSocket.OPEN) client.ping();
        }, heartbeat);
        timer.unref();
        client.on('pong', () => { alive = true; });
        client.on('message', (data, binary) => {
          alive = true;
          if (!binary) {
            if (frameSize(data) > MAX_MULTIPLEX_CONTROL_BYTES) { client.close(1009, 'Control frame too large'); return; }
            const now = clock.monotonic();
            if (now < controlWindow || now - controlWindow >= 10_000) { controlWindow = now; controlCount = 0; }
            if (++controlCount > maxFramesPer10s * 16) { client.close(1008, 'Control frame rate limit'); return; }
            let ctrl: Record<string, unknown>;
            try {
              const parsed: unknown = JSON.parse(toBuffer(data).toString('utf8'));
              if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
              ctrl = parsed as Record<string, unknown>;
            } catch {
              return;
            }
            if (ctrl.type === 'join-batch' && Array.isArray(ctrl.roomIds)) {
              const supersededSockets = new Set<WebSocket>();
              for (const raw of ctrl.roomIds.slice(0, MAX_MULTIPLEX_ROOMS)) {
                if (typeof raw === 'string' && HEX_16.test(raw)) joinRoom(raw, supersededSockets);
              }
              if (ctrl.replace === true) {
                for (const oldWs of supersededSockets) oldWs.terminate();
              }
              return;
            }
            const roomId = typeof ctrl.roomId === 'string' ? ctrl.roomId : '';
            if (!HEX_16.test(roomId)) return;
            if (ctrl.type === 'join') {
              joinRoom(roomId);
            } else if (ctrl.type === 'leave') {
              joinedRooms.delete(roomId);
              const room = rooms.get(roomId);
              if (room?.a?.socket === client) {
                delete room.a;
                if (room.b) notifyParticipant(room.b, roomId, 'peer-offline');
                if (!room.a && !room.b) {
                  rooms.delete(roomId);
                  recordDroppedRoom(roomId);
                }
              }
            }
            return;
          }
          const buf = toBuffer(data);
          if (buf.byteLength < 17) { client.close(1003, 'Multiplex frame too short'); return; }
          const now = clock.monotonic();
          if (now < frameWindow || now - frameWindow >= 10_000) { frameWindow = now; frameCount = 0; }
          const scaledLimit = maxFramesPer10s * Math.max(1, Math.min(16, joinedRooms.size));
          if (++frameCount > scaledLimit * 2) { client.close(1008, 'Frame rate limit'); return; }
          const roomId = buf.subarray(0, 16).toString('hex');
          if (!joinedRooms.has(roomId)) return;
          let rc = roomFrameCounters.get(roomId);
          if (!rc || now < rc.window || now - rc.window >= 10_000) {
            rc = { count: 0, window: now, lastNoticeMs: rc?.lastNoticeMs ?? 0 };
            roomFrameCounters.set(roomId, rc);
          }
          if (++rc.count > maxFramesPer10s) {
            if (now - rc.lastNoticeMs >= RATE_LIMIT_NOTICE_INTERVAL_MS || now < rc.lastNoticeMs) {
              rc.lastNoticeMs = now;
              notifyParticipant(selfParticipant, roomId, 'rate-limited');
            }
            return;
          }
          const room = rooms.get(roomId);
          if (room?.a?.socket !== client) return;
          const destination = room.b;
          if (!destination || destination.socket.readyState !== WebSocket.OPEN) {
            if (!isDroppedRoom(roomId)) {
              notifyParticipant(selfParticipant, roomId, 'peer-unavailable');
            }
            return;
          }
          if (!forwardBinaryToParticipant(destination, roomId, buf.subarray(16))) {
            notifyParticipant(selfParticipant, roomId, 'peer-offline');
          }
        });
        client.on('error', () => client.terminate());
        client.on('close', () => {
          clearInterval(timer);
          clients.delete(client);
          for (const roomId of joinedRooms) {
            const room = rooms.get(roomId);
            if (room?.a?.socket === client) {
              delete room.a;
              if (room.b) notifyParticipant(room.b, roomId, 'peer-offline');
              if (!room.a && !room.b) {
                rooms.delete(roomId);
                recordDroppedRoom(roomId);
              }
            }
          }
          joinedRooms.clear();
        });
      });
      return;
    }

    const match = /^\/v1\/rooms\/([0-9a-f]{32})\/(a|b)$/.exec(reqUrl);
    if (!match) { deny(401, 'Unauthorized'); return; }
    const roomId = match[1];
    const role = match[2] as Role;
    const challengeId = request.headers['x-tokenfly-challenge'];
    const timestamp = request.headers['x-tokenfly-timestamp'];
    const nonce = request.headers['x-tokenfly-nonce'];
    let authenticated = false;
    if (typeof challengeId === 'string' && HEX_16.test(challengeId)) {
      const challenge = take(challengeId);
      if (
        challenge && challenge.purpose === 'connect' && challenge.endpointId === endpointId &&
        challenge.roomId === roomId && challenge.role === role &&
        verifyProof(endpoint.publicKey, signature, connectionProof(identities.relayId, endpointId, roomId, role, challenge.id, challenge.nonce))
      ) {
        authenticated = true;
      }
    } else if (typeof timestamp === 'string' && typeof nonce === 'string') {
      const tsSec = validateDirectTimestamp(timestamp, nonce);
      if (
        tsSec !== null &&
        verifyProof(endpoint.publicKey, signature, directConnectionProof(identities.relayId, endpointId, roomId, role, tsSec, nonce)) &&
        consumeReplayNonce(endpointId, nonce)
      ) {
        authenticated = true;
      }
    }
    if (!authenticated) { deny(401, 'Unauthorized'); return; }
    const room = rooms.get(roomId) ?? {};
    const otherRole: Role = role === 'a' ? 'b' : 'a';
    const existing = room[role];
    if ((existing && existing.endpointId !== endpointId) || room[otherRole]?.endpointId === endpointId) { deny(409, 'Conflict'); return; }
    if (room[otherRole] && (room[otherRole]!.accountId ?? '') !== (endpoint.accountId ?? '')) { deny(403, 'Forbidden'); return; }
    if (clients.size >= maxClients && !existing) { deny(503, 'Service Unavailable'); return; }
    sockets.handleUpgrade(request, socket, head, (client) => {
      const currentRoom = rooms.get(roomId) ?? {};
      const superseded = currentRoom[role];
      if ((superseded && superseded.endpointId !== endpointId) || currentRoom[otherRole]?.endpointId === endpointId) {
        client.close(1008, 'Conflict');
        return;
      }
      if (currentRoom[otherRole] && (currentRoom[otherRole]!.accountId ?? '') !== (endpoint.accountId ?? '')) {
        client.close(1008, 'Forbidden');
        return;
      }
      clients.set(client, endpointId);
      identities.touchEndpoint(endpointId);
      const roomFeatures = String(request.headers['x-tokenfly-features'] ?? '');
      const roomSupportsReconnected = roomFeatures.split(',').map((s) => s.trim()).includes('peer-reconnected');
      droppedRooms.delete(roomId);
      const selfParticipant: RoomParticipant = {
        socket: client,
        endpointId,
        ...(endpoint.accountId ? { accountId: endpoint.accountId } : {}),
        multiplexed: false,
        ...(roomSupportsReconnected ? { supportsReconnected: true } : {}),
      };
      currentRoom[role] = selfParticipant;
      rooms.set(roomId, currentRoom);
      if (superseded && superseded.socket !== client) {
        superseded.socket.terminate();
      }
      const peer = currentRoom[otherRole];
      if (peer?.socket.readyState === WebSocket.OPEN) {
        notifyPeerPresenceAfterTakeover(peer, roomId, Boolean(superseded));
        notifyParticipant(selfParticipant, roomId, 'peer-online');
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
        alive = true;
        if (!binary || frameSize(data) === 0) { client.close(1003, 'Binary payload required'); return; }
        if (frameSize(data) > MAX_RELAY_FRAME_BYTES) { client.close(1009, 'Frame too large'); return; }
        const now = clock.monotonic();
        if (now < frameWindow || now - frameWindow >= 10_000) { frameWindow = now; frameCount = 0; }
        if (++frameCount > maxFramesPer10s) { client.close(1008, 'Frame rate limit'); return; }
        const activeRoom = rooms.get(roomId);
        if (activeRoom?.[role]?.socket !== client) return;
        const destination = activeRoom[otherRole];
        if (!destination || destination.socket.readyState !== WebSocket.OPEN) {
          if (!isDroppedRoom(roomId)) {
            notifyParticipant(selfParticipant, roomId, 'peer-unavailable');
          }
          return;
        }
        if (!forwardBinaryToParticipant(destination, roomId, toBuffer(data))) {
          client.close(1013, 'Peer is too slow');
          return;
        }
      });
      client.on('error', () => client.terminate());
      client.on('close', () => {
        clearInterval(timer);
        clients.delete(client);
        const activeRoom = rooms.get(roomId);
        if (activeRoom?.[role]?.socket === client) {
          delete activeRoom[role];
          const destination = activeRoom[otherRole];
          if (destination) notifyParticipant(destination, roomId, 'peer-offline');
          if (!activeRoom.a && !activeRoom.b) {
            rooms.delete(roomId);
            recordDroppedRoom(roomId);
          }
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
