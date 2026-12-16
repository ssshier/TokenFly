import { createHmac } from 'node:crypto';
import type { DataChannel, IceServer, PeerConnection } from 'node-datachannel';

export interface WebRtcIceServer {
  urls: string[];
  username?: string;
  credential?: string;
}

export interface IceMintingConfig {
  readonly stunUrls: readonly string[];
  readonly turnUrls: readonly string[];
  readonly turnSecret?: string;
  readonly turnUsername?: string;
  readonly turnPassword?: string;
  readonly turnTtlSeconds: number;
}

export const DEFAULT_PUBLIC_STUN_URLS: readonly string[] = [
  'stun:stun.cloudflare.com:3478',
  'stun:stun.l.google.com:19302',
];

/** Excludes TURN on the host as well as the initiating client. */
export function withoutTurnServers(servers: readonly WebRtcIceServer[]): WebRtcIceServer[] {
  return servers.flatMap((server) => {
    const urls = server.urls.filter((url) => /^stun:/i.test(url));
    return urls.length > 0 ? [{ urls }] : [];
  });
}
const DEFAULT_TURN_TTL_SECONDS = 300;
const MIN_TURN_TTL_SECONDS = 60;
const MAX_TURN_TTL_SECONDS = 3600;
const STUN_URL_REGEX = /^stuns?:[^\s]+$/i;
const TURN_URL_REGEX = /^turns?:[^\s]+$/i;

const MAX_SIGNAL_BYTES = 128 * 1024;
const MAX_RECORD_BYTES = 60 * 1024;
const MAX_BUFFERED_BYTES = 4 * 1024 * 1024;
const CHANNEL_LABEL = 'tokenfly-e2ee-v1';
const DISCONNECTED_GRACE_MS = 6_000;
const CHANNEL_OPEN_TIMEOUT_MS = 15_000;
let nativeRtc: typeof import('node-datachannel') | undefined;
let preloadPromise: Promise<boolean> | undefined;

/** Pre-warms native node-datachannel module during idle startup so first WebRTC upgrade is instant. */
export function preloadWebRtc(): Promise<boolean> {
  if (nativeRtc) return Promise.resolve(true);
  if (!preloadPromise) {
    preloadPromise = import('node-datachannel')
      .then((mod) => {
        nativeRtc = mod;
        return true;
      })
      .catch(() => {
        preloadPromise = undefined;
        return false;
      });
  }
  return preloadPromise;
}

/** Called after all peers have been closed during daemon shutdown. */
export function cleanupWebRtc(): void {
  nativeRtc?.default.cleanup();
  nativeRtc = undefined;
  preloadPromise = undefined;
}

/** Configuration is operator supplied and is sent to paired clients only inside Noise. */
export function parseIceServers(raw?: string): WebRtcIceServer[] {
  if (!raw) return [];
  const value: unknown = JSON.parse(raw);
  if (!Array.isArray(value) || value.length > 8) throw new Error('Invalid WebRTC ICE server configuration');
  return value.map((item: unknown) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('Invalid WebRTC ICE server');
    const entry = item as Record<string, unknown>;
    const urls = typeof entry.urls === 'string' ? [entry.urls] : entry.urls;
    if (!Array.isArray(urls) || urls.length === 0 || urls.length > 8 || urls.some((url) => typeof url !== 'string' || url.length > 512)) {
      throw new Error('Invalid WebRTC ICE server URLs');
    }
    const username = entry.username;
    const credential = entry.credential;
    if ((username !== undefined && (typeof username !== 'string' || username.length > 512)) ||
        (credential !== undefined && (typeof credential !== 'string' || credential.length > 1024))) {
      throw new Error('Invalid WebRTC ICE server credentials');
    }
    const server: WebRtcIceServer = {
      urls: urls as string[],
      ...(typeof username === 'string' ? { username } : {}),
      ...(typeof credential === 'string' ? { credential } : {}),
    };
    nativeIceServers([server]); // Validate before advertising or passing to the native library.
    return server;
  });
}

function splitIceUrls(value: string | undefined, pattern: RegExp, name: string): string[] {
  if (value === undefined) return [];
  const urls = value.split(',').map((entry) => entry.trim()).filter(Boolean);
  for (const url of urls) {
    if (!pattern.test(url)) {
      throw new Error(`Invalid ${name} entry "${url}"`);
    }
  }
  return [...new Set(urls)];
}

