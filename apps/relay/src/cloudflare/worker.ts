import { countryAllowed, parseAllowedCountries } from '../core/country-policy.ts';
import {
  HEX_16,
  HEX_32,
  connectionProofBytes,
  directConnectionProofBytes,
  multiplexConnectionProofBytes,
  verifyP256Proof,
  type RelayRole,
} from '../core/crypto.ts';
import {
  handleRelayHttpRequest,
  jsonResponse,
  validateDirectTimestamp,
  validateWebRequestOriginAndHost,
} from '../core/http-router.ts';
import { DEFAULT_RELAY_ADMIN_EMAIL } from '../core/store.ts';
import { D1RelayStore } from './d1-store.ts';
import { DoRelayHubClient, RelayHubDO } from './hub-do.ts';
import type { CfExecutionContext, RelayWorkerEnv } from './types.ts';

export { RelayHubDO };

const HUB_SINGLETON_NAME = 'global-relay-hub-v1';
let adminBootstrapPromise: Promise<void> | undefined;

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : fallback;
}

function resolveClientIp(request: Request): string {
  const cfIp = request.headers.get('cf-connecting-ip')?.trim();
  if (cfIp) return cfIp;
  return '0.0.0.0';
}

function parseOriginAndHosts(env: RelayWorkerEnv): {
  allowedOrigin?: string;
  allowedHosts?: ReadonlySet<string>;
  secureCookies: boolean;
} {
  const publicOriginUrl = env.TOKENFLY_RELAY_PUBLIC_URL ? new URL(env.TOKENFLY_RELAY_PUBLIC_URL) : undefined;
  const explicitHosts = [
    ...(publicOriginUrl ? [publicOriginUrl.hostname.toLowerCase()] : []),
    ...(env.TOKENFLY_RELAY_ALLOWED_HOSTS ?? '')
      .split(',')
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean),
  ];
  return {
    allowedOrigin: publicOriginUrl?.origin,
    allowedHosts: explicitHosts.length > 0 ? new Set(explicitHosts) : undefined,
    secureCookies: publicOriginUrl ? publicOriginUrl.protocol === 'https:' : true,
  };
}

async function ensureAdminBootstrapped(store: D1RelayStore, env: RelayWorkerEnv): Promise<void> {
  const password = env.TOKENFLY_RELAY_ADMIN_PASSWORD?.trim();
  if (!password) return;
  if (!adminBootstrapPromise) {
    const email = env.TOKENFLY_RELAY_ADMIN_EMAIL?.trim() || DEFAULT_RELAY_ADMIN_EMAIL;
    const displayName = env.TOKENFLY_RELAY_ADMIN_DISPLAY_NAME?.trim() || '管理员';
    adminBootstrapPromise = store
      .ensureAdminAccount(email, password, displayName)
      .then(() => undefined)
      .catch((err) => {
        adminBootstrapPromise = undefined;
        throw err;
      });
  }
  await adminBootstrapPromise;
}

