import { createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import WebSocket from 'ws';
import { connectionProof, registrationProof, type RelayRole } from '../../protocol/src/relay-auth.ts';

const ID = /^[0-9a-f]{32}$/;
const NONCE = /^[0-9a-f]{64}$/;
const PAIRING_TOKEN = /^[0-9a-f]{32}$/;
const SPKI_PREFIX = Buffer.from('3059301306072a8648ce3d020106082a8648ce3d030107034200', 'hex');
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '10.0.2.2']);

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

/** Authenticated relay client supporting pinned HTTPS/WSS or loopback HTTP/WS relays. */
export class AuthenticatedRelayClient {
  protected readonly root: URL;
  readonly relayId: string;
  readonly identity: RelayRoutingIdentity;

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

  async register(adminToken: string): Promise<void> {
    if (!NONCE.test(adminToken) && !PAIRING_TOKEN.test(adminToken)) throw new Error('Invalid registration token');
    const challenge = await this.challenge('/v1/registrations/challenge', { endpointId: this.identity.endpointId, publicKey: this.identity.publicKey }, adminToken);
    const proof = registrationProof(this.relayId, this.identity.endpointId, this.identity.publicKey, challenge.challengeId, challenge.nonce);
    const result = await this.post('/v1/registrations/complete', { challengeId: challenge.challengeId, signature: this.identity.sign(proof) }, adminToken);
    if (result.registered !== true) throw new Error('Invalid relay registration response');
  }

  async createPairingEnrollment(adminToken: string, ttlMs = 300_000): Promise<string> {
    if (!NONCE.test(adminToken) || !Number.isSafeInteger(ttlMs) || ttlMs < 1_000 || ttlMs > 300_000) throw new Error('Invalid pairing enrollment request');
    const result = await this.post('/v1/pairing-enrollments', { ttlMs }, adminToken);
    if (result.relayId !== this.relayId) throw new Error('Relay identity does not match the expected identity');
    if (typeof result.pairingToken !== 'string' || !PAIRING_TOKEN.test(result.pairingToken) || result.expiresInMs !== ttlMs) {
      throw new Error('Invalid pairing enrollment response');
    }
    return result.pairingToken;
  }

  async revokeEndpoint(adminToken: string, endpointId: string): Promise<boolean> {
    if (!NONCE.test(adminToken) || !ID.test(endpointId)) throw new Error('Invalid revoke arguments');
    const result = await this.post(`/v1/endpoints/${endpointId}/revoke`, {}, adminToken);
    return result.revoked === true;
  }

  /** Returns the socket before it opens, so callers can attach message and error handlers. */
  async connect(roomId: string, role: RelayRole): Promise<WebSocket> {
    if (!ID.test(roomId) || (role !== 'a' && role !== 'b')) throw new Error('Invalid relay route');
    const challenge = await this.challenge('/v1/connections/challenge', { endpointId: this.identity.endpointId, roomId, role });
    const proof = connectionProof(this.relayId, this.identity.endpointId, roomId, role, challenge.challengeId, challenge.nonce);
    const target = new URL(`/v1/rooms/${roomId}/${role}`, this.root);
    target.protocol = this.root.protocol === 'https:' ? 'wss:' : 'ws:';
    return new WebSocket(target, {
      handshakeTimeout: 5_000, maxPayload: 60 * 1024, perMessageDeflate: false,
      headers: { 'x-tokenfly-endpoint': this.identity.endpointId, 'x-tokenfly-challenge': challenge.challengeId, 'x-tokenfly-signature': this.identity.sign(proof) },
    });
  }

  private async challenge(path: string, body: Record<string, unknown>, adminToken?: string): Promise<Challenge> {
    const value = await this.post(path, body, adminToken);
    if (value.relayId !== this.relayId) throw new Error('Relay identity does not match the expected identity');
    if (typeof value.challengeId !== 'string' || !ID.test(value.challengeId) || typeof value.nonce !== 'string' || !NONCE.test(value.nonce) ||
        typeof value.expiresInMs !== 'number' || !Number.isSafeInteger(value.expiresInMs) || value.expiresInMs < 1 || value.expiresInMs > 300_000) {
      throw new Error('Invalid relay challenge');
    }
    return { relayId: this.relayId, challengeId: value.challengeId, nonce: value.nonce };
  }

  private async post(path: string, body: Record<string, unknown>, adminToken?: string): Promise<Record<string, unknown>> {
    const response = await fetch(new URL(path, this.root), {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5_000),
      headers: { 'content-type': 'application/json', ...(adminToken ? { authorization: `Bearer ${adminToken}` } : {}) },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Relay request rejected (${response.status})`);
    }
    const reader = response.body?.getReader();
    if (!reader) throw new Error('Invalid relay response');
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
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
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