/**
 * Parses STUN/TURN configuration from environment variables (`TOKENFLY_STUN_URLS`,
 * `TOKENFLY_TURN_URLS`, `TOKENFLY_TURN_SECRET`, `TOKENFLY_TURN_TTL_SECONDS`).
 */
export function parseIceEnv(env: Record<string, string | undefined>): IceMintingConfig {
  const stunUrls = splitIceUrls(env.TOKENFLY_STUN_URLS, STUN_URL_REGEX, 'TOKENFLY_STUN_URLS');
  const turnUrls = splitIceUrls(env.TOKENFLY_TURN_URLS, TURN_URL_REGEX, 'TOKENFLY_TURN_URLS');
  const turnSecret = env.TOKENFLY_TURN_SECRET?.trim() || undefined;
  const turnUsername = env.TOKENFLY_TURN_USERNAME?.trim() || undefined;
  const turnPassword = env.TOKENFLY_TURN_PASSWORD?.trim() || undefined;
  const staticPair = turnUsername !== undefined && turnPassword !== undefined;
  if (turnSecret !== undefined && (turnUsername !== undefined || turnPassword !== undefined)) {
    throw new Error('Set either TOKENFLY_TURN_SECRET or TOKENFLY_TURN_USERNAME + TOKENFLY_TURN_PASSWORD, not both');
  }
  if (!staticPair && (turnUsername !== undefined || turnPassword !== undefined)) {
    throw new Error('TOKENFLY_TURN_USERNAME and TOKENFLY_TURN_PASSWORD must be configured together');
  }
  if (turnUrls.length > 0 && turnSecret === undefined && !staticPair) {
    throw new Error('TOKENFLY_TURN_URLS requires TOKENFLY_TURN_SECRET or TOKENFLY_TURN_USERNAME + TOKENFLY_TURN_PASSWORD');
  }
  if ((turnSecret !== undefined || staticPair) && turnUrls.length === 0) {
    throw new Error('TOKENFLY_TURN_URLS is required when TURN credentials are configured');
  }
  const ttlRaw = env.TOKENFLY_TURN_TTL_SECONDS?.trim();
  const turnTtlSeconds = ttlRaw ? Number(ttlRaw) : DEFAULT_TURN_TTL_SECONDS;
  if (!Number.isSafeInteger(turnTtlSeconds) || turnTtlSeconds < MIN_TURN_TTL_SECONDS || turnTtlSeconds > MAX_TURN_TTL_SECONDS) {
    throw new Error(`Invalid TOKENFLY_TURN_TTL_SECONDS: expected integer ${MIN_TURN_TTL_SECONDS}..${MAX_TURN_TTL_SECONDS}`);
  }
  return { stunUrls, turnUrls, turnSecret, turnUsername, turnPassword, turnTtlSeconds };
}

/**
 * Mints per-client ICE servers, using coturn REST HMAC-SHA1 shared secret when configured
 * so `TOKENFLY_TURN_SECRET` never leaves the Daemon process.
 */
export function mintIceServers(config: IceMintingConfig, targetId: string, now = Date.now()): WebRtcIceServer[] {
  const servers: WebRtcIceServer[] = [];
  if (config.stunUrls.length > 0) {
    const stun: WebRtcIceServer = { urls: [...config.stunUrls] };
    nativeIceServers([stun]);
    servers.push(stun);
  }
  if (config.turnUrls.length > 0) {
    if (config.turnSecret !== undefined) {
      const expiresAt = Math.floor((now + config.turnTtlSeconds * 1000) / 1000);
      const username = `${expiresAt}:${targetId}`;
      const credential = createHmac('sha1', config.turnSecret).update(username).digest('base64');
      const turn: WebRtcIceServer = { urls: [...config.turnUrls], username, credential };
      nativeIceServers([turn]);
      servers.push(turn);
    } else if (config.turnUsername !== undefined && config.turnPassword !== undefined) {
      const turn: WebRtcIceServer = {
        urls: [...config.turnUrls],
        username: config.turnUsername,
        credential: config.turnPassword,
      };
      nativeIceServers([turn]);
      servers.push(turn);
    }
  }
  return servers;
}

