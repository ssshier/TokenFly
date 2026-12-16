import { createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import WebSocket from 'ws';
import {
  connectionProof,
  directConnectionProof,
  iceConfigProof,
  multiplexConnectionProof,
  registrationProof,
  type RelayRole,
} from '../../protocol/src/relay-auth.ts';

const ID = /^[0-9a-f]{32}$/;
const NONCE = /^[0-9a-f]{64}$/;
const PAIRING_TOKEN = /^[0-9a-f]{32}$/;
const SPKI_PREFIX = Buffer.from('3059301306072a8648ce3d020106082a8648ce3d030107034200', 'hex');
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '10.0.2.2']);

async function readRelayResponse(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const result = await reader.read();
      if (result.done) break;
      size += result.value.length;
      if (size > 8 * 1024) throw new Error('Relay response too large');
      chunks.push(result.value);
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString('utf8');
}

function requestSignal(timeoutMs: number, signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([timeout, signal]) : timeout;
}

export class RelayRoutingIdentity {
  readonly endpointId: string;
  readonly publicKey: string;
  private readonly privateKey: KeyObject;

  constructor(endpointId: string, privateKey: KeyObject) {
    if (!ID.test(endpointId) || privateKey.type !== 'private' || privateKey.asymmetricKeyType !== 'ec' || privateKey.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
      throw new Error('A P-256 routing identity is required');
    }
    const spki = createPublicKey(privateKey).export({ format: 'der', type: 'spki' });
    if (spki.length !== SPKI_PREFIX.length + 65 || !spki.subarray(0, SPKI_PREFIX.length).equals(SPKI_PREFIX) || spki[SPKI_PREFIX.length] !== 4) {
      throw new Error('Invalid P-256 routing public key');
    }
    this.endpointId = endpointId;
    this.publicKey = spki.subarray(SPKI_PREFIX.length).toString('hex');
    this.privateKey = privateKey;
  }

  /** Ephemeral identity for local tests; callers must provision durable keys separately. */
  static temporary(): RelayRoutingIdentity {
    const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    return new RelayRoutingIdentity(randomBytes(16).toString('hex'), pair.privateKey);
  }

  static fromPkcs8Der(endpointId: string, pkcs8Der: Uint8Array): RelayRoutingIdentity {
    const privateKey = createPrivateKey({ key: Buffer.from(pkcs8Der), format: 'der', type: 'pkcs8' });
    return new RelayRoutingIdentity(endpointId, privateKey);
  }

  exportPkcs8Der(): Buffer {
    return this.privateKey.export({ format: 'der', type: 'pkcs8' });
  }

  sign(message: Buffer): string { return sign('sha256', message, this.privateKey).toString('hex'); }
}

type Challenge = { relayId: string; challengeId: string; nonce: string };

export interface RelayLoginAccount {
  id: string;
  username: string;
  displayName: string;
  role: 'admin' | 'user';
}

export interface RelayLoginResult {
  token: string;
  expiresAt: number;
  relayId: string;
  account: RelayLoginAccount;
}

/** Authenticated relay client supporting pinned HTTPS/WSS or loopback HTTP/WS relays. */
export class AuthenticatedRelayClient {
  protected readonly root: URL;
  readonly relayId: string;
  readonly identity: RelayRoutingIdentity;

