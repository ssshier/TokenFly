import { CONSOLE_CSS, CONSOLE_DARK_ICON_SVG, CONSOLE_HTML, CONSOLE_ICON_SVG, CONSOLE_JS } from '../console-ui.ts';
import {
  HEX_16,
  P256_PUBLIC,
  constantTimeEqualString,
  hexToBytes,
  iceConfigProofBytes,
  registrationProofBytes,
  verifyP256Proof,
} from './crypto.ts';
import {
  DIRECT_AUTH_WINDOW_MS,
  MAX_PAIRING_GRANT_TTL_MS,
  type RelayHubControl,
} from './hub-client.ts';
import {
  ChallengeCapacityError,
  HttpStatusError,
  mintIceServers,
  parseIceConfigUpdate,
  redactIceConfig,
} from './ice.ts';
import type { AccountRole, RelayAccount, RelayStore } from './store.ts';

const MAX_BODY = 8 * 1024;
const CONSOLE_CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";

export interface RelayHttpConfig {
  adminToken: string;
  allowedOrigin?: string;
  allowedHosts?: ReadonlySet<string>;
  secureCookies: boolean;
  apiRateLimitPerMin: number;
  now?: () => number;
}

export interface RelayHttpDeps {
  store: RelayStore;
  hub: RelayHubControl;
  config: RelayHttpConfig;
  clientIp: string;
}

export function jsonResponse(status: number, body: unknown, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      ...extraHeaders,
    },
  });
}

function textAssetResponse(contentType: string, content: string): Response {
  return new Response(content, {
    status: 200,
    headers: {
      'content-type': contentType,
      'cache-control': 'no-cache',
      'x-content-type-options': 'nosniff',
      'content-security-policy': CONSOLE_CSP,
    },
  });
}

export function extractRequestHost(request: Request): string {
  const rawHost = request.headers.get('host') ?? new URL(request.url).host;
  return (rawHost.startsWith('[') ? rawHost.slice(0, rawHost.indexOf(']') + 1) : rawHost.split(':')[0] ?? '').toLowerCase();
}

export function validateWebRequestOriginAndHost(
  request: Request,
  allowedOrigin: string | undefined,
  allowedHosts: ReadonlySet<string> | undefined,
): boolean {
  const url = new URL(request.url);
  const rawHost = request.headers.get('host') ?? url.host;
  const host = extractRequestHost(request);
  const origin = request.headers.get('origin');
  const topLevelConsoleNavigation = request.method === 'GET'
    && (url.pathname === '/' || url.pathname === '/index.html')
    && request.headers.get('sec-fetch-mode') === 'navigate'
    && request.headers.get('sec-fetch-dest') === 'document';
  if (request.headers.get('sec-fetch-site') === 'cross-site' && !topLevelConsoleNavigation) {
    return false;
  }
  if (origin) {
    const sameOrigin = origin.toLowerCase() === `${url.protocol}//${rawHost.toLowerCase()}`;
    if (allowedOrigin) {
      if (origin !== allowedOrigin && !sameOrigin) return false;
    } else if (!sameOrigin) {
      return false;
    }
  }
  if (allowedHosts && allowedHosts.size > 0) {
    if (!host || !allowedHosts.has(host)) return false;
  }
  return true;
}

function bearerOrCookieToken(request: Request): string {
  const auth = request.headers.get('authorization') ?? '';
  if (auth.startsWith('Bearer ')) return auth.slice(7).trim();
  const cookieHeader = request.headers.get('cookie') ?? '';
  return /(?:^|;\s*)tokenfly_session=([0-9a-f]{64})/.exec(cookieHeader)?.[1] ?? '';
}

function sessionCookieHeader(token: string, maxAgeSec: number, secure: boolean): string {
  return `tokenfly_session=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSec}${secure ? '; Secure' : ''}`;
}

async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
  const contentType = (request.headers.get('content-type') ?? '').toLowerCase();
  if (!contentType.startsWith('application/json')) throw new Error('Invalid body');
  const declaredLen = Number(request.headers.get('content-length') ?? 0);
  if (declaredLen > MAX_BODY) throw new Error('Invalid body');
  const raw = await request.text();
  if (new TextEncoder().encode(raw).byteLength > MAX_BODY) throw new Error('Invalid body');
  const value: unknown = JSON.parse(raw);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid body');
  return value as Record<string, unknown>;
}