/** libdatachannel uses structured TURN configuration instead of browser-style credentials. */
export function nativeIceServers(servers: WebRtcIceServer[]): Array<string | IceServer> {
  return servers.flatMap((server) => server.urls.map((url) => {
    const match = /^(stun|turn|turns):(\[[0-9a-f:]+\]|[a-z0-9.-]+)(?::(\d{1,5}))?(?:\?transport=(udp|tcp))?$/i.exec(url);
    if (!match) throw new Error('Unsupported WebRTC ICE server URL');
    const [, schemeRaw, hostRaw, portRaw, transportRaw] = match;
    const scheme = schemeRaw.toLowerCase();
    const transport = transportRaw?.toLowerCase();
    const port = portRaw ? Number(portRaw) : scheme === 'turns' ? 5349 : 3478;
    if (port < 1 || port > 65535 || (scheme === 'stun' && transport)) throw new Error('Invalid WebRTC ICE server URL');
    const hostname = hostRaw.startsWith('[') ? hostRaw.slice(1, -1) : hostRaw;
    if (scheme === 'stun') return `stun:${hostRaw}:${port}`;
    if (!server.username || !server.credential) throw new Error('TURN requires a username and credential');
    if (scheme === 'turns' && transport === 'udp') throw new Error('TURN over TLS requires TCP');
    return {
      hostname,
      port,
      username: server.username,
      password: server.credential,
      relayType: scheme === 'turns' ? 'TurnTls' : transport === 'tcp' ? 'TurnTcp' : 'TurnUdp',
    } satisfies IceServer;
  }));
}

export function validateSdp(sdp: unknown): asserts sdp is string {
  if (typeof sdp !== 'string' || !sdp.startsWith('v=0') || Buffer.byteLength(sdp, 'utf8') > MAX_SIGNAL_BYTES || !sdp.includes('m=application')) {
    throw new Error('Invalid WebRTC session description');
  }
}

/** One ordered, reliable DataChannel; its bytes are still Noise records. */
export class WebRtcAcceptor {
  private channel: DataChannel | null = null;
  private closed = false;
  private readonly peer: PeerConnection;
  private readonly onFrame: (frame: Buffer) => void;
  private readonly onClose: () => void;
  private readonly onLocalCandidate?: (candidate: string, mid: string) => void;
  private cancelGathering?: () => void;
  private disconnectedTimer?: NodeJS.Timeout;
  private openTimer?: NodeJS.Timeout;

  private constructor(
    peer: PeerConnection,
    onFrame: (frame: Buffer) => void,
    onClose: () => void,
    onLocalCandidate?: (candidate: string, mid: string) => void,
  ) {
    this.peer = peer;
    this.onFrame = onFrame;
    this.onClose = onClose;
    this.onLocalCandidate = onLocalCandidate;
    if (onLocalCandidate) {
      peer.onLocalCandidate((candidate, mid) => {
        if (this.closed || !candidate) return;
        try { this.onLocalCandidate?.(candidate, mid || '0'); } catch { /* ignore */ }
      });
    }
    peer.onDataChannel((channel) => {
      if (this.closed || this.channel || channel.getLabel() !== CHANNEL_LABEL) {
        channel.close();
        return;
      }
      this.channel = channel;
      if (this.openTimer) {
        clearTimeout(this.openTimer);
        this.openTimer = undefined;
      }
      channel.onMessage((message) => {
        if (typeof message === 'string') { this.close(); return; }
        const frame = Buffer.isBuffer(message) ? message : Buffer.from(message);
        if (frame.length === 0 || frame.length > MAX_RECORD_BYTES) { this.close(); return; }
        this.onFrame(frame);
      });
      channel.onClosed(() => this.close());
      channel.onError(() => this.close());
    });
    peer.onStateChange((state) => {
      if (this.closed) return;
      if (state === 'connected') {
        if (this.disconnectedTimer) {
          clearTimeout(this.disconnectedTimer);
          this.disconnectedTimer = undefined;
        }
      } else if (state === 'disconnected') {
        if (!this.disconnectedTimer) {
          this.disconnectedTimer = setTimeout(() => {
            this.disconnectedTimer = undefined;
            if (!this.closed) this.close();
          }, DISCONNECTED_GRACE_MS);
          this.disconnectedTimer.unref();
        }
      } else if (state === 'failed' || state === 'closed') {
        this.close();
      }
    });
  }