  static async login(
    baseUrl: string,
    username: string,
    password: string,
    options?: { allowInsecureHttp?: boolean; signal?: AbortSignal },
  ): Promise<RelayLoginResult> {
    const url = normalizeRelayBaseUrl(baseUrl);
    const secure = url.protocol === 'https:';
    const loopback = url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname.toLowerCase());
    if (
      (!secure && !loopback && !(options?.allowInsecureHttp && url.protocol === 'http:')) ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash
    ) {
      throw new Error('Relay URL must use https:// (wss://) or loopback http:// (ws://)');
    }
    const response = await fetch(new URL('/api/v1/auth/login', url), {
      method: 'POST',
      redirect: 'error',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username, password }),
      signal: requestSignal(10_000, options?.signal),
    });
    const text = await readRelayResponse(response);
    let parsed: Record<string, unknown> = {};
    try {
      const value = JSON.parse(text) as unknown;
      if (value && typeof value === 'object' && !Array.isArray(value)) parsed = value as Record<string, unknown>;
    } catch {
      // Fall through to status check.
    }
    if (!response.ok) {
      const message = typeof parsed.error === 'string' && parsed.error
        ? (password ? parsed.error.split(password).join('[redacted]') : parsed.error).slice(0, 200)
        : `Relay login failed (${response.status})`;
      throw new Error(message);
    }
    const token = parsed.token;
    const relayId = parsed.relayId;
    const expiresAt = parsed.expiresAt;
    const account = parsed.account as Record<string, unknown> | undefined;
    if (
      typeof token !== 'string' || !NONCE.test(token) ||
      typeof relayId !== 'string' || !ID.test(relayId) ||
      typeof expiresAt !== 'number' ||
      !account || typeof account.id !== 'string' || typeof account.username !== 'string'
    ) {
      throw new Error('Invalid relay login response');
    }
    return {
      token,
      expiresAt,
      relayId,
      account: {
        id: account.id,
        username: account.username,
        displayName: typeof account.displayName === 'string' ? account.displayName : account.username,
        role: account.role === 'admin' ? 'admin' : 'user',
      },
    };
  }

  constructor(baseUrl: string, expectedRelayId: string, identity: RelayRoutingIdentity) {
    const url = normalizeRelayBaseUrl(baseUrl);
    const secure = url.protocol === 'https:';
    const loopback = url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname.toLowerCase());
    if ((!secure && !loopback) || url.username || url.password || url.pathname !== '/' || url.search || url.hash || !ID.test(expectedRelayId)) {
      throw new Error('Relay URL must use https:// (wss://) or loopback http:// (ws://)');
    }
    this.root = url;
    this.relayId = expectedRelayId;
    this.identity = identity;
  }

  get wsBaseUrl(): string {
    const ws = new URL(this.root.toString());
    ws.protocol = this.root.protocol === 'https:' ? 'wss:' : 'ws:';
    return ws.toString().replace(/\/$/, '');
  }

  async register(
    authToken: string,
    label?: string,
    options?: { signal?: AbortSignal; deviceId?: string; deviceRole?: 'host' | 'client' },
  ): Promise<void> {
    if (!NONCE.test(authToken) && !PAIRING_TOKEN.test(authToken)) throw new Error('Invalid registration token');
    const challenge = await this.challenge(
      '/v1/registrations/challenge',
      {
        endpointId: this.identity.endpointId,
        publicKey: this.identity.publicKey,
        ...(label ? { label } : {}),
        ...(options?.deviceId ? { deviceId: options.deviceId } : {}),
        ...(options?.deviceRole ? { deviceRole: options.deviceRole } : {}),
      },
      authToken,
      options?.signal,
    );
    const proof = registrationProof(this.relayId, this.identity.endpointId, this.identity.publicKey, challenge.challengeId, challenge.nonce);
    const result = await this.post('/v1/registrations/complete', { challengeId: challenge.challengeId, signature: this.identity.sign(proof) }, authToken, options?.signal);
    if (result.registered !== true) throw new Error('Invalid relay registration response');
  }

  async createPairingEnrollment(authToken: string, ttlMs = 300_000): Promise<string> {
    if (!NONCE.test(authToken) || !Number.isSafeInteger(ttlMs) || ttlMs < 1_000 || ttlMs > 300_000) throw new Error('Invalid pairing enrollment request');
    const result = await this.post('/v1/pairing-enrollments', { ttlMs }, authToken);
    if (result.relayId !== this.relayId) throw new Error('Relay identity does not match the expected identity');
    if (typeof result.pairingToken !== 'string' || !PAIRING_TOKEN.test(result.pairingToken) || result.expiresInMs !== ttlMs) {
      throw new Error('Invalid pairing enrollment response');
    }
    return result.pairingToken;
  }

  async revokeEndpoint(authToken: string, endpointId: string): Promise<boolean> {
    if (!NONCE.test(authToken) || !ID.test(endpointId)) throw new Error('Invalid revoke arguments');
    const result = await this.post(`/v1/endpoints/${endpointId}/revoke`, {}, authToken);
    return result.revoked === true;
  }

  /** Returns the socket before it opens, so callers can attach message and error handlers. */
  async connect(roomId: string, role: RelayRole, options?: { useLegacyChallenge?: boolean; features?: string[] }): Promise<WebSocket> {
    if (!ID.test(roomId) || (role !== 'a' && role !== 'b')) throw new Error('Invalid relay route');
    const target = new URL(`/v1/rooms/${roomId}/${role}`, this.root);
    target.protocol = this.root.protocol === 'https:' ? 'wss:' : 'ws:';
    const featureHeader = options?.features?.length ? { 'x-tokenfly-features': options.features.join(',') } : {};
    if (options?.useLegacyChallenge) {
      const challenge = await this.challenge('/v1/connections/challenge', { endpointId: this.identity.endpointId, roomId, role });
      const proof = connectionProof(this.relayId, this.identity.endpointId, roomId, role, challenge.challengeId, challenge.nonce);
      return new WebSocket(target, {
        handshakeTimeout: 10_000, maxPayload: 60 * 1024, perMessageDeflate: false,
        headers: { 'x-tokenfly-endpoint': this.identity.endpointId, 'x-tokenfly-challenge': challenge.challengeId, 'x-tokenfly-signature': this.identity.sign(proof), ...featureHeader },
      });
    }
    const timestampSec = Math.floor(Date.now() / 1000);
    const nonce = randomBytes(16).toString('hex');
    const proof = directConnectionProof(this.relayId, this.identity.endpointId, roomId, role, timestampSec, nonce);
    return new WebSocket(target, {
      handshakeTimeout: 10_000, maxPayload: 60 * 1024, perMessageDeflate: false,
      headers: {
        'x-tokenfly-endpoint': this.identity.endpointId,
        'x-tokenfly-timestamp': String(timestampSec),
        'x-tokenfly-nonce': nonce,
        'x-tokenfly-signature': this.identity.sign(proof),
        ...featureHeader,
      },
    });
  }

  /** Opens a single multiplexed Host WebSocket (/v1/host/multiplex) carrying all paired rooms. */
  connectMultiplex(options?: { features?: string[] }): WebSocket {
    const target = new URL('/v1/host/multiplex', this.root);
    target.protocol = this.root.protocol === 'https:' ? 'wss:' : 'ws:';
    const timestampSec = Math.floor(Date.now() / 1000);
    const nonce = randomBytes(16).toString('hex');
    const proof = multiplexConnectionProof(this.relayId, this.identity.endpointId, timestampSec, nonce);
    const featureHeader = options?.features?.length ? { 'x-tokenfly-features': options.features.join(',') } : {};
    return new WebSocket(target, {
      handshakeTimeout: 10_000, maxPayload: 60 * 1024 + 16, perMessageDeflate: false,
      headers: {
        'x-tokenfly-endpoint': this.identity.endpointId,
        'x-tokenfly-timestamp': String(timestampSec),
        'x-tokenfly-nonce': nonce,
        'x-tokenfly-signature': this.identity.sign(proof),
        ...featureHeader,
      },
    });
  }

  /** Fetches centralized STUN/TURN servers (with dynamically minted TURN credentials) from the Relay. */
  async fetchIceServers(signal?: AbortSignal): Promise<Array<{ urls: string[]; username?: string; credential?: string }>> {
    return (await this.fetchIceServersWithMeta(signal)).iceServers;
  }

  /** Fetches STUN/TURN servers along with optional TTL metadata from the Relay. */
  async fetchIceServersWithMeta(signal?: AbortSignal): Promise<{ iceServers: Array<{ urls: string[]; username?: string; credential?: string }>; ttlSeconds?: number }> {
    const timestampSec = Math.floor(Date.now() / 1000);
    const nonce = randomBytes(16).toString('hex');
    const proof = iceConfigProof(this.relayId, this.identity.endpointId, timestampSec, nonce);
    const response = await fetch(new URL('/v1/ice-servers', this.root), {
      method: 'GET',
      redirect: 'error',
      signal: requestSignal(5_000, signal),
      headers: {
        'x-tokenfly-endpoint': this.identity.endpointId,
        'x-tokenfly-timestamp': String(timestampSec),
        'x-tokenfly-nonce': nonce,
        'x-tokenfly-signature': this.identity.sign(proof),
      },
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Relay ICE servers request rejected (${response.status})`);
    }
    const value: unknown = JSON.parse(await readRelayResponse(response));
    if (!value || typeof value !== 'object' || !Array.isArray((value as Record<string, unknown>).iceServers)) {
      throw new Error('Invalid relay ICE servers response');
    }
    const record = value as { iceServers: Array<{ urls?: string | string[]; username?: string; credential?: string }>; ttlSeconds?: unknown };
    const iceServers = record.iceServers
      .map((item) => ({
        urls: Array.isArray(item.urls) ? item.urls : (typeof item.urls === 'string' ? [item.urls] : []),
        ...(typeof item.username === 'string' ? { username: item.username } : {}),
        ...(typeof item.credential === 'string' ? { credential: item.credential } : {}),
      }))
      .filter((item) => item.urls.length > 0);
    const ttlSeconds = typeof record.ttlSeconds === 'number' && Number.isFinite(record.ttlSeconds) && record.ttlSeconds > 0
      ? Math.round(record.ttlSeconds)
      : undefined;
    return { iceServers, ...(ttlSeconds !== undefined ? { ttlSeconds } : {}) };
  }

  private async challenge(path: string, body: Record<string, unknown>, authToken?: string, signal?: AbortSignal): Promise<Challenge> {
    const value = await this.post(path, body, authToken, signal);
    if (value.relayId !== this.relayId) throw new Error('Relay identity does not match the expected identity');
    if (typeof value.challengeId !== 'string' || !ID.test(value.challengeId) || typeof value.nonce !== 'string' || !NONCE.test(value.nonce) ||
        typeof value.expiresInMs !== 'number' || !Number.isSafeInteger(value.expiresInMs) || value.expiresInMs < 1 || value.expiresInMs > 300_000) {
      throw new Error('Invalid relay challenge');
    }
    return { relayId: this.relayId, challengeId: value.challengeId, nonce: value.nonce };
  }

  private async post(path: string, body: Record<string, unknown>, authToken?: string, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const response = await fetch(new URL(path, this.root), {
      method: 'POST', redirect: 'error', signal: requestSignal(5_000, signal),
      headers: { 'content-type': 'application/json', ...(authToken ? { authorization: `Bearer ${authToken}` } : {}) },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Relay request rejected (${response.status})`);
    }
    const value: unknown = JSON.parse(await readRelayResponse(response));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid relay response');
    return value as Record<string, unknown>;
  }
}

function normalizeRelayBaseUrl(raw: string): URL {
  const url = new URL(raw);
  if (url.protocol === 'wss:') url.protocol = 'https:';
  else if (url.protocol === 'ws:') url.protocol = 'http:';
  return url;
}

/** Local integration client. It intentionally refuses public or non-loopback URLs. */
export class AuthenticatedDevelopmentRelayClient extends AuthenticatedRelayClient {
  constructor(baseUrl: string, expectedRelayId: string, identity: RelayRoutingIdentity) {
    const url = new URL(baseUrl);
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.username || url.password || url.pathname !== '/' || url.search || url.hash || !ID.test(expectedRelayId)) {
      throw new Error('Only a pinned loopback development relay is supported');
    }
    super(baseUrl, expectedRelayId, identity);
  }
}
