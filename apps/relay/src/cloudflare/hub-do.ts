import {
  HEX_16,
  bytesToHex,
  hexToBytes,
  randomHex,
  sha256Hex,
  type RelayRole,
} from '../core/crypto.ts';
import {
  ChallengeCapacityError,
} from '../core/ice.ts';
import {
  DROPPED_ROOM_TTL_MS,
  MAX_DROPPED_ROOMS,
  MAX_MULTIPLEX_CONTROL_BYTES,
  MAX_MULTIPLEX_ROOMS,
  MAX_PAIRING_GRANTS,
  MAX_RATE_BUCKETS,
  MAX_RELAY_FRAME_BYTES,
  MAX_USED_NONCES,
  MULTIPLEX_ROOM_ID_BYTES,
  USED_NONCE_TTL_MS,
  type ChallengeInput,
  type ChallengeRecord,
  type RelayHubControl,
  type RelayPresenceSnapshot,
} from '../core/hub-client.ts';
import {
  createCfUpgradeResponse,
  createCfWebSocketPair,
  type CfWebSocket,
  type DurableObjectState,
  type DurableObjectStub,
  type RelayWorkerEnv,
  type SqlStorage,
} from './types.ts';

type RoomAttachment = {
  kind: 'room';
  endpointId: string;
  accountId?: string;
  roomId: string;
  role: RelayRole;
  supportsReconnected?: boolean;
};

type MultiplexAttachment = {
  kind: 'multiplex';
  endpointId: string;
  accountId?: string;
  joinedRooms: string[];
  supportsReconnected?: boolean;
};

type SocketAttachment = RoomAttachment | MultiplexAttachment;

type RoomParticipant = {
  socket: CfWebSocket;
  endpointId: string;
  accountId?: string;
  multiplexed: boolean;
  supportsReconnected?: boolean;
};

const NONCE_PRUNE_INTERVAL_MS = 15_000;
const NONCE_PRUNE_OP_THRESHOLD = 64;
const RATE_LIMIT_NOTICE_INTERVAL_MS = 2_000;

type Room = Partial<Record<RelayRole, RoomParticipant>>;

type PairingGrantRecord = {
  wallStart: number;
  wallDeadline: number;
  accountId?: string;
};

const CHALLENGE_PREFIX = 'ch:';
const PAIRING_PREFIX = 'pg:';
const NONCE_PREFIX = 'nn:';
const HUB_INTERNAL_ORIGIN = 'https://relay-hub.internal';

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : fallback;
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

function safeClose(ws: CfWebSocket, code: number, reason: string): void {
  try {
    ws.close(code, reason);
  } catch {
    // Socket may already be closed.
  }
}

/**
 * Cloudflare Durable Object hosting TokenFly's real-time WebSocket relay hub
 * using the WebSocket Hibernation API (`ctx.acceptWebSocket` + attachments)
 * and SQLite-backed Durable Object storage (`ctx.storage.sql`) for durable
 * anti-replay nonces, challenges, and pairing grants across hibernation/eviction.
 */
export class RelayHubDO {
  private readonly ctx: DurableObjectState;
  private readonly sql?: SqlStorage;
  private readonly maxClients: number;
  private readonly maxFramesPer10s: number;
  private readonly challengeTtlMs: number;
  private readonly maxChallenges = 1_000;
  private readonly maxReplayNonces = MAX_USED_NONCES;

  private hydrated = false;
  private readonly rooms = new Map<string, Room>();
  private readonly clients = new Map<CfWebSocket, SocketAttachment>();
  private readonly droppedRooms = new Map<string, number>();
  private readonly rateBuckets = new Map<string, { count: number; until: number }>();
  private readonly recentNonces = new Map<string, number>();
  private lastNoncePruneMs = 0;
  private nonceOpsSincePrune = 0;
  private approxNonceCount = -1;
  private readonly frameCounters = new WeakMap<CfWebSocket, { count: number; window: number }>();
  private readonly roomFrameCounters = new WeakMap<CfWebSocket, Map<string, { count: number; window: number; lastNoticeMs: number }>>();
  private readonly controlCounters = new WeakMap<CfWebSocket, { count: number; window: number }>();

  constructor(ctx: DurableObjectState, env: RelayWorkerEnv) {
    this.ctx = ctx;
    this.sql = ctx.storage.sql;
    this.maxClients = parsePositiveInt(env.TOKENFLY_RELAY_MAX_CLIENTS, 500);
    this.maxFramesPer10s = parsePositiveInt(env.TOKENFLY_RELAY_MAX_FRAMES_PER_10S, 240);
    this.challengeTtlMs = parsePositiveInt(env.TOKENFLY_RELAY_CHALLENGE_TTL_MS, 30_000);

    if (this.sql) {
      this.sql.exec(`
        CREATE TABLE IF NOT EXISTS used_nonces (
          cache_key TEXT PRIMARY KEY,
          expires_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_used_nonces_exp ON used_nonces(expires_at);

        CREATE TABLE IF NOT EXISTS challenges (
          id TEXT PRIMARY KEY,
          endpoint_id TEXT NOT NULL,
          payload TEXT NOT NULL,
          expires_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_challenges_exp ON challenges(expires_at);
        CREATE INDEX IF NOT EXISTS idx_challenges_ep ON challenges(endpoint_id);

        CREATE TABLE IF NOT EXISTS pairing_grants (
          grant_hash TEXT PRIMARY KEY,
          account_id TEXT,
          wall_start INTEGER NOT NULL,
          wall_deadline INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_pairing_grants_exp ON pairing_grants(wall_deadline);

        CREATE TABLE IF NOT EXISTS login_rate_limits (
          bucket_key TEXT PRIMARY KEY,
          count INTEGER NOT NULL,
          until INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_login_rate_limits_until ON login_rate_limits(until);
      `);
    }
  }