  private armOpenTimeout(): void {
    if (this.openTimer || this.channel || this.closed) return;
    this.openTimer = setTimeout(() => {
      this.openTimer = undefined;
      if (!this.closed && !this.channel) this.close();
    }, CHANNEL_OPEN_TIMEOUT_MS);
    this.openTimer.unref();
  }

  static async create(
    iceServers: WebRtcIceServer[],
    onFrame: (frame: Buffer) => void,
    onClose: () => void,
    onLocalCandidate?: (candidate: string, mid: string) => void,
  ): Promise<WebRtcAcceptor> {
    nativeRtc ??= await import('node-datachannel');
    const connection = new nativeRtc.default.PeerConnection('tokenfly', { iceServers: nativeIceServers(iceServers), maxMessageSize: 64 * 1024 });
    return new WebRtcAcceptor(connection, onFrame, onClose, onLocalCandidate);
  }

  async accept(offer: string, timeoutMs = 15_000): Promise<string> {
    validateSdp(offer);
    if (this.closed) throw new Error('WebRTC peer is closed');
    this.armOpenTimeout();
    try {
      return await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('WebRTC ICE gathering timed out')), timeoutMs);
        timer.unref();
        this.cancelGathering = () => { clearTimeout(timer); reject(new Error('WebRTC peer closed')); };
        this.peer.onGatheringStateChange((state) => {
          if (state !== 'complete') return;
          clearTimeout(timer);
          const sdp = this.peer.localDescription()?.sdp;
          try { validateSdp(sdp); resolve(sdp); } catch (error) { reject(error); }
        });
        try { this.peer.setRemoteDescription(offer, 'offer'); } catch (error) { clearTimeout(timer); reject(error); }
      });
    } catch (error) {
      this.close();
      throw error;
    } finally {
      this.cancelGathering = undefined;
    }
  }

  /** Trickle ICE accept: returns Answer SDP immediately while streaming local candidates via onLocalCandidate. */
  async acceptTrickle(offer: string, timeoutMs = 5_000): Promise<string> {
    validateSdp(offer);
    if (this.closed) throw new Error('WebRTC peer is closed');
    this.armOpenTimeout();
    try {
      return await new Promise<string>((resolve, reject) => {
        let settled = false;
        const done = (fn: () => void) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          fn();
        };
        const timer = setTimeout(() => done(() => reject(new Error('WebRTC local answer timed out'))), timeoutMs);
        timer.unref();
        this.cancelGathering = () => done(() => reject(new Error('WebRTC peer closed')));
        this.peer.onLocalDescription((sdp, type) => {
          if (type !== 'answer') return;
          done(() => {
            try { validateSdp(sdp); resolve(sdp); } catch (error) { reject(error); }
          });
        });
        try {
          this.peer.setRemoteDescription(offer, 'offer');
          const immediate = this.peer.localDescription()?.sdp;
          if (immediate && immediate.startsWith('v=0')) {
            done(() => {
              try { validateSdp(immediate); resolve(immediate); } catch (error) { reject(error); }
            });
          }
        } catch (error) {
          done(() => reject(error));
        }
      });
    } catch (error) {
      this.close();
      throw error;
    } finally {
      this.cancelGathering = undefined;
    }
  }

  addRemoteCandidate(candidate: string, mid = '0'): void {
    if (this.closed || !candidate.trim()) return;
    try {
      this.peer.addRemoteCandidate(candidate, mid || '0');
    } catch {
      // Ignore late or malformed trickle candidates without tearing down an active negotiation.
    }
  }

  isOpen(): boolean { return !this.closed && this.channel?.isOpen() === true; }

  send(frame: Uint8Array): void {
    if (!this.isOpen() || !this.channel || frame.byteLength > MAX_RECORD_BYTES || this.channel.bufferedAmount() > MAX_BUFFERED_BYTES) {
      throw new Error('WebRTC DataChannel is unavailable');
    }
    if (!this.channel.sendMessageBinary(frame)) throw new Error('WebRTC DataChannel send failed');
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.disconnectedTimer) {
      clearTimeout(this.disconnectedTimer);
      this.disconnectedTimer = undefined;
    }
    if (this.openTimer) {
      clearTimeout(this.openTimer);
      this.openTimer = undefined;
    }
    this.cancelGathering?.();
    this.cancelGathering = undefined;
    this.channel?.close();
    this.channel = null;
    this.peer.close();
    this.onClose();
  }
}