export default {
  async fetch(request: Request & { cf?: { country?: string | null } }, env: RelayWorkerEnv, ctx: CfExecutionContext): Promise<Response> {
    if (!env.TOKENFLY_RELAY_ADMIN_TOKEN || !HEX_32.test(env.TOKENFLY_RELAY_ADMIN_TOKEN)) {
      return jsonResponse(500, { error: 'Server misconfigured: TOKENFLY_RELAY_ADMIN_TOKEN must be 64 hex characters' });
    }

    // Only use edge metadata. Incoming headers are not a source of country information.
    let allowedCountries;
    try {
      allowedCountries = parseAllowedCountries(env.TOKENFLY_RELAY_ALLOWED_COUNTRIES);
    } catch {
      return jsonResponse(500, { error: 'Invalid relay country configuration' });
    }
    if (allowedCountries && !countryAllowed(allowedCountries, request.cf?.country)) {
      return jsonResponse(403, { error: 'Forbidden' });
    }

    const url = new URL(request.url);
    // Fast-path health checks with zero D1 or DO hits (important for CF Free plan quotas).
    if (request.method === 'GET' && (url.pathname === '/health' || url.pathname === '/healthz' || url.pathname === '/ready')) {
      return jsonResponse(200, { status: 'ok' });
    }

    const store = new D1RelayStore(env.RELAY_DB, {
      configKey: env.TOKENFLY_RELAY_CONFIG_KEY,
      requireEncryptedTurnSecrets: true,
    });
    const shardByAccount = env.TOKENFLY_RELAY_SHARD_BY_ACCOUNT === '1' || env.TOKENFLY_RELAY_SHARD_BY_ACCOUNT === 'true';
    const locationHint = env.TOKENFLY_RELAY_LOCATION_HINT?.trim() || undefined;
    const getHubStub = (name: string) => {
      const id = env.RELAY_HUB.idFromName(name);
      return locationHint ? env.RELAY_HUB.get(id, { locationHint }) : env.RELAY_HUB.get(id);
    };
    const controlHubStub = getHubStub(HUB_SINGLETON_NAME);
    const dataHubStubFor = (accountId?: string) =>
      shardByAccount && accountId && HEX_16.test(accountId) ? getHubStub(`acct-hub-v1:${accountId}`) : controlHubStub;
    const hub = new DoRelayHubClient(controlHubStub, shardByAccount ? (accountId) => (accountId && HEX_16.test(accountId) ? dataHubStubFor(accountId) : undefined) : undefined);
    const { allowedOrigin, allowedHosts, secureCookies } = parseOriginAndHosts(env);
    const clientIp = resolveClientIp(request);
    const apiRateLimitPerMin = parsePositiveInt(env.TOKENFLY_RELAY_API_RATE_LIMIT, 240);
    const upgradeRateLimitPerMin = parsePositiveInt(env.TOKENFLY_RELAY_UPGRADE_RATE_LIMIT, 60);

    // WebSocket Upgrade path: authenticate in Worker + D1 (single JOIN + cached relayId),
    // then hand off to RelayHubDO with inline rate-limit + nonce check (1 DO RTT).
    if (request.headers.get('upgrade')?.toLowerCase() === 'websocket') {
      if (!validateWebRequestOriginAndHost(request, allowedOrigin, allowedHosts)) {
        return new Response('Forbidden', { status: 403 });
      }

      const endpointId = request.headers.get('x-tokenfly-endpoint');
      const signature = request.headers.get('x-tokenfly-signature');
      if (!endpointId || !HEX_16.test(endpointId) || !signature) {
        return new Response('Unauthorized', { status: 401 });
      }

      const [lookup, relayId] = await Promise.all([
        store.getEndpointWithAccount(endpointId),
        store.getRelayId(),
      ]);
      if (!lookup || lookup.endpoint.revoked || lookup.accountDisabled) {
        return new Response('Unauthorized', { status: 401 });
      }
      const { endpoint } = lookup;
      const wallMs = Date.now();
      const dataHubStub = dataHubStubFor(endpoint.accountId);
      const featuresHeader = request.headers.get('x-tokenfly-features') ?? '';
      const supportsReconnected = featuresHeader.split(',').map((s) => s.trim()).includes('peer-reconnected');
      const buildUpgradeParams = (nonce?: string) => {
        const qs = new URLSearchParams({
          endpointId,
          rateKey: `ws:${clientIp}`,
          rateLimit: String(upgradeRateLimitPerMin),
        });
        if (endpoint.accountId) qs.set('accountId', endpoint.accountId);
        if (nonce) qs.set('nonce', nonce);
        if (supportsReconnected) qs.set('features', 'reconnected');
        return qs;
      };

      // Host single-WSS multiplexing (/v1/host/multiplex)
      if (url.pathname === '/v1/host/multiplex') {
        const timestamp = request.headers.get('x-tokenfly-timestamp');
        const nonce = request.headers.get('x-tokenfly-nonce');
        const tsSec = timestamp && nonce ? validateDirectTimestamp(timestamp, nonce, wallMs) : null;
        if (
          tsSec === null ||
          !nonce ||
          !(await verifyP256Proof(endpoint.publicKey, signature, multiplexConnectionProofBytes(relayId, endpointId, tsSec, nonce)))
        ) {
          return new Response('Unauthorized', { status: 401 });
        }
        const res = await dataHubStub.fetch(
          new Request(`https://relay-hub.internal/_ws/multiplex?${buildUpgradeParams(nonce).toString()}`, request),
        );
        if (res.status === 101 || res.ok) ctx.waitUntil(store.touchEndpoint(endpointId));
        return res;
      }

      // Per-room WebSocket (/v1/rooms/:roomId/(a|b))
      const match = /^\/v1\/rooms\/([0-9a-f]{32})\/(a|b)$/.exec(url.pathname);
      if (!match) {
        return new Response('Unauthorized', { status: 401 });
      }
      const roomId = match[1]!;
      const role = match[2] as RelayRole;
      const challengeId = request.headers.get('x-tokenfly-challenge');
      const timestamp = request.headers.get('x-tokenfly-timestamp');
      const nonce = request.headers.get('x-tokenfly-nonce');

      let authenticated = false;
      let verifiedNonce: string | undefined;
      if (challengeId && HEX_16.test(challengeId)) {
        const challenge = await hub.takeChallenge(challengeId);
        if (
          challenge &&
          challenge.purpose === 'connect' &&
          challenge.endpointId === endpointId &&
          challenge.roomId === roomId &&
          challenge.role === role &&
          (await verifyP256Proof(
            endpoint.publicKey,
            signature,
            connectionProofBytes(relayId, endpointId, roomId, role, challenge.id, challenge.nonce),
          ))
        ) {
          authenticated = true;
        }
      } else if (timestamp && nonce) {
        const tsSec = validateDirectTimestamp(timestamp, nonce, wallMs);
        if (
          tsSec !== null &&
          (await verifyP256Proof(
            endpoint.publicKey,
            signature,
            directConnectionProofBytes(relayId, endpointId, roomId, role, tsSec, nonce),
          ))
        ) {
          authenticated = true;
          verifiedNonce = nonce;
        }
      }

      if (!authenticated) {
        return new Response('Unauthorized', { status: 401 });
      }

      const qs = buildUpgradeParams(verifiedNonce);
      qs.set('roomId', roomId);
      qs.set('role', role);
      const res = await dataHubStub.fetch(
        new Request(`https://relay-hub.internal/_ws/room?${qs.toString()}`, request),
      );
      if (res.status === 101 || res.ok) ctx.waitUntil(store.touchEndpoint(endpointId));
      return res;
    }

    // Only bootstrap the initial admin account on login requests, avoiding
    // unnecessary D1 reads on health checks, static assets, or WS/ICE hot paths.
    if (request.method === 'POST' && url.pathname === '/api/v1/auth/login') {
      await ensureAdminBootstrapped(store, env);
    }

    // Standard HTTP API + Console UI path.
    return handleRelayHttpRequest(request, {
      store,
      hub,
      config: {
        adminToken: env.TOKENFLY_RELAY_ADMIN_TOKEN,
        allowedOrigin,
        allowedHosts,
        secureCookies,
        apiRateLimitPerMin,
      },
      clientIp,
    });
  },
};
