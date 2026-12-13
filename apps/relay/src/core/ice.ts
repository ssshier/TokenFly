import { hmacSha1Base64, randomHex } from './crypto.ts';
import type { RelayIceConfig } from './store.ts';

export const DEFAULT_STUN_URLS = ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'];

export const DEFAULT_ICE_CONFIG: RelayIceConfig = {
  stunUrls: [],
  turnUrls: [],
  turnTtlSeconds: 3600,
  enableDefaultStun: true,
};

export class ChallengeCapacityError extends Error {}

export class HttpStatusError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function inferTurnMode(config: RelayIceConfig): 'none' | 'coturn_hmac' | 'static' {
  if (config.turnUrls.length === 0) return 'none';
  if (config.turnSecret) return 'coturn_hmac';
  return 'static';
}

export function redactIceConfig(config: RelayIceConfig = DEFAULT_ICE_CONFIG) {
  return {
    stunUrls: config.stunUrls,
    enableDefaultStun: config.enableDefaultStun,
    turn: {
      mode: inferTurnMode(config),
      urls: config.turnUrls,
      ttlSeconds: config.turnTtlSeconds,
      username: config.turnUsername ?? '',
      hasSharedSecret: Boolean(config.turnSecret),
      hasCredential: Boolean(config.turnPassword),
    },
  };
}

export async function mintIceServers(
  config: RelayIceConfig = DEFAULT_ICE_CONFIG,
  wallMs: number,
): Promise<Array<{ urls: string[]; username?: string; credential?: string }>> {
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
    const username = `${expiry}:tf-${randomHex(4)}`;
    const credential = await hmacSha1Base64(config.turnSecret, username);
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

function parseConfiguredIceUrls(values: unknown[], kind: 'stun' | 'turn'): string[] {
  if (values.length > 8) throw new HttpStatusError(400, `Too many ${kind.toUpperCase()} URLs`);
  return [...new Set(values.map((value) => {
    if (typeof value !== 'string') throw new HttpStatusError(400, `Invalid ${kind.toUpperCase()} URL`);
    const url = value.trim().replace(/^(stun|turns?):/i, (scheme) => scheme.toLowerCase());
    const match = /^(stun|turn|turns):(\[[0-9a-f:]+\]|[a-z0-9.-]+)(?::(\d{1,5}))?(?:\?transport=(udp|tcp))?$/i.exec(url);
    const scheme = match?.[1]?.toLowerCase();
    const port = match?.[3] ? Number(match[3]) : undefined;
    const transport = match?.[4]?.toLowerCase();
    if (!match || (kind === 'stun' ? scheme !== 'stun' : scheme !== 'turn' && scheme !== 'turns') ||
      (port !== undefined && (port < 1 || port > 65_535)) ||
      (scheme === 'stun' && transport !== undefined) || (scheme === 'turns' && transport === 'udp')) {
      throw new HttpStatusError(400, `Invalid ${kind.toUpperCase()} URL`);
    }
    return url;
  }))];
}

export function parseIceConfigUpdate(
  body: Record<string, unknown>,
  existing: RelayIceConfig = DEFAULT_ICE_CONFIG,
): RelayIceConfig {
  if (body.stunUrls !== undefined && !Array.isArray(body.stunUrls)) throw new HttpStatusError(400, 'STUN URLs must be an array');
  if (body.turn !== undefined && (!body.turn || typeof body.turn !== 'object' || Array.isArray(body.turn))) throw new HttpStatusError(400, 'Invalid TURN configuration');
  if (body.enableDefaultStun !== undefined && typeof body.enableDefaultStun !== 'boolean') throw new HttpStatusError(400, 'Invalid default STUN setting');
  const rawStun = Array.isArray(body.stunUrls) ? body.stunUrls : existing.stunUrls;
  const stunUrls = parseConfiguredIceUrls(rawStun, 'stun');
  const rawTurn = (body.turn && typeof body.turn === 'object' && !Array.isArray(body.turn)) ? body.turn as Record<string, unknown> : {};
  if (rawTurn.mode !== undefined && rawTurn.mode !== 'coturn_hmac' && rawTurn.mode !== 'static' && rawTurn.mode !== 'none') {
    throw new HttpStatusError(400, 'Invalid TURN mode');
  }
  if ((rawTurn.urls !== undefined && !Array.isArray(rawTurn.urls)) || (body.turnUrls !== undefined && !Array.isArray(body.turnUrls))) {
    throw new HttpStatusError(400, 'TURN URLs must be an array');
  }
  const mode = rawTurn.mode === 'coturn_hmac' || rawTurn.mode === 'static' || rawTurn.mode === 'none'
    ? rawTurn.mode
    : inferTurnMode(existing);
  const rawTurnUrls = Array.isArray(rawTurn.urls) ? rawTurn.urls : (Array.isArray(body.turnUrls) ? body.turnUrls : existing.turnUrls);
  const turnUrls = mode === 'none'
    ? []
    : parseConfiguredIceUrls(rawTurnUrls, 'turn');
  const ttlInput = typeof rawTurn.ttlSeconds === 'number' ? rawTurn.ttlSeconds : body.turnTtlSeconds;
  const ttlRaw = typeof ttlInput === 'number' && Number.isFinite(ttlInput)
    ? Math.round(ttlInput)
    : (existing.turnTtlSeconds || 3600);
  const turnTtlSeconds = Math.max(60, Math.min(86_400, ttlRaw));
  const secretInput = typeof rawTurn.sharedSecret === 'string' ? rawTurn.sharedSecret : (typeof body.turnSecret === 'string' ? body.turnSecret : undefined);
  const turnSecret = mode === 'coturn_hmac'
    ? (secretInput !== undefined ? (secretInput.trim() || existing.turnSecret) : existing.turnSecret)
    : undefined;
  const userInput = typeof rawTurn.username === 'string' ? rawTurn.username : (typeof body.turnUsername === 'string' ? body.turnUsername : undefined);
  const turnUsername = mode === 'static'
    ? (userInput !== undefined ? userInput.trim() : existing.turnUsername)
    : undefined;
  const passInput = typeof rawTurn.credential === 'string' ? rawTurn.credential : (typeof body.turnPassword === 'string' ? body.turnPassword : undefined);
  const turnPassword = mode === 'static'
    ? (passInput !== undefined ? (passInput.trim() || existing.turnPassword) : existing.turnPassword)
    : undefined;
  if (mode !== 'none' && turnUrls.length === 0) throw new HttpStatusError(400, 'TURN URL is required');
  if (mode === 'coturn_hmac' && !turnSecret) throw new HttpStatusError(400, 'TURN shared secret is required');
  if (mode === 'static' && (!turnUsername || !turnPassword)) throw new HttpStatusError(400, 'TURN username and credential are required');
  const enableDefaultStun = typeof body.enableDefaultStun === 'boolean' ? body.enableDefaultStun : existing.enableDefaultStun;
  return {
    stunUrls,
    turnUrls,
    turnTtlSeconds,
    enableDefaultStun,
    ...(turnSecret ? { turnSecret } : {}),
    ...(turnUsername ? { turnUsername } : {}),
    ...(turnPassword ? { turnPassword } : {}),
  };
}