  private ensureHydrated(): void {
    if (this.hydrated) return;
    this.hydrated = true;
    this.rooms.clear();
    this.clients.clear();

    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() as SocketAttachment | null | undefined;
      if (!att || typeof att !== 'object') continue;
      if (att.kind === 'room') {
        this.clients.set(ws, att);
        const room = this.rooms.get(att.roomId) ?? {};
        room[att.role] = { socket: ws, endpointId: att.endpointId, ...(att.accountId ? { accountId: att.accountId } : {}), multiplexed: false, ...(att.supportsReconnected ? { supportsReconnected: true } : {}) };
        this.rooms.set(att.roomId, room);
      } else if (att.kind === 'multiplex') {
        const joined = Array.isArray(att.joinedRooms) ? att.joinedRooms : [];
        const normalized: MultiplexAttachment = {
          kind: 'multiplex',
          endpointId: att.endpointId,
          ...(att.accountId ? { accountId: att.accountId } : {}),
          joinedRooms: joined,
          ...(att.supportsReconnected ? { supportsReconnected: true } : {}),
        };
        this.clients.set(ws, normalized);
        for (const roomId of joined) {
          const room = this.rooms.get(roomId) ?? {};
          room.a = { socket: ws, endpointId: att.endpointId, ...(att.accountId ? { accountId: att.accountId } : {}), multiplexed: true, ...(att.supportsReconnected ? { supportsReconnected: true } : {}) };
          this.rooms.set(roomId, room);
        }
      }
    }
  }

  private allowRate(bucketKey: string, limitPerMin: number): boolean {
    const now = Date.now();
    if (this.sql && (bucketKey.startsWith('login:') || bucketKey.startsWith('login-user:'))) {
      this.sql.exec('DELETE FROM login_rate_limits WHERE until <= ? OR until > ?', now, now + 60_000);
      const rows = this.sql.exec<{ count: number; until: number }>(
        'SELECT count, until FROM login_rate_limits WHERE bucket_key = ?',
        bucketKey,
      ).toArray();
      const row = rows[0];
      if (row) {
        const nextCount = Number(row.count) + 1;
        this.sql.exec('UPDATE login_rate_limits SET count = ? WHERE bucket_key = ?', nextCount, bucketKey);
        return nextCount <= limitPerMin;
      }
      const cnt = Number(this.sql.exec<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM login_rate_limits').one().cnt ?? 0);
      if (cnt >= MAX_RATE_BUCKETS) {
        this.sql.exec(
          'DELETE FROM login_rate_limits WHERE bucket_key IN (SELECT bucket_key FROM login_rate_limits ORDER BY until ASC LIMIT 1)',
        );
      }
      this.sql.exec(
        'INSERT INTO login_rate_limits(bucket_key, count, until) VALUES (?, 1, ?)',
        bucketKey,
        now + 60_000,
      );
      return 1 <= limitPerMin;
    }
    for (const [k, v] of this.rateBuckets) {
      if (now < v.until - 60_000 || now >= v.until) this.rateBuckets.delete(k);
    }
    let entry = this.rateBuckets.get(bucketKey);
    if (!entry) {
      while (this.rateBuckets.size >= MAX_RATE_BUCKETS) {
        const oldest = this.rateBuckets.keys().next().value;
        if (!oldest) break;
        this.rateBuckets.delete(oldest);
      }
      entry = { count: 0, until: now + 60_000 };
      this.rateBuckets.set(bucketKey, entry);
    } else {
      // Refresh insertion order for LRU eviction.
      this.rateBuckets.delete(bucketKey);
      this.rateBuckets.set(bucketKey, entry);
    }
    return ++entry.count <= limitPerMin;
  }

  private recordDroppedRoom(roomId: string): void {
    const now = Date.now();
    for (const [id, until] of this.droppedRooms) {
      if (now < until - DROPPED_ROOM_TTL_MS || now >= until) this.droppedRooms.delete(id);
    }
    while (this.droppedRooms.size >= MAX_DROPPED_ROOMS) {
      const oldest = this.droppedRooms.keys().next().value;
      if (!oldest) break;
      this.droppedRooms.delete(oldest);
    }
    this.droppedRooms.set(roomId, now + DROPPED_ROOM_TTL_MS);
  }

  private isDroppedRoom(roomId: string): boolean {
    const until = this.droppedRooms.get(roomId);
    if (until === undefined) return false;
    const now = Date.now();
    if (now < until - DROPPED_ROOM_TTL_MS || now >= until) {
      this.droppedRooms.delete(roomId);
      return false;
    }
    return true;
  }

  private rememberNonce(cacheKey: string, expiresAt: number): void {
    if (this.recentNonces.size >= this.maxReplayNonces) {
      const oldest = this.recentNonces.keys().next().value;
      if (oldest !== undefined) this.recentNonces.delete(oldest);
    }
    this.recentNonces.set(cacheKey, expiresAt);
  }

  private pruneSqlNonces(now: number): void {
    if (!this.sql) return;
    this.sql.exec('DELETE FROM used_nonces WHERE expires_at <= ?', now);
    this.approxNonceCount = Number(
      this.sql.exec<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM used_nonces').one().cnt ?? 0,
    );
    for (const [k, exp] of this.recentNonces) {
      if (exp <= now) this.recentNonces.delete(k);
    }
    this.lastNoncePruneMs = now;
    this.nonceOpsSincePrune = 0;
  }

  private async consumeReplayNonce(endpointId: string, nonce: string): Promise<boolean> {
    const now = Date.now();
    const cacheKey = `${endpointId}:${nonce}`;
    const expiresAt = now + USED_NONCE_TTL_MS;

    const memExp = this.recentNonces.get(cacheKey);
    if (memExp !== undefined) {
      if (memExp > now) return false;
      this.recentNonces.delete(cacheKey);
    }

    if (this.sql) {
      this.nonceOpsSincePrune += 1;
      if (
        this.approxNonceCount < 0 ||
        this.approxNonceCount >= this.maxReplayNonces ||
        this.nonceOpsSincePrune >= NONCE_PRUNE_OP_THRESHOLD ||
        now - this.lastNoncePruneMs >= NONCE_PRUNE_INTERVAL_MS ||
        now < this.lastNoncePruneMs
      ) {
        this.pruneSqlNonces(now);
      }
      const rows = this.sql.exec<{ expires_at: number }>(
        'SELECT expires_at FROM used_nonces WHERE cache_key = ?',
        cacheKey,
      ).toArray();
      const existingExp = rows[0] ? Number(rows[0].expires_at) : 0;
      if (existingExp > now) {
        this.rememberNonce(cacheKey, existingExp);
        return false;
      }
      if (rows.length === 0 && this.approxNonceCount >= this.maxReplayNonces) return false;
      this.sql.exec('INSERT OR REPLACE INTO used_nonces(cache_key, expires_at) VALUES (?, ?)', cacheKey, expiresAt);
      if (rows.length === 0) this.approxNonceCount += 1;
      this.rememberNonce(cacheKey, expiresAt);
      return true;
    }

    // Fallback for KV-only mock storage in tests without ctx.storage.sql
    const existing = await this.ctx.storage.get<number>(`${NONCE_PREFIX}${cacheKey}`);
    if (existing !== undefined && existing > now) {
      this.rememberNonce(cacheKey, existing);
      return false;
    }
    await this.ctx.storage.put(`${NONCE_PREFIX}${cacheKey}`, expiresAt);
    this.rememberNonce(cacheKey, expiresAt);
    return true;
  }

  private async issueChallengeRecord(input: ChallengeInput): Promise<{ id: string; nonce: string; expiresInMs: number } | null> {
    const now = Date.now();
    const id = randomHex(16);
    const nonce = randomHex(32);
    const wallDeadline = now + this.challengeTtlMs;
    const record: ChallengeRecord = {
      ...input,
      id,
      nonce,
      wallDeadline,
    };

    if (this.sql) {
      this.sql.exec('DELETE FROM challenges WHERE expires_at <= ?', now);
      const cnt = Number(
        this.sql.exec<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM challenges').one().cnt ?? 0,
      );
      if (cnt >= this.maxChallenges) return null;
      this.sql.exec(
        'INSERT INTO challenges(id, endpoint_id, payload, expires_at) VALUES (?, ?, ?, ?)',
        id,
        input.endpointId,
        JSON.stringify(record),
        wallDeadline,
      );
      return { id, nonce, expiresInMs: this.challengeTtlMs };
    }

    const existing = await this.ctx.storage.list<ChallengeRecord>({ prefix: CHALLENGE_PREFIX });
    const expiredKeys: string[] = [];
    let activeCount = 0;
    for (const [key, entry] of existing) {
      if (now >= entry.wallDeadline) expiredKeys.push(key);
      else activeCount += 1;
    }
    if (expiredKeys.length > 0) await this.ctx.storage.delete(expiredKeys);
    if (activeCount >= this.maxChallenges) return null;
    await this.ctx.storage.put(`${CHALLENGE_PREFIX}${id}`, record);
    return { id, nonce, expiresInMs: this.challengeTtlMs };
  }

  private async takeChallengeRecord(id: string): Promise<ChallengeRecord | null> {
    const now = Date.now();
    if (this.sql) {
      const rows = this.sql.exec<{ payload: string; expires_at: number }>(
        'SELECT payload, expires_at FROM challenges WHERE id = ?',
        id,
      ).toArray();
      this.sql.exec('DELETE FROM challenges WHERE id = ?', id);
      const row = rows[0];
      if (!row || Number(row.expires_at) <= now) return null;
      return JSON.parse(row.payload) as ChallengeRecord;
    }

    const key = `${CHALLENGE_PREFIX}${id}`;
    const record = await this.ctx.storage.get<ChallengeRecord>(key);
    await this.ctx.storage.delete(key);
    if (!record || now >= record.wallDeadline) return null;
    return record;
  }

  private async createPairingGrantRecord(ttlMs: number, accountId?: string): Promise<{ pairingToken: string; expiresInMs: number } | null> {
    const now = Date.now();
    const wallDeadline = now + ttlMs;
    const pairingToken = randomHex(16);
    const grantHash = await sha256Hex(pairingToken);

    if (this.sql) {
      this.sql.exec('DELETE FROM pairing_grants WHERE wall_deadline <= ?', now);
      const cnt = Number(
        this.sql.exec<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM pairing_grants').one().cnt ?? 0,
      );
      if (cnt >= MAX_PAIRING_GRANTS) return null;
      this.sql.exec(
        'INSERT INTO pairing_grants(grant_hash, account_id, wall_start, wall_deadline) VALUES (?, ?, ?, ?)',
        grantHash,
        accountId ?? null,
        now,
        wallDeadline,
      );
      return { pairingToken, expiresInMs: ttlMs };
    }

    const existing = await this.ctx.storage.list<PairingGrantRecord>({ prefix: PAIRING_PREFIX });
    const expiredKeys: string[] = [];
    let activeCount = 0;
    for (const [k, grant] of existing) {
      if (now < grant.wallStart || now >= grant.wallDeadline) expiredKeys.push(k);
      else activeCount += 1;
    }
    if (expiredKeys.length > 0) await this.ctx.storage.delete(expiredKeys);
    if (activeCount >= MAX_PAIRING_GRANTS) return null;
    const grant: PairingGrantRecord = {
      wallStart: now,
      wallDeadline,
      ...(accountId ? { accountId } : {}),
    };
    await this.ctx.storage.put(`${PAIRING_PREFIX}${grantHash}`, grant);
    return { pairingToken, expiresInMs: ttlMs };
  }

  private async getValidPairingGrant(grantHash: string): Promise<{ grantHash: string; accountId?: string } | null> {
    const now = Date.now();
    if (this.sql) {
      const rows = this.sql.exec<{ account_id: string | null; wall_start: number; wall_deadline: number }>(
        'SELECT account_id, wall_start, wall_deadline FROM pairing_grants WHERE grant_hash = ?',
        grantHash,
      ).toArray();
      const row = rows[0];
      if (!row) return null;
      if (now < Number(row.wall_start) || now >= Number(row.wall_deadline)) {
        this.sql.exec('DELETE FROM pairing_grants WHERE grant_hash = ?', grantHash);
        return null;
      }
      return { grantHash, ...(row.account_id ? { accountId: row.account_id } : {}) };
    }

    const key = `${PAIRING_PREFIX}${grantHash}`;
    const grant = await this.ctx.storage.get<PairingGrantRecord>(key);
    if (!grant || now < grant.wallStart || now >= grant.wallDeadline) {
      if (grant) await this.ctx.storage.delete(key);
      return null;
    }
    return { grantHash, ...(grant.accountId ? { accountId: grant.accountId } : {}) };
  }

  private async consumePairingGrantRecord(grantHash: string): Promise<boolean> {
    const now = Date.now();
    if (this.sql) {
      const rows = this.sql.exec<{ wall_start: number; wall_deadline: number }>(
        'SELECT wall_start, wall_deadline FROM pairing_grants WHERE grant_hash = ?',
        grantHash,
      ).toArray();
      this.sql.exec('DELETE FROM pairing_grants WHERE grant_hash = ?', grantHash);
      const row = rows[0];
      return Boolean(row && now >= Number(row.wall_start) && now < Number(row.wall_deadline));
    }

    const key = `${PAIRING_PREFIX}${grantHash}`;
    const grant = await this.ctx.storage.get<PairingGrantRecord>(key);
    await this.ctx.storage.delete(key);
    return Boolean(grant && now >= grant.wallStart && now < grant.wallDeadline);
  }

  private async deleteEndpointChallenges(endpointId: string): Promise<void> {
    if (this.sql) {
      this.sql.exec('DELETE FROM challenges WHERE endpoint_id = ?', endpointId);
      return;
    }
    const storedChallenges = await this.ctx.storage.list<ChallengeRecord>({ prefix: CHALLENGE_PREFIX });
    const keysToDelete: string[] = [];
    for (const [k, ch] of storedChallenges) {
      if (ch.endpointId === endpointId) keysToDelete.push(k);
    }
    if (keysToDelete.length > 0) await this.ctx.storage.delete(keysToDelete);
  }

  private notifyParticipant(
    participant: RoomParticipant,
    roomId: string,
    type: 'peer-online' | 'peer-offline' | 'peer-unavailable' | 'peer-reconnected' | 'rate-limited',
  ): void {
    const message = participant.multiplexed ? JSON.stringify({ type, roomId }) : JSON.stringify({ type });
    try {
      participant.socket.send(message);
    } catch {
      safeClose(participant.socket, 1011, 'Send failed');
      this.detachSocket(participant.socket);
    }
  }

  private notifyPeerPresenceAfterTakeover(peer: RoomParticipant, roomId: string, superseded: boolean): void {
    if (superseded && peer.supportsReconnected) {
      this.notifyParticipant(peer, roomId, 'peer-reconnected');
      return;
    }
    if (superseded) this.notifyParticipant(peer, roomId, 'peer-offline');
    this.notifyParticipant(peer, roomId, 'peer-online');
  }

  /**
   * Forwards binary payload to `participant`.
   * If `send()` throws, closes and detaches the broken destination socket (which
   * already notifies the peer with a single `peer-offline`). Callers must NOT
   * emit a second `peer-offline` or close the healthy sender.
   */
  private forwardBinaryToParticipant(
    participant: RoomParticipant,
    roomId: string,
    payload: Uint8Array,
  ): boolean {
    try {
      if (participant.multiplexed) {
        const prefix = hexToBytes(roomId);
        const combined = new Uint8Array(MULTIPLEX_ROOM_ID_BYTES + payload.byteLength);
        combined.set(prefix, 0);
        combined.set(payload, MULTIPLEX_ROOM_ID_BYTES);
        participant.socket.send(combined);
      } else {
        participant.socket.send(payload);
      }
      return true;
    } catch {
      safeClose(participant.socket, 1011, 'Send failed');
      this.detachSocket(participant.socket);
      return false;
    }
  }

  private supersedeSocket(ws: CfWebSocket, roomId?: string): void {
    // When migrating a multiplex socket room-by-room, release only the superseded room
    // and close the old socket once it owns no remaining rooms.
    if (roomId) {
      const att = this.clients.get(ws);
      if (att?.kind === 'multiplex') {
        const remaining = att.joinedRooms.filter((id) => id !== roomId);
        att.joinedRooms = remaining;
        ws.serializeAttachment(att);
        if (remaining.length > 0) return;
      }
    }
    // The new owner is already installed. Detach only rooms still owned by the old socket.
    this.detachSocket(ws);
    safeClose(ws, 1000, 'Superseded');
  }

  private detachSocket(ws: CfWebSocket): void {
    const att = this.clients.get(ws);
    if (!att) return;
    this.clients.delete(ws);

    if (att.kind === 'room') {
      const activeRoom = this.rooms.get(att.roomId);
      if (activeRoom?.[att.role]?.socket === ws) {
        delete activeRoom[att.role];
        const otherRole: RelayRole = att.role === 'a' ? 'b' : 'a';
        const destination = activeRoom[otherRole];
        if (destination) this.notifyParticipant(destination, att.roomId, 'peer-offline');
        if (!activeRoom.a && !activeRoom.b) {
          this.rooms.delete(att.roomId);
          this.recordDroppedRoom(att.roomId);
        }
      }
      return;
    }

    for (const roomId of att.joinedRooms) {
      const room = this.rooms.get(roomId);
      if (room?.a?.socket === ws) {
        delete room.a;
        if (room.b) this.notifyParticipant(room.b, roomId, 'peer-offline');
        if (!room.a && !room.b) {
          this.rooms.delete(roomId);
          this.recordDroppedRoom(roomId);
        }
      }
    }
    att.joinedRooms = [];
  }

  async fetch(request: Request): Promise<Response> {
    this.ensureHydrated();
    const url = new URL(request.url);

    // WebSocket upgrade routes forwarded from the Worker entry point after signature verification.
    // Rate-limit and replay-nonce checks run inline here to collapse 3 DO RPCs into 1 RTT.
    if (url.pathname === '/_ws/multiplex' || url.pathname === '/_ws/room') {
      const rateKey = url.searchParams.get('rateKey');
      if (rateKey) {
        const rateLimit = parsePositiveInt(url.searchParams.get('rateLimit') ?? undefined, 60);
        if (!this.allowRate(rateKey, rateLimit)) {
          return new Response('Too Many Requests', { status: 429 });
        }
      }
      const endpointId = url.searchParams.get('endpointId') ?? '';
      if (!HEX_16.test(endpointId)) return new Response('Bad Request', { status: 400 });
      const nonce = url.searchParams.get('nonce');
      if (nonce) {
        if (!HEX_16.test(nonce) || !(await this.consumeReplayNonce(endpointId, nonce))) {
          return new Response('Unauthorized', { status: 401 });
        }
      }
      const rawAccountId = url.searchParams.get('accountId') ?? '';
      const accountId = HEX_16.test(rawAccountId) ? rawAccountId : undefined;
      const featuresRaw = url.searchParams.get('features') ?? '';
      const supportsReconnected = featuresRaw.split(',').includes('reconnected');

      if (url.pathname === '/_ws/multiplex') {
        if (this.clients.size >= this.maxClients) return new Response('Service Unavailable', { status: 503 });

        const [clientWs, serverWs] = createCfWebSocketPair();
        const attachment: MultiplexAttachment = {
          kind: 'multiplex',
          endpointId,
          ...(accountId ? { accountId } : {}),
          joinedRooms: [],
          ...(supportsReconnected ? { supportsReconnected: true } : {}),
        };
        this.ctx.acceptWebSocket(serverWs, [`ep:${endpointId}`]);
        serverWs.serializeAttachment(attachment);
        this.clients.set(serverWs, attachment);
        return createCfUpgradeResponse(clientWs, { 'x-tokenfly-features': 'join-batch,peer-reconnected' });
      }

      const roomId = url.searchParams.get('roomId') ?? '';
      const roleParam = url.searchParams.get('role');
      if (!HEX_16.test(roomId) || (roleParam !== 'a' && roleParam !== 'b')) {
        return new Response('Bad Request', { status: 400 });
      }
      const role: RelayRole = roleParam;
      const otherRole: RelayRole = role === 'a' ? 'b' : 'a';
      const currentRoom = this.rooms.get(roomId) ?? {};
      const superseded = currentRoom[role];
      if ((superseded && superseded.endpointId !== endpointId) || currentRoom[otherRole]?.endpointId === endpointId) {
        return new Response('Conflict', { status: 409 });
      }
      if (currentRoom[otherRole] && (currentRoom[otherRole]!.accountId ?? '') !== (accountId ?? '')) {
        return new Response('Forbidden', { status: 403 });
      }
      if (this.clients.size >= this.maxClients && !superseded) {
        return new Response('Service Unavailable', { status: 503 });
      }

      const [clientWs, serverWs] = createCfWebSocketPair();
      const attachment: RoomAttachment = {
        kind: 'room',
        endpointId,
        ...(accountId ? { accountId } : {}),
        roomId,
        role,
        ...(supportsReconnected ? { supportsReconnected: true } : {}),
      };
      this.ctx.acceptWebSocket(serverWs, [`ep:${endpointId}`, `room:${roomId}`]);
      serverWs.serializeAttachment(attachment);

      this.clients.set(serverWs, attachment);
      this.droppedRooms.delete(roomId);
      const selfParticipant: RoomParticipant = {
        socket: serverWs,
        endpointId,
        ...(accountId ? { accountId } : {}),
        multiplexed: false,
        ...(supportsReconnected ? { supportsReconnected: true } : {}),
      };
      currentRoom[role] = selfParticipant;
      this.rooms.set(roomId, currentRoom);

      if (superseded && superseded.socket !== serverWs) {
        this.supersedeSocket(superseded.socket);
      }

      const peer = currentRoom[otherRole];
      if (peer) {
        this.notifyPeerPresenceAfterTakeover(peer, roomId, Boolean(superseded));
        this.notifyParticipant(selfParticipant, roomId, 'peer-online');
      }
      return createCfUpgradeResponse(clientWs);
    }

    // Internal control-plane RPC routes.
    if (request.method === 'GET' && url.pathname === '/_internal/presence') {
      const online = new Set<string>();
      for (const att of this.clients.values()) {
        online.add(att.endpointId);
      }
      const snapshot: RelayPresenceSnapshot = {
        onlineEndpoints: [...online],
        activeRooms: this.rooms.size,
      };
      return json(200, snapshot);
    }

    if (request.method !== 'POST') return json(404, { error: 'Not found' });
    const body = (await request.json()) as Record<string, unknown>;

    if (url.pathname === '/_internal/rate') {
      const allowed = this.allowRate(String(body.bucketKey ?? ''), Number(body.limitPerMin ?? 240));
      return json(200, { allowed });
    }

    if (url.pathname === '/_internal/replay-nonce') {
      const ok = await this.consumeReplayNonce(String(body.endpointId ?? ''), String(body.nonce ?? ''));
      return json(200, { ok });
    }

    if (url.pathname === '/_internal/terminate') {
      const endpointId = String(body.endpointId ?? '');
      if (HEX_16.test(endpointId)) {
        await this.deleteEndpointChallenges(endpointId);
        const targets: CfWebSocket[] = [];
        for (const [ws, att] of this.clients) {
          if (att.endpointId === endpointId) targets.push(ws);
        }
        for (const ws of targets) {
          safeClose(ws, 1008, 'Revoked');
          this.detachSocket(ws);
        }
      }
      return json(200, { ok: true });
    }

    if (url.pathname === '/_internal/challenges/issue') {
      const issued = await this.issueChallengeRecord(body.input as ChallengeInput);
      if (!issued) return json(503, { error: 'Challenge capacity reached' });
      return json(200, issued);
    }

    if (url.pathname === '/_internal/challenges/take') {
      const challenge = await this.takeChallengeRecord(String(body.id ?? ''));
      return json(200, { challenge });
    }

    if (url.pathname === '/_internal/pairing-grants/create') {
      const ttlMs = Number(body.ttlMs);
      const accountId = typeof body.accountId === 'string' ? body.accountId : undefined;
      const created = await this.createPairingGrantRecord(ttlMs, accountId);
      if (!created) return json(503, { error: 'Pairing enrollment capacity reached' });
      return json(200, created);
    }

    if (url.pathname === '/_internal/pairing-grants/validate') {
      const rawToken = String(body.rawToken ?? '');
      const grantHash = await sha256Hex(rawToken);
      const grant = await this.getValidPairingGrant(grantHash);
      return json(200, { grant });
    }

    if (url.pathname === '/_internal/pairing-grants/check') {
      const grantHash = String(body.grantHash ?? '');
      const grant = await this.getValidPairingGrant(grantHash);
      return json(200, { valid: grant !== null });
    }

    if (url.pathname === '/_internal/pairing-grants/consume') {
      const grantHash = String(body.grantHash ?? '');
      const consumed = await this.consumePairingGrantRecord(grantHash);
      return json(200, { consumed });
    }

    return json(404, { error: 'Not found' });
  }

  webSocketMessage(ws: CfWebSocket, message: string | ArrayBuffer): void {
    this.ensureHydrated();
    const att = this.clients.get(ws);
    if (!att) {
      safeClose(ws, 1008, 'Unknown socket');
      return;
    }

    if (att.kind === 'multiplex') {
      this.handleMultiplexMessage(ws, att, message);
    } else {
      this.handleRoomMessage(ws, att, message);
    }
  }

  webSocketClose(ws: CfWebSocket): void {
    this.ensureHydrated();
    this.detachSocket(ws);
  }

  webSocketError(ws: CfWebSocket): void {
    this.ensureHydrated();
    this.detachSocket(ws);
  }

  private bumpCounter(
    map: WeakMap<CfWebSocket, { count: number; window: number }>,
    ws: CfWebSocket,
    limit: number,
  ): boolean {
    const now = Date.now();
    let entry = map.get(ws);
    if (!entry || now < entry.window || now - entry.window >= 10_000) {
      entry = { count: 0, window: now };
      map.set(ws, entry);
    }
    return ++entry.count <= limit;
  }

  private joinMultiplexRoom(
    ws: CfWebSocket,
    att: MultiplexAttachment,
    selfParticipant: RoomParticipant,
    joinedSet: Set<string>,
    roomId: string,
    supersededSockets?: Set<CfWebSocket>,
  ): boolean {
    const room = this.rooms.get(roomId) ?? {};
    if (joinedSet.has(roomId) && room.a?.socket === ws) {
      // Reply with current peer snapshot on duplicate join so host can resync after silent drop.
      this.notifyParticipant(selfParticipant, roomId, room.b ? 'peer-online' : 'peer-offline');
      return false;
    }
    if (!joinedSet.has(roomId) && joinedSet.size >= MAX_MULTIPLEX_ROOMS) {
      this.notifyParticipant(selfParticipant, roomId, 'peer-unavailable');
      return false;
    }
    const superseded = room.a && room.a.socket !== ws ? room.a : undefined;
    if (
      (superseded && superseded.endpointId !== att.endpointId) ||
      room.b?.endpointId === att.endpointId ||
      (room.b && (room.b.accountId ?? '') !== (att.accountId ?? ''))
    ) {
      this.notifyParticipant(selfParticipant, roomId, 'peer-unavailable');
      return false;
    }
    this.droppedRooms.delete(roomId);
    room.a = selfParticipant;
    this.rooms.set(roomId, room);
    joinedSet.add(roomId);

    if (superseded) {
      supersededSockets?.add(superseded.socket);
      this.supersedeSocket(superseded.socket, roomId);
    }
    if (room.b) {
      this.notifyPeerPresenceAfterTakeover(room.b, roomId, Boolean(superseded));
      this.notifyParticipant(selfParticipant, roomId, 'peer-online');
    }
    return true;
  }

  private handleMultiplexMessage(ws: CfWebSocket, att: MultiplexAttachment, message: string | ArrayBuffer): void {
    const selfParticipant: RoomParticipant = {
      socket: ws,
      endpointId: att.endpointId,
      ...(att.accountId ? { accountId: att.accountId } : {}),
      multiplexed: true,
      ...(att.supportsReconnected ? { supportsReconnected: true } : {}),
    };
    const joinedSet = new Set(att.joinedRooms);

    if (typeof message === 'string') {
      if (new TextEncoder().encode(message).byteLength > MAX_MULTIPLEX_CONTROL_BYTES) {
        safeClose(ws, 1009, 'Control frame too large');
        this.detachSocket(ws);
        return;
      }
      if (!this.bumpCounter(this.controlCounters, ws, this.maxFramesPer10s * 16)) {
        safeClose(ws, 1008, 'Control frame rate limit');
        this.detachSocket(ws);
        return;
      }
      let ctrl: Record<string, unknown>;
      try {
        const parsed: unknown = JSON.parse(message);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
        ctrl = parsed as Record<string, unknown>;
      } catch {
        return;
      }

      if (ctrl.type === 'join-batch' && Array.isArray(ctrl.roomIds)) {
        const supersededSockets = new Set<CfWebSocket>();
        let changed = false;
        for (const raw of ctrl.roomIds.slice(0, MAX_MULTIPLEX_ROOMS)) {
          if (typeof raw !== 'string' || !HEX_16.test(raw)) continue;
          if (this.joinMultiplexRoom(ws, att, selfParticipant, joinedSet, raw, supersededSockets)) {
            changed = true;
          }
        }
        if (changed) {
          att.joinedRooms = [...joinedSet];
          ws.serializeAttachment(att);
        }
        if (ctrl.replace === true) {
          for (const oldWs of supersededSockets) {
            if (this.clients.has(oldWs)) this.supersedeSocket(oldWs);
          }
        }
        return;
      }

      const roomId = typeof ctrl.roomId === 'string' ? ctrl.roomId : '';
      if (!HEX_16.test(roomId)) return;

      if (ctrl.type === 'join') {
        if (this.joinMultiplexRoom(ws, att, selfParticipant, joinedSet, roomId)) {
          att.joinedRooms = [...joinedSet];
          ws.serializeAttachment(att);
        }
      } else if (ctrl.type === 'leave') {
        if (joinedSet.delete(roomId)) {
          att.joinedRooms = [...joinedSet];
          ws.serializeAttachment(att);
        }
        const room = this.rooms.get(roomId);
        if (room?.a?.socket === ws) {
          delete room.a;
          if (room.b) this.notifyParticipant(room.b, roomId, 'peer-offline');
          if (!room.a && !room.b) {
            this.rooms.delete(roomId);
            this.recordDroppedRoom(roomId);
          }
        }
      }
      return;
    }

    const buf = new Uint8Array(message);
    if (buf.byteLength < MULTIPLEX_ROOM_ID_BYTES + 1) {
      safeClose(ws, 1003, 'Multiplex frame too short');
      this.detachSocket(ws);
      return;
    }
    if (buf.byteLength > MAX_RELAY_FRAME_BYTES + MULTIPLEX_ROOM_ID_BYTES) {
      safeClose(ws, 1009, 'Frame too large');
      this.detachSocket(ws);
      return;
    }
    const scaledLimit = this.maxFramesPer10s * Math.max(1, Math.min(16, joinedSet.size));
    if (!this.bumpCounter(this.frameCounters, ws, scaledLimit * 2)) {
      safeClose(ws, 1008, 'Frame rate limit');
      this.detachSocket(ws);
      return;
    }
    const roomId = bytesToHex(buf.subarray(0, MULTIPLEX_ROOM_ID_BYTES));
    if (!joinedSet.has(roomId)) return;
    // Soft per-room rate limit: drop noisy room's burst without killing the shared host socket.
    const now = Date.now();
    let perRoomMap = this.roomFrameCounters.get(ws);
    if (!perRoomMap) {
      perRoomMap = new Map();
      this.roomFrameCounters.set(ws, perRoomMap);
    }
    let roomCounter = perRoomMap.get(roomId);
    if (!roomCounter || now < roomCounter.window || now - roomCounter.window >= 10_000) {
      roomCounter = { count: 0, window: now, lastNoticeMs: roomCounter?.lastNoticeMs ?? 0 };
      perRoomMap.set(roomId, roomCounter);
    }
    if (++roomCounter.count > this.maxFramesPer10s) {
      if (now - roomCounter.lastNoticeMs >= RATE_LIMIT_NOTICE_INTERVAL_MS || now < roomCounter.lastNoticeMs) {
        roomCounter.lastNoticeMs = now;
        this.notifyParticipant(selfParticipant, roomId, 'rate-limited');
      }
      return;
    }
    const room = this.rooms.get(roomId);
    if (room?.a?.socket !== ws) return;
    const destination = room.b;
    if (!destination) {
      if (!this.isDroppedRoom(roomId)) {
        this.notifyParticipant(selfParticipant, roomId, 'peer-unavailable');
      }
      return;
    }
    // If forwarding fails, `forwardBinaryToParticipant` detaches `destination`
    // and emits a single `peer-offline` to `selfParticipant`.
    this.forwardBinaryToParticipant(destination, roomId, buf.subarray(MULTIPLEX_ROOM_ID_BYTES));
  }

  private handleRoomMessage(ws: CfWebSocket, att: RoomAttachment, message: string | ArrayBuffer): void {
    if (typeof message === 'string' || message.byteLength === 0) {
      safeClose(ws, 1003, 'Binary payload required');
      this.detachSocket(ws);
      return;
    }
    if (message.byteLength > MAX_RELAY_FRAME_BYTES) {
      safeClose(ws, 1009, 'Frame too large');
      this.detachSocket(ws);
      return;
    }
    if (!this.bumpCounter(this.frameCounters, ws, this.maxFramesPer10s)) {
      safeClose(ws, 1008, 'Frame rate limit');
      this.detachSocket(ws);
      return;
    }
    const activeRoom = this.rooms.get(att.roomId);
    if (activeRoom?.[att.role]?.socket !== ws) return;
    const otherRole: RelayRole = att.role === 'a' ? 'b' : 'a';
    const destination = activeRoom[otherRole];
    const selfParticipant: RoomParticipant = { socket: ws, endpointId: att.endpointId, multiplexed: false };
    if (!destination) {
      if (!this.isDroppedRoom(att.roomId)) {
        this.notifyParticipant(selfParticipant, att.roomId, 'peer-unavailable');
      }
      return;
    }
    // If forwarding throws, `destination` is already detached and `selfParticipant`
    // receives `peer-offline`; do NOT close the healthy sender.
    this.forwardBinaryToParticipant(destination, att.roomId, new Uint8Array(message));
  }
}