export function validateDirectTimestamp(timestampHeader: string, nonce: string, wallMs: number): number | null {
  if (!HEX_16.test(nonce)) return null;
  if (!/^\d{9,13}$/.test(timestampHeader)) return null;
  const tsSec = Number(timestampHeader);
  if (!Number.isSafeInteger(tsSec) || tsSec <= 0) return null;
  const wallSec = Math.floor(wallMs / 1000);
  if (Math.abs(wallSec - tsSec) > Math.ceil(DIRECT_AUTH_WINDOW_MS / 1000)) return null;
  return tsSec;
}

export async function handleRelayHttpRequest(request: Request, deps: RelayHttpDeps): Promise<Response> {
  const { store, hub, config, clientIp } = deps;
  const now = config.now ?? (() => Date.now());
  const url = new URL(request.url);

  if (request.method === 'GET' && (url.pathname === '/health' || url.pathname === '/healthz' || url.pathname === '/ready')) {
    return jsonResponse(200, { status: 'ok' });
  }

  if (!validateWebRequestOriginAndHost(request, config.allowedOrigin, config.allowedHosts)) {
    return jsonResponse(403, { error: 'Forbidden' });
  }

  // Serve static console assets directly without waking or billing the singleton DO.
  if (request.method === 'GET') {
    if (url.pathname === '/' || url.pathname === '/index.html') {
      return textAssetResponse('text/html; charset=utf-8', CONSOLE_HTML);
    }
    if (url.pathname === '/app.css') {
      return textAssetResponse('text/css; charset=utf-8', CONSOLE_CSS);
    }
    if (url.pathname === '/app.js') {
      return textAssetResponse('text/javascript; charset=utf-8', CONSOLE_JS);
    }
    if (url.pathname === '/favicon.svg' || url.pathname === '/favicon.ico') {
      return textAssetResponse(
        'image/svg+xml; charset=utf-8',
        url.searchParams.get('theme') === 'dark' ? CONSOLE_DARK_ICON_SVG : CONSOLE_ICON_SVG,
      );
    }
  }

  if (!(await hub.allowRate(`api:${clientIp}`, config.apiRateLimitPerMin))) {
    return jsonResponse(429, { error: 'Rate limit exceeded' }, { 'retry-after': '60' });
  }

  const isAdminToken = (): boolean => {
    const auth = request.headers.get('authorization') ?? '';
    return auth.startsWith('Bearer ') && constantTimeEqualString(auth.slice(7), config.adminToken);
  };

  const requireAccount = async (requiredRole?: AccountRole): Promise<RelayAccount> => {
    const session = await store.authenticateSession(bearerOrCookieToken(request));
    if (!session) throw new HttpStatusError(401, 'Authentication required');
    if (requiredRole && session.account.role !== requiredRole) {
      throw new HttpStatusError(403, 'Admin role required');
    }
    return session.account;
  };

  const isEndpointDisabled = async (accountId?: string): Promise<boolean> => {
    if (!accountId) return false;
    const owner = await store.getAccountById(accountId);
    return !owner || owner.disabled;
  };

  const resolveRegistrationAuth = async (): Promise<
    | { kind: 'server_admin' }
    | { kind: 'session'; accountId: string }
    | { kind: 'enrollment'; accountId: string; rawToken: string }
    | { kind: 'pairing'; grantHash: string; accountId?: string }
    | undefined
  > => {
    const token = bearerOrCookieToken(request);
    if (!token) return undefined;
    if (constantTimeEqualString(token, config.adminToken)) return { kind: 'server_admin' };
    if (HEX_16.test(token)) {
      const pairing = await hub.validatePairingGrant(token);
      if (pairing) {
        return { kind: 'pairing', grantHash: pairing.grantHash, ...(pairing.accountId ? { accountId: pairing.accountId } : {}) };
      }
    }
    const session = await store.authenticateSession(token);
    if (session) return { kind: 'session', accountId: session.account.id };
    const enrollment = await store.validateEnrollmentToken(token);
    if (enrollment) return { kind: 'enrollment', accountId: enrollment.accountId, rawToken: token };
    return undefined;
  };

  try {
    const relayId = await store.getRelayId();

    if (request.method === 'GET' && url.pathname === '/api/v1/auth/me') {
      const account = await requireAccount();
      return jsonResponse(200, { account, relayId });
    }
    if (request.method === 'POST' && url.pathname === '/api/v1/auth/login') {
      if (!(await hub.allowRate(`login:${clientIp}`, 20))) {
        return jsonResponse(429, { error: 'Too many login attempts' }, { 'retry-after': '60' });
      }
      const body = await readJsonBody(request);
      if (typeof body.username !== 'string' || typeof body.password !== 'string') {
        throw new HttpStatusError(400, 'Username and password required');
      }
      const loginUser = body.username.trim().toLowerCase();
      if (loginUser && !(await hub.allowRate(`login-user:${loginUser}`, 20))) {
        return jsonResponse(429, { error: 'Too many login attempts' }, { 'retry-after': '60' });
      }
      const account = await store.authenticateAccount(body.username, body.password);
      if (!account) {
        return jsonResponse(401, { error: 'Invalid credentials or disabled account' });
      }
      const session = await store.createSession(account.id);
      const cookieOnly = body.cookieOnly === true;
      return jsonResponse(
        200,
        cookieOnly
          ? { account, expiresAt: session.expiresAt, relayId }
          : { account, token: session.token, expiresAt: session.expiresAt, relayId },
        { 'set-cookie': sessionCookieHeader(session.token, 8 * 3600, config.secureCookies) },
      );
    }
    if (request.method === 'POST' && url.pathname === '/api/v1/auth/logout') {
      await store.deleteSession(bearerOrCookieToken(request));
      return jsonResponse(200, { ok: true }, { 'set-cookie': sessionCookieHeader('', 0, config.secureCookies) });
    }
    if (request.method === 'POST' && url.pathname === '/api/v1/auth/password') {
      const account = await requireAccount();
      const body = await readJsonBody(request);
      if (typeof body.currentPassword !== 'string' || typeof body.newPassword !== 'string') {
        throw new HttpStatusError(400, 'Invalid password change payload');
      }
      await store.changePassword(account.id, body.currentPassword, body.newPassword);
      return jsonResponse(200, { ok: true }, { 'set-cookie': sessionCookieHeader('', 0, config.secureCookies) });
    }
    if (request.method === 'GET' && url.pathname === '/api/v1/account/endpoints') {
      const account = await requireAccount();
      const [endpoints, presence] = await Promise.all([
        store.listEndpoints(account.id),
        hub.getPresence(),
      ]);
      const online = new Set(presence.onlineEndpoints);
      const items = endpoints.map((e) => ({
        id: e.id,
        deviceId: e.deviceId || undefined,
        deviceRole: e.deviceRole || undefined,
        label: e.label,
        revoked: e.revoked,
        online: !e.revoked && online.has(e.id),
        createdAt: e.createdAt,
        lastSeenAt: e.lastSeenAt,
      }));
      return jsonResponse(200, { items, relayId });
    }
    if (request.method === 'GET' && url.pathname === '/api/v1/account/enrollment-tokens') {
      const account = await requireAccount();
      return jsonResponse(200, { items: await store.listEnrollmentTokens(account.id) });
    }
    if (request.method === 'POST' && url.pathname === '/api/v1/account/enrollment-tokens') {
      const account = await requireAccount();
      const body = await readJsonBody(request);
      const maxUses = typeof body.maxUses === 'number' ? body.maxUses : undefined;
      const ttlMs = typeof body.ttlMs === 'number' ? body.ttlMs : undefined;
      const issued = await store.createEnrollmentToken(account.id, { maxUses, ttlMs });
      return jsonResponse(201, issued);
    }
    const accountEnrollmentDeleteMatch = /^\/api\/v1\/account\/enrollment-tokens\/([0-9a-f]{16})$/.exec(url.pathname);
    if (request.method === 'DELETE' && accountEnrollmentDeleteMatch) {
      const account = await requireAccount();
      const tokenId = accountEnrollmentDeleteMatch[1]!;
      try {
        if (!(await store.deleteEnrollmentToken(tokenId, account.id))) {
          throw new HttpStatusError(404, 'Enrollment token not found');
        }
      } catch (err) {
        if (err instanceof HttpStatusError) throw err;
        throw new HttpStatusError(403, 'Forbidden enrollment token deletion');
      }
      return jsonResponse(200, { deleted: true });
    }
    if (request.method === 'POST' && url.pathname === '/api/v1/account/endpoints/clear-revoked') {
      const account = await requireAccount();
      const deletedCount = await store.clearRevokedEndpoints(account.id);
      return jsonResponse(200, { deletedCount });
    }
    const accountRevokeMatch = /^\/api\/v1\/account\/endpoints\/([0-9a-f]{32})\/revoke$/.exec(url.pathname);
    if (request.method === 'POST' && accountRevokeMatch) {
      const account = await requireAccount();
      const endpointId = accountRevokeMatch[1]!;
      try {
        if (!(await store.revokeEndpoint(endpointId, account.id))) {
          throw new HttpStatusError(404, 'Endpoint not found');
        }
      } catch (err) {
        if (err instanceof HttpStatusError) throw err;
        throw new HttpStatusError(403, 'Forbidden endpoint revocation');
      }
      await hub.terminateEndpoint(endpointId, account.id);
      return jsonResponse(200, { revoked: true });
    }
    const accountDeleteEndpointMatch = /^\/api\/v1\/account\/endpoints\/([0-9a-f]{32})$/.exec(url.pathname);
    if (request.method === 'DELETE' && accountDeleteEndpointMatch) {
      const account = await requireAccount();
      const endpointId = accountDeleteEndpointMatch[1]!;
      try {
        if (!(await store.deleteEndpoint(endpointId, account.id))) {
          throw new HttpStatusError(404, 'Endpoint not found');
        }
      } catch (err) {
        if (err instanceof HttpStatusError) throw err;
        throw new HttpStatusError(403, 'Forbidden endpoint deletion');
      }
      await hub.terminateEndpoint(endpointId, account.id);
      return jsonResponse(200, { deleted: true });
    }

    if (url.pathname.startsWith('/api/v1/admin/')) {
      const admin = await requireAccount('admin');
      if (request.method === 'GET' && url.pathname === '/api/v1/admin/accounts') {
        return jsonResponse(200, { items: await store.listAccounts() });
      }
      if (request.method === 'POST' && url.pathname === '/api/v1/admin/accounts') {
        const body = await readJsonBody(request);
        if (typeof body.username !== 'string' || typeof body.password !== 'string') {
          throw new HttpStatusError(400, 'Username and password required');
        }
        const role: AccountRole = body.role === 'admin' ? 'admin' : 'user';
        const displayName = typeof body.displayName === 'string' ? body.displayName : undefined;
        const created = await store.createAccount({ username: body.username, password: body.password, displayName, role });
        return jsonResponse(201, { account: created });
      }
      const adminAccountMatch = /^\/api\/v1\/admin\/accounts\/([0-9a-f]{32})$/.exec(url.pathname);
      if (adminAccountMatch) {
        const targetId = adminAccountMatch[1]!;
        if (request.method === 'PATCH') {
          const body = await readJsonBody(request);
          const patch: { displayName?: string; role?: AccountRole; disabled?: boolean; password?: string } = {};
          if (typeof body.displayName === 'string') patch.displayName = body.displayName;
          if (body.role === 'admin' || body.role === 'user') patch.role = body.role;
          if (typeof body.disabled === 'boolean') patch.disabled = body.disabled;
          if (typeof body.password === 'string') patch.password = body.password;
          const { account: updated, revokedEndpointIds } = await store.updateAccount(targetId, patch);
          for (const eid of revokedEndpointIds) {
            await hub.terminateEndpoint(eid, targetId);
          }
          return jsonResponse(200, { account: updated, revokedEndpoints: revokedEndpointIds.length });
        }
        if (request.method === 'DELETE') {
          const revokedIds = await store.deleteAccount(targetId, admin.id);
          for (const eid of revokedIds) {
            await hub.terminateEndpoint(eid, targetId);
          }
          return jsonResponse(200, { deleted: true, revokedEndpoints: revokedIds.length });
        }
      }
      if (request.method === 'GET' && url.pathname === '/api/v1/admin/endpoints') {
        const [endpoints, presence] = await Promise.all([
          store.listEndpoints(),
          hub.getPresence(),
        ]);
        const online = new Set(presence.onlineEndpoints);
        const items = endpoints.map((e) => ({
          id: e.id,
          accountId: e.accountId,
          ownerUsername: e.ownerUsername,
          deviceId: e.deviceId || undefined,
          deviceRole: e.deviceRole || undefined,
          label: e.label,
          revoked: e.revoked,
          online: !e.revoked && online.has(e.id),
          createdAt: e.createdAt,
          lastSeenAt: e.lastSeenAt,
        }));
        return jsonResponse(200, { items, activeRooms: presence.activeRooms });
      }
      if (request.method === 'GET' && url.pathname === '/api/v1/admin/ice-config') {
        return jsonResponse(200, { config: redactIceConfig(await store.getIceConfig()) });
      }
      if (request.method === 'PUT' && url.pathname === '/api/v1/admin/ice-config') {
        const body = await readJsonBody(request);
        const next = parseIceConfigUpdate(body, await store.getIceConfig());
        await store.setIceConfig(next);
        return jsonResponse(200, { config: redactIceConfig(next) });
      }
      if (request.method === 'DELETE' && url.pathname === '/api/v1/admin/ice-config') {
        await store.deleteIceConfig();
        return jsonResponse(200, { deleted: true, config: redactIceConfig(undefined) });
      }
      if (request.method === 'POST' && url.pathname === '/api/v1/admin/maintenance/cleanup') {
        const cleaned = await store.cleanupExpiredData();
        return jsonResponse(200, { cleaned });
      }
      if (request.method === 'POST' && url.pathname === '/api/v1/admin/endpoints/clear-revoked') {
        const deletedCount = await store.clearRevokedEndpoints();
        return jsonResponse(200, { deletedCount });
      }
      const adminRevokeMatch = /^\/api\/v1\/admin\/endpoints\/([0-9a-f]{32})\/revoke$/.exec(url.pathname);
      if (request.method === 'POST' && adminRevokeMatch) {
        const endpointId = adminRevokeMatch[1]!;
        const existing = await store.getEndpoint(endpointId);
        if (!(await store.revokeEndpoint(endpointId))) {
          throw new HttpStatusError(404, 'Endpoint not found');
        }
        await hub.terminateEndpoint(endpointId, existing?.accountId);
        return jsonResponse(200, { revoked: true });
      }
      const adminDeleteEndpointMatch = /^\/api\/v1\/admin\/endpoints\/([0-9a-f]{32})$/.exec(url.pathname);
      if (request.method === 'DELETE' && adminDeleteEndpointMatch) {
        const endpointId = adminDeleteEndpointMatch[1]!;
        const existing = await store.getEndpoint(endpointId);
        if (!(await store.deleteEndpoint(endpointId))) {
          throw new HttpStatusError(404, 'Endpoint not found');
        }
        await hub.terminateEndpoint(endpointId, existing?.accountId);
        return jsonResponse(200, { deleted: true });
      }
      return jsonResponse(404, { error: 'Not found' });
    }

    if (request.method === 'GET' && url.pathname === '/v1/ice-servers') {
      const endpointId = request.headers.get('x-tokenfly-endpoint');
      const timestamp = request.headers.get('x-tokenfly-timestamp');
      const nonce = request.headers.get('x-tokenfly-nonce');
      const signature = request.headers.get('x-tokenfly-signature');
      if (!endpointId || !HEX_16.test(endpointId) || !timestamp || !nonce || !signature) {
        return jsonResponse(401, { error: 'Unauthorized' });
      }
      const endpoint = await store.getEndpoint(endpointId);
      const wallMs = now();
      const tsSec = validateDirectTimestamp(timestamp, nonce, wallMs);
      if (
        !endpoint ||
        endpoint.revoked ||
        (await isEndpointDisabled(endpoint.accountId)) ||
        tsSec === null ||
        !(await verifyP256Proof(endpoint.publicKey, signature, iceConfigProofBytes(relayId, endpointId, tsSec, nonce))) ||
        !(await hub.consumeReplayNonce(endpointId, nonce))
      ) {
        return jsonResponse(401, { error: 'Unauthorized' });
      }
      const iceConfig = await store.getIceConfig();
      const iceServers = await mintIceServers(iceConfig, wallMs);
      const ttlSeconds = iceConfig && iceConfig.turnUrls.length > 0 && iceConfig.turnSecret
        ? Math.max(60, Math.min(86_400, iceConfig.turnTtlSeconds || 3600))
        : 300;
      return jsonResponse(200, { iceServers, fetchedAt: wallMs, ttlSeconds });
    }

    if (request.method !== 'POST') {
      return jsonResponse(404, { error: 'Not found' });
    }

    if (url.pathname === '/v1/pairing-enrollments') {
      const session = await store.authenticateSession(bearerOrCookieToken(request));
      if (!session && !isAdminToken()) {
        return jsonResponse(401, { error: 'Unauthorized' });
      }
      const body = await readJsonBody(request);
      const grantTtl = body.ttlMs;
      if (typeof grantTtl !== 'number' || !Number.isSafeInteger(grantTtl) || grantTtl < 1_000 || grantTtl > MAX_PAIRING_GRANT_TTL_MS) {
        throw new Error('Invalid pairing enrollment lifetime');
      }
      const grant = await hub.createPairingGrant(grantTtl, session?.account.id);
      return jsonResponse(201, { relayId, pairingToken: grant.pairingToken, expiresInMs: grant.expiresInMs });
    }

    if (url.pathname === '/v1/registrations/challenge') {
      const regAuth = await resolveRegistrationAuth();
      if (!regAuth) return jsonResponse(401, { error: 'Unauthorized' });
      const body = await readJsonBody(request);
      if (
        typeof body.endpointId !== 'string' || !HEX_16.test(body.endpointId) ||
        typeof body.publicKey !== 'string' || !P256_PUBLIC.test(body.publicKey)
      ) {
        throw new Error('Invalid request');
      }
      const deviceId = typeof body.deviceId === 'string' && HEX_16.test(body.deviceId) ? body.deviceId : undefined;
      const deviceRole = body.deviceRole === 'host' || body.deviceRole === 'client' ? body.deviceRole : undefined;
      const challenge = await hub.issueChallenge({
        purpose: 'register',
        endpointId: body.endpointId,
        publicKey: body.publicKey,
        ...((regAuth.kind === 'session' || regAuth.kind === 'enrollment' || (regAuth.kind === 'pairing' && regAuth.accountId))
          ? { accountId: regAuth.accountId }
          : {}),
        ...(regAuth.kind === 'enrollment' ? { enrollmentToken: regAuth.rawToken } : {}),
        ...(regAuth.kind === 'pairing' ? { pairingGrantHash: regAuth.grantHash } : {}),
        ...(deviceId ? { deviceId } : {}),
        ...(deviceRole ? { deviceRole } : {}),
        ...(typeof body.label === 'string' ? { label: body.label } : {}),
      });
      return jsonResponse(200, { relayId, challengeId: challenge.id, nonce: challenge.nonce, expiresInMs: challenge.expiresInMs });
    }

    if (url.pathname === '/v1/registrations/complete') {
      const regAuth = await resolveRegistrationAuth();
      if (!regAuth) return jsonResponse(401, { error: 'Unauthorized' });
      const body = await readJsonBody(request);
      if (typeof body.challengeId !== 'string' || !HEX_16.test(body.challengeId)) {
        throw new Error('Invalid request');
      }
      const challenge = await hub.takeChallenge(body.challengeId);
      if (
        !challenge ||
        challenge.purpose !== 'register' ||
        typeof body.signature !== 'string' ||
        !(await verifyP256Proof(
          hexToBytes(challenge.publicKey),
          body.signature,
          registrationProofBytes(relayId, challenge.endpointId, challenge.publicKey, challenge.id, challenge.nonce),
        ))
      ) {
        return jsonResponse(401, { error: 'Invalid or expired proof' });
      }
      if (challenge.pairingGrantHash) {
        if (regAuth.kind !== 'pairing' || regAuth.grantHash !== challenge.pairingGrantHash) {
          return jsonResponse(401, { error: 'Invalid pairing enrollment' });
        }
        // Atomically consume the one-time pairing grant before mutating endpoint state
        // to eliminate TOCTOU races under concurrent registration requests.
        if (!(await hub.consumePairingGrant(challenge.pairingGrantHash))) {
          return jsonResponse(401, { error: 'Pairing enrollment expired or already used' });
        }
      } else if (regAuth.kind === 'pairing') {
        return jsonResponse(401, { error: 'Invalid pairing enrollment' });
      }
      if (challenge.enrollmentToken) {
        const consumed = await store.consumeEnrollmentToken(challenge.enrollmentToken);
        if (!consumed || consumed.accountId !== challenge.accountId) {
          return jsonResponse(401, { error: 'Enrollment token expired or exhausted' });
        }
      }
      const { status, replacedEndpointIds } = await store.registerEndpoint(challenge.endpointId, hexToBytes(challenge.publicKey), {
        accountId: challenge.accountId,
        deviceId: challenge.deviceId,
        deviceRole: challenge.deviceRole,
        label: challenge.label,
        allowReactivate: Boolean(challenge.pairingGrantHash || regAuth.kind === 'server_admin'),
      });
      for (const oldId of replacedEndpointIds) {
        await hub.terminateEndpoint(oldId, challenge.accountId);
      }
      return jsonResponse(status === 'created' ? 201 : 200, { registered: true });
    }

    if (url.pathname === '/v1/connections/challenge') {
      const body = await readJsonBody(request);
      if (
        typeof body.endpointId !== 'string' || !HEX_16.test(body.endpointId) ||
        typeof body.roomId !== 'string' || !HEX_16.test(body.roomId) ||
        (body.role !== 'a' && body.role !== 'b')
      ) {
        throw new Error('Invalid request');
      }
      const endpoint = await store.getEndpoint(body.endpointId);
      if (!endpoint || endpoint.revoked || (await isEndpointDisabled(endpoint.accountId))) {
        return jsonResponse(401, { error: 'Endpoint unavailable' });
      }
      const challenge = await hub.issueChallenge({
        purpose: 'connect',
        endpointId: body.endpointId,
        roomId: body.roomId,
        role: body.role,
      });
      return jsonResponse(200, { relayId, challengeId: challenge.id, nonce: challenge.nonce, expiresInMs: challenge.expiresInMs });
    }

    const revoke = /^\/v1\/endpoints\/([0-9a-f]{32})\/revoke$/.exec(url.pathname);
    if (!revoke) return jsonResponse(404, { error: 'Not found' });
    const endpointId = revoke[1]!;
    if (isAdminToken()) {
      if (!(await store.revokeEndpoint(endpointId))) {
        return jsonResponse(404, { error: 'Not found' });
      }
    } else {
      const session = await store.authenticateSession(bearerOrCookieToken(request));
      if (!session) return jsonResponse(401, { error: 'Unauthorized' });
      try {
        if (!(await store.revokeEndpoint(endpointId, session.account.id))) {
          return jsonResponse(404, { error: 'Not found' });
        }
      } catch {
        return jsonResponse(403, { error: 'Forbidden endpoint revocation' });
      }
      await hub.terminateEndpoint(endpointId, session.account.id);
      return jsonResponse(200, { revoked: true });
    }
    const revokedRecord = await store.getEndpoint(endpointId);
    await hub.terminateEndpoint(endpointId, revokedRecord?.accountId);
    return jsonResponse(200, { revoked: true });
  } catch (error) {
    if (error instanceof HttpStatusError) {
      return jsonResponse(error.status, { error: error.message });
    }
    if (error instanceof ChallengeCapacityError) {
      return jsonResponse(503, { error: 'Challenge capacity reached' });
    }
    return jsonResponse(400, {
      error: error instanceof Error && error.message.length <= 120
        ? error.message
        : 'Invalid request or unavailable endpoint',
    });
  }
}