/**
 * RPC client used by the Cloudflare Worker to talk to the singleton `RelayHubDO`.
 */
export class DoRelayHubClient implements RelayHubControl {
  private readonly stub: DurableObjectStub;
  private readonly resolveShardStub?: (accountId?: string) => DurableObjectStub | undefined;

  constructor(stub: DurableObjectStub, resolveShardStub?: (accountId?: string) => DurableObjectStub | undefined) {
    this.stub = stub;
    this.resolveShardStub = resolveShardStub;
  }

  private async postJson<T>(path: string, body: Record<string, unknown>): Promise<{ status: number; data: T }> {
    const res = await this.stub.fetch(`${HUB_INTERNAL_ORIGIN}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = (await res.json()) as T;
    return { status: res.status, data };
  }

  async allowRate(bucketKey: string, limitPerMin: number): Promise<boolean> {
    const { data } = await this.postJson<{ allowed: boolean }>('/_internal/rate', { bucketKey, limitPerMin });
    return data.allowed;
  }

  async issueChallenge(input: ChallengeInput): Promise<{ id: string; nonce: string; expiresInMs: number }> {
    const { status, data } = await this.postJson<{ id?: string; nonce?: string; expiresInMs?: number; error?: string }>(
      '/_internal/challenges/issue',
      { input },
    );
    if (status === 503) throw new ChallengeCapacityError(data.error ?? 'Challenge capacity reached');
    if (!data.id || !data.nonce || !data.expiresInMs) throw new Error('Failed to issue challenge');
    return { id: data.id, nonce: data.nonce, expiresInMs: data.expiresInMs };
  }

  async takeChallenge(id: string): Promise<ChallengeRecord | undefined> {
    const { data } = await this.postJson<{ challenge: ChallengeRecord | null }>('/_internal/challenges/take', { id });
    return data.challenge ?? undefined;
  }

  async createPairingGrant(ttlMs: number, accountId?: string): Promise<{ pairingToken: string; expiresInMs: number }> {
    const { status, data } = await this.postJson<{ pairingToken?: string; expiresInMs?: number; error?: string }>(
      '/_internal/pairing-grants/create',
      { ttlMs, ...(accountId ? { accountId } : {}) },
    );
    if (status === 503) throw new ChallengeCapacityError(data.error ?? 'Pairing enrollment capacity reached');
    if (!data.pairingToken || !data.expiresInMs) throw new Error('Failed to create pairing grant');
    return { pairingToken: data.pairingToken, expiresInMs: data.expiresInMs };
  }

  async validatePairingGrant(rawToken: string): Promise<{ grantHash: string; accountId?: string } | undefined> {
    const { data } = await this.postJson<{ grant: { grantHash: string; accountId?: string } | null }>(
      '/_internal/pairing-grants/validate',
      { rawToken },
    );
    return data.grant ?? undefined;
  }

  async hasValidPairingGrant(grantHash: string): Promise<boolean> {
    const { data } = await this.postJson<{ valid: boolean }>('/_internal/pairing-grants/check', { grantHash });
    return data.valid;
  }

  async consumePairingGrant(grantHash: string): Promise<boolean> {
    const { data } = await this.postJson<{ consumed: boolean }>('/_internal/pairing-grants/consume', { grantHash });
    return data.consumed;
  }

  async consumeReplayNonce(endpointId: string, nonce: string): Promise<boolean> {
    const { data } = await this.postJson<{ ok: boolean }>('/_internal/replay-nonce', { endpointId, nonce });
    return data.ok;
  }

  async terminateEndpoint(endpointId: string, accountId?: string): Promise<void> {
    const shardStub = this.resolveShardStub?.(accountId);
    const tasks: Array<Promise<unknown>> = [this.postJson('/_internal/terminate', { endpointId })];
    if (shardStub && shardStub !== this.stub) {
      tasks.push(
        shardStub.fetch(`${HUB_INTERNAL_ORIGIN}/_internal/terminate`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ endpointId }),
        }),
      );
    }
    await Promise.all(tasks);
  }

  async getPresence(): Promise<RelayPresenceSnapshot> {
    const res = await this.stub.fetch(`${HUB_INTERNAL_ORIGIN}/_internal/presence`);
    return (await res.json()) as RelayPresenceSnapshot;
  }
}
