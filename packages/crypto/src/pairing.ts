import { createHash, randomBytes } from 'node:crypto';
import { closeSync, mkdirSync, openSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { EncryptedTransport } from './framing.ts';
import {
  NoiseXXHandshake,
  X25519_KEY_BYTES,
  constantTimeEqual,
  deriveVerificationCode,
  publicKeyFingerprint,
  type X25519KeyPair,
} from './noise.ts';

const HEX_16 = /^[0-9a-f]{32}$/;
const HEX_32 = /^[0-9a-f]{64}$/;
const INVITE_SECRET_REGEX = /^[0-9a-f]{64}$/;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '10.0.2.2', '[::1]']);
const BASE45_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';
const COMPACT_QR_PREFIX = 'TOKENFLY://P2/';
const ONE_SCAN_QR_PREFIX = 'TOKENFLY://P3/';

function encodeBase45(data: Uint8Array): string {
  let out = '';
  for (let i = 0; i < data.length; i += 2) {
    if (i + 1 < data.length) {
      let value = (data[i] << 8) + data[i + 1];
      const c = value % 45;
      value = Math.floor(value / 45);
      const b = value % 45;
      const a = Math.floor(value / 45);
      out += BASE45_ALPHABET[c] + BASE45_ALPHABET[b] + BASE45_ALPHABET[a];
    } else {
      const value = data[i];
      out += BASE45_ALPHABET[value % 45] + BASE45_ALPHABET[Math.floor(value / 45)];
    }
  }
  return out;
}

function decodeBase45(input: string): Buffer {
  if (input.length % 3 === 1) throw new Error('Invalid compact pairing QR encoding');
  const bytes: number[] = [];
  for (let i = 0; i < input.length; i += 3) {
    const c = BASE45_ALPHABET.indexOf(input[i]);
    const b = BASE45_ALPHABET.indexOf(input[i + 1]);
    if (c < 0 || b < 0) throw new Error('Invalid compact pairing QR character');
    if (i + 2 < input.length) {
      const a = BASE45_ALPHABET.indexOf(input[i + 2]);
      if (a < 0) throw new Error('Invalid compact pairing QR character');
      const value = c + b * 45 + a * 45 * 45;
      if (value > 0xffff) throw new Error('Compact pairing QR overflow');
      bytes.push(value >> 8, value & 0xff);
    } else {
      const value = c + b * 45;
      if (value > 0xff) throw new Error('Compact pairing QR overflow');
      bytes.push(value);
    }
  }
  return Buffer.from(bytes);
}

export interface PairingQrPayload {
  v: 1;
  relayUrl: string;
  relayId?: string;
  roomId: string;
  deviceId: string;
  daemonKeyFp: string;
  inviteId: string;
  inviteSecret: string;
  expiresAt: number;
  /** Short-lived, one-use relay enrollment grant; separate from the E2EE invite secret. */
  enrollmentToken?: string;
}

export interface PairedClientRecord {
  clientId: string;
  clientName: string;
  e2eePublicKey: string;
  roomId: string;
  routingEndpointId?: string;
  revocationEpoch: number;
  revokedAt: number | null;
  createdAt: number;
  lastSeenAt: number;
}

export interface PendingPairing {
  pendingId: string;
  inviteId: string;
  clientId: string;
  clientName: string;
  clientPublicKey: string;
  routingEndpointId?: string;
  verificationCode: string;
  expiresAt: number;
  confirm(): { record: PairedClientRecord; outgoing: Buffer[] };
  reject(reason?: string): Buffer[];
}

export class PairingConfirmationError extends Error {
  readonly outgoing: Buffer[];

  constructor(message: string, outgoing: Buffer[] = []) {
    super(message);
    this.name = 'PairingConfirmationError';
    this.outgoing = outgoing;
  }
}

export interface PairingStoreOptions {
  directory?: string;
  now?: () => number;
}

function sha256Hex(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

export function isValidRelayUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    if (parsed.username || parsed.password || parsed.hash) return false;
    if (parsed.protocol === 'wss:') return true;
    return parsed.protocol === 'ws:' && LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function encodePairingQrUri(qr: PairingQrPayload): string {
  validatePairingQrPayload(qr);
  const params = new URLSearchParams({
    v: '1',
    relay: qr.relayUrl,
    room: qr.roomId,
    device: qr.deviceId,
    fp: qr.daemonKeyFp,
    invite: qr.inviteId,
    secret: qr.inviteSecret,
    exp: String(qr.expiresAt),
  });
  if (qr.relayId) params.set('relayId', qr.relayId);
  if (qr.enrollmentToken) params.set('enroll', qr.enrollmentToken);
  return `tokenfly://pair?${params.toString()}`;
}

/**
 * Encodes pairing data into a compact QR-Alphanumeric-friendly URI (`TOKENFLY://P2/<base45>`),
 * shrinking the QR matrix by ~45% so desktop terminals fit and scan cleanly.
 */
export function encodeCompactPairingQrUri(qr: PairingQrPayload): string {
  validatePairingQrPayload(qr);
  const isWss = qr.relayUrl.startsWith('wss://');
  const relayBody = qr.relayUrl.replace(/^wss?:\/\//, '');
  const hasRelayId = Boolean(qr.relayId);
  const oneScan = Boolean(qr.enrollmentToken);
  const flags = (hasRelayId ? 0x01 : 0) | (isWss ? 0x02 : 0) | (oneScan ? 0x04 : 0);
  const expBuf = Buffer.alloc(6);
  expBuf.writeUIntBE(qr.expiresAt, 0, 6);
  const binary = Buffer.concat([
    Buffer.from([oneScan ? 3 : 2, flags]),
    Buffer.from(qr.roomId, 'hex'),
    Buffer.from(qr.deviceId, 'hex'),
    Buffer.from(qr.daemonKeyFp, 'hex'),
    Buffer.from(qr.inviteId, 'hex'),
    Buffer.from(qr.inviteSecret, 'hex'),
    expBuf,
    ...(hasRelayId ? [Buffer.from(qr.relayId!, 'hex')] : []),
    ...(oneScan ? [Buffer.from(qr.enrollmentToken!, 'hex')] : []),
    Buffer.from(relayBody, 'utf8'),
  ]);
  // P3's trailing delimiter protects a valid trailing Base45 space from scanner trimming.
  return oneScan ? `${ONE_SCAN_QR_PREFIX}${encodeBase45(binary)}/` : `${COMPACT_QR_PREFIX}${encodeBase45(binary)}`;
}

export function parsePairingQrUri(uri: string): PairingQrPayload {
  const upper = uri.toUpperCase();
  const oneScan = upper.startsWith(ONE_SCAN_QR_PREFIX);
  if (oneScan || upper.startsWith(COMPACT_QR_PREFIX)) {
    if (oneScan && !uri.endsWith('/')) throw new Error('Invalid one-scan pairing QR');
    const encoded = oneScan ? uri.slice(ONE_SCAN_QR_PREFIX.length, -1) : uri.slice(COMPACT_QR_PREFIX.length);
    const raw = decodeBase45(encoded.toUpperCase());
    if (raw.length < 121 || raw[0] !== (oneScan ? 3 : 2)) throw new Error('Unsupported pairing QR version');
    const flags = raw[1];
    if ((flags & ~(oneScan ? 0x07 : 0x03)) !== 0 || (oneScan && (flags & 0x05) !== 0x05)) throw new Error('Invalid compact pairing QR flags');
    const hasRelayId = (flags & 0x01) !== 0;
    const isWss = (flags & 0x02) !== 0;
    const minLen = 120 + (hasRelayId ? 16 : 0) + (oneScan ? 16 : 0) + 1;
    if (raw.length < minLen) throw new Error('Truncated compact pairing QR');
    let offset = 2;
    const takeHex = (byteLen: number) => {
      const hex = raw.subarray(offset, offset + byteLen).toString('hex');
      offset += byteLen;
      return hex;
    };
    const roomId = takeHex(16);
    const deviceId = takeHex(16);
    const daemonKeyFp = takeHex(32);
    const inviteId = takeHex(16);
    const inviteSecret = takeHex(32);
    const expiresAt = raw.readUIntBE(offset, 6);
    offset += 6;
    const relayId = hasRelayId ? takeHex(16) : undefined;
    const enrollmentToken = oneScan ? takeHex(16) : undefined;
    const relayUrl = `${isWss ? 'wss' : 'ws'}://${raw.subarray(offset).toString('utf8')}`;
    const payload: PairingQrPayload = {
      v: 1,
      relayUrl,
      ...(relayId ? { relayId } : {}),
      ...(enrollmentToken ? { enrollmentToken } : {}),
      roomId,
      deviceId,
      daemonKeyFp,
      inviteId,
      inviteSecret,
      expiresAt,
    };
    validatePairingQrPayload(payload);
    return payload;
  }
  let parsed: URL;
  try {
    parsed = new URL(uri);
  } catch {
    throw new Error('Invalid pairing URI');
  }
  if (parsed.protocol !== 'tokenfly:' || parsed.hostname !== 'pair') {
    throw new Error('Unsupported pairing URI scheme');
  }
  const params = parsed.searchParams;
  const version = Number(params.get('v'));
  const expiresAt = Number(params.get('exp'));
  const relayId = params.get('relayId') ?? undefined;
  const enrollmentToken = params.get('enroll') ?? undefined;
  const payload: PairingQrPayload = {
    v: version as 1,
    relayUrl: params.get('relay') ?? '',
    ...(relayId ? { relayId } : {}),
    ...(enrollmentToken ? { enrollmentToken } : {}),
    roomId: params.get('room') ?? '',
    deviceId: params.get('device') ?? '',
    daemonKeyFp: params.get('fp') ?? '',
    inviteId: params.get('invite') ?? '',
    inviteSecret: params.get('secret') ?? '',
    expiresAt,
  };
  validatePairingQrPayload(payload);
  return payload;
}

function validatePairingQrPayload(qr: PairingQrPayload): void {
  if (qr.v !== 1) throw new Error('Unsupported pairing QR version');
  if (!isValidRelayUrl(qr.relayUrl)) throw new Error('Pairing relay URL must use wss:// or loopback ws://');
  if (qr.relayId !== undefined && !HEX_16.test(qr.relayId)) throw new Error('Invalid relay ID');
  if (qr.enrollmentToken !== undefined && (!HEX_16.test(qr.enrollmentToken) || !qr.relayId)) throw new Error('Invalid pairing enrollment token');
  if (!HEX_16.test(qr.roomId)) throw new Error('Invalid room ID');
  if (!HEX_16.test(qr.deviceId)) throw new Error('Invalid device ID');
  if (!HEX_32.test(qr.daemonKeyFp)) throw new Error('Invalid daemon key fingerprint');
  if (!HEX_16.test(qr.inviteId)) throw new Error('Invalid invite ID');
  if (!INVITE_SECRET_REGEX.test(qr.inviteSecret)) throw new Error('Invalid invite secret');
  if (!Number.isSafeInteger(qr.expiresAt) || qr.expiresAt <= 0) throw new Error('Invalid invite expiration');
}

/**
 * Persistent SQLite store for pairing invites, authorized clients, and revocation state.
 * Stores only SHA-256 digests of invite secrets; never stores private keys.
 */
export class PairingStore {
  private readonly db: DatabaseSync;
  private readonly clientAuthorizationCheck: StatementSync;
  private readonly now: () => number;

  constructor(options: PairingStoreOptions = {}) {
    this.now = options.now ?? (() => Date.now());
    if (options.directory) {
      mkdirSync(options.directory, { recursive: true, mode: 0o700 });
      const dbPath = join(options.directory, 'pairing.sqlite');
      closeSync(openSync(dbPath, 'a', 0o600));
      this.db = new DatabaseSync(dbPath);
      this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA temp_store=MEMORY; PRAGMA busy_timeout=5000;');
    } else {
      this.db = new DatabaseSync(':memory:');
    }
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS metadata (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS pairing_invites (
        invite_id TEXT PRIMARY KEY,
        room_id TEXT NOT NULL,
        secret_hash BLOB NOT NULL,
        expires_at INTEGER NOT NULL,
        consumed_at INTEGER,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS paired_clients (
        client_id TEXT PRIMARY KEY,
        client_name TEXT NOT NULL,
        e2ee_public_key TEXT NOT NULL UNIQUE,
        room_id TEXT NOT NULL,
        routing_endpoint_id TEXT,
        revocation_epoch INTEGER NOT NULL,
        revoked_at INTEGER,
        created_at INTEGER NOT NULL,
        last_seen_at INTEGER NOT NULL
      );
    `);
    this.db.prepare('INSERT OR IGNORE INTO metadata(key, value) VALUES (?, ?)').run('revocation_epoch', '0');
    this.clientAuthorizationCheck = this.db.prepare('SELECT revoked_at, room_id, revocation_epoch FROM paired_clients WHERE client_id = ?');
  }

  getRevocationEpoch(): number {
    const row = this.db.prepare('SELECT value FROM metadata WHERE key = ?').get('revocation_epoch') as { value: string };
    return Number(row.value);
  }

  isClientAuthorized(clientId: string, roomId: string, revocationEpoch: number): boolean {
    if (!HEX_16.test(clientId)) return false;
    const row = this.clientAuthorizationCheck.get(clientId) as { revoked_at: number | null; room_id: string; revocation_epoch: number } | undefined;
    return row !== undefined && row.revoked_at === null && row.room_id === roomId && row.revocation_epoch === revocationEpoch;
  }

  createInvite(options: {
    relayUrl: string;
    relayId?: string;
    deviceId: string;
    daemonPublicKey: Uint8Array;
    ttlMs?: number;
  }): { qr: PairingQrPayload; uri: string } {
    const ttlMs = options.ttlMs ?? 300_000;
    if (!Number.isSafeInteger(ttlMs) || ttlMs < 1_000 || ttlMs > 900_000) {
      throw new Error('Invite TTL must be between 1 second and 15 minutes');
    }
    const now = this.now();
    const inviteId = randomBytes(16).toString('hex');
    const roomId = randomBytes(16).toString('hex');
    const inviteSecret = randomBytes(32).toString('hex');
    const expiresAt = now + ttlMs;
    const qr: PairingQrPayload = {
      v: 1,
      relayUrl: options.relayUrl,
      ...(options.relayId ? { relayId: options.relayId } : {}),
      roomId,
      deviceId: options.deviceId,
      daemonKeyFp: publicKeyFingerprint(options.daemonPublicKey),
      inviteId,
      inviteSecret,
      expiresAt,
    };
    const uri = encodePairingQrUri(qr);
    this.db.prepare(
      'INSERT INTO pairing_invites(invite_id, room_id, secret_hash, expires_at, consumed_at, created_at) VALUES (?, ?, ?, ?, NULL, ?)'
    ).run(inviteId, roomId, sha256Hex(inviteSecret), expiresAt, now);
    return { qr, uri };
  }

  validateInvite(inviteId: string, inviteSecret: string): { valid: boolean; expiresAt?: number; reason?: string } {
    if (!HEX_16.test(inviteId) || !INVITE_SECRET_REGEX.test(inviteSecret)) {
      return { valid: false, reason: 'Invalid invite credentials' };
    }
    const row = this.db.prepare(
      'SELECT secret_hash, expires_at, consumed_at FROM pairing_invites WHERE invite_id = ?'
    ).get(inviteId) as { secret_hash: Uint8Array; expires_at: number; consumed_at: number | null } | undefined;
    if (!row) return { valid: false, reason: 'Pairing invite not found' };
    if (row.consumed_at !== null) return { valid: false, reason: 'Pairing invite has already been used' };
    if (row.expires_at <= this.now()) return { valid: false, reason: 'Pairing invite has expired' };
    if (!constantTimeEqual(Buffer.from(row.secret_hash), sha256Hex(inviteSecret))) {
      return { valid: false, reason: 'Invalid pairing invite secret' };
    }
    return { valid: true, expiresAt: row.expires_at };
  }

  consumeInviteAndAuthorizeClient(params: {
    inviteId: string;
    inviteSecret: string;
    clientId: string;
    clientName: string;
    clientPublicKey: Uint8Array;
    routingEndpointId?: string;
  }): PairedClientRecord {
    if (!HEX_16.test(params.clientId)) throw new Error('Invalid client ID');
    if (params.clientPublicKey.byteLength !== X25519_KEY_BYTES) throw new Error('Invalid client X25519 public key');
    if (params.routingEndpointId !== undefined && !HEX_16.test(params.routingEndpointId)) {
      throw new Error('Invalid routing endpoint ID');
    }
    const cleanName = params.clientName.trim().slice(0, 80) || 'Android Device';
    const keyHex = Buffer.from(params.clientPublicKey).toString('hex');
    const now = this.now();

    this.db.exec('BEGIN IMMEDIATE');
    try {
      const invite = this.db.prepare(
        'SELECT secret_hash, expires_at, consumed_at FROM pairing_invites WHERE invite_id = ?'
      ).get(params.inviteId) as { secret_hash: Uint8Array; expires_at: number; consumed_at: number | null } | undefined;
      if (!invite || invite.consumed_at !== null || invite.expires_at <= now || !constantTimeEqual(Buffer.from(invite.secret_hash), sha256Hex(params.inviteSecret))) {
        throw new Error('Pairing invite is invalid, expired, or already used');
      }

      const existingById = this.db.prepare(
        'SELECT e2ee_public_key, revoked_at FROM paired_clients WHERE client_id = ?'
      ).get(params.clientId) as { e2ee_public_key: string; revoked_at: number | null } | undefined;
      if (existingById && existingById.e2ee_public_key !== keyHex) {
        throw new Error('Client ID is already bound to a different E2EE public key');
      }

      const existingByKey = this.db.prepare(
        'SELECT client_id FROM paired_clients WHERE e2ee_public_key = ?'
      ).get(keyHex) as { client_id: string } | undefined;
      if (existingByKey && existingByKey.client_id !== params.clientId) {
        throw new Error('Client E2EE public key is already registered');
      }

      const consumeResult = this.db.prepare(
        'UPDATE pairing_invites SET consumed_at = ? WHERE invite_id = ? AND consumed_at IS NULL AND expires_at > ?'
      ).run(now, params.inviteId, now);
      if (consumeResult.changes !== 1) {
        throw new Error('Pairing invite could not be consumed');
      }

      const epoch = this.getRevocationEpoch();
      const roomId = randomBytes(16).toString('hex');
      if (existingById) {
        // A fresh, single-use invite explicitly reauthorizes the same identity.
        // Rotating its room invalidates every previously authorized session.
        this.db.prepare(
          `UPDATE paired_clients SET client_name = ?, room_id = ?, routing_endpoint_id = ?,
           revocation_epoch = ?, revoked_at = NULL, created_at = ?, last_seen_at = ? WHERE client_id = ?`
        ).run(cleanName, roomId, params.routingEndpointId ?? null, epoch, now, now, params.clientId);
      } else {
        this.db.prepare(
          `INSERT INTO paired_clients(client_id, client_name, e2ee_public_key, room_id, routing_endpoint_id, revocation_epoch, revoked_at, created_at, last_seen_at)
           VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)`
        ).run(params.clientId, cleanName, keyHex, roomId, params.routingEndpointId ?? null, epoch, now, now);
      }

      this.db.exec('COMMIT');
      return {
        clientId: params.clientId,
        clientName: cleanName,
        e2eePublicKey: keyHex,
        roomId,
        ...(params.routingEndpointId ? { routingEndpointId: params.routingEndpointId } : {}),
        revocationEpoch: epoch,
        revokedAt: null,
        createdAt: now,
        lastSeenAt: now,
      };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  authorizeReconnect(clientPublicKey: Uint8Array): PairedClientRecord {
    if (clientPublicKey.byteLength !== X25519_KEY_BYTES) {
      throw new Error('Invalid peer public key');
    }
    const keyHex = Buffer.from(clientPublicKey).toString('hex');
    const row = this.db.prepare(
      `SELECT client_id, client_name, e2ee_public_key, room_id, routing_endpoint_id, revocation_epoch, revoked_at, created_at, last_seen_at
       FROM paired_clients WHERE e2ee_public_key = ?`
    ).get(keyHex) as {
      client_id: string;
      client_name: string;
      e2ee_public_key: string;
      room_id: string;
      routing_endpoint_id: string | null;
      revocation_epoch: number;
      revoked_at: number | null;
      created_at: number;
      last_seen_at: number;
    } | undefined;
    if (!row || row.revoked_at !== null) {
      throw new Error('Client is not paired or has been revoked');
    }
    const now = this.now();
    this.db.prepare('UPDATE paired_clients SET last_seen_at = ? WHERE client_id = ?').run(now, row.client_id);
    return {
      clientId: row.client_id,
      clientName: row.client_name,
      e2eePublicKey: row.e2ee_public_key,
      roomId: row.room_id,
      ...(row.routing_endpoint_id ? { routingEndpointId: row.routing_endpoint_id } : {}),
      revocationEpoch: row.revocation_epoch,
      revokedAt: row.revoked_at,
      createdAt: row.created_at,
      lastSeenAt: now,
    };
  }

  revokeClient(clientId: string): { revoked: boolean; revocationEpoch: number; routingEndpointId?: string } {
    if (!HEX_16.test(clientId)) throw new Error('Invalid client ID');
    const now = this.now();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const existing = this.db.prepare(
        'SELECT routing_endpoint_id, revoked_at FROM paired_clients WHERE client_id = ?'
      ).get(clientId) as { routing_endpoint_id: string | null; revoked_at: number | null } | undefined;
      if (!existing) {
        const epoch = this.getRevocationEpoch();
        this.db.exec('COMMIT');
        return { revoked: false, revocationEpoch: epoch };
      }
      const nextEpoch = this.getRevocationEpoch() + 1;
      this.db.prepare('UPDATE metadata SET value = ? WHERE key = ?').run(String(nextEpoch), 'revocation_epoch');
      if (existing.revoked_at === null) {
        this.db.prepare('UPDATE paired_clients SET revoked_at = ?, revocation_epoch = ? WHERE client_id = ?').run(now, nextEpoch, clientId);
      }
      this.db.exec('COMMIT');
      return {
        revoked: true,
        revocationEpoch: nextEpoch,
        ...(existing.routing_endpoint_id ? { routingEndpointId: existing.routing_endpoint_id } : {}),
      };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  deleteClient(clientId: string): { deleted: boolean; revocationEpoch: number; routingEndpointId?: string } {
    if (!HEX_16.test(clientId)) throw new Error('Invalid client ID');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const existing = this.db.prepare(
        'SELECT routing_endpoint_id, revoked_at FROM paired_clients WHERE client_id = ?'
      ).get(clientId) as { routing_endpoint_id: string | null; revoked_at: number | null } | undefined;
      if (!existing) {
        const epoch = this.getRevocationEpoch();
        this.db.exec('COMMIT');
        return { deleted: false, revocationEpoch: epoch };
      }
      let epoch = this.getRevocationEpoch();
      if (existing.revoked_at === null) {
        epoch += 1;
        this.db.prepare('UPDATE metadata SET value = ? WHERE key = ?').run(String(epoch), 'revocation_epoch');
      }
      this.db.prepare('DELETE FROM paired_clients WHERE client_id = ?').run(clientId);
      this.db.exec('COMMIT');
      return {
        deleted: true,
        revocationEpoch: epoch,
        ...(existing.routing_endpoint_id ? { routingEndpointId: existing.routing_endpoint_id } : {}),
      };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  clearRevokedClients(): { deletedCount: number; revocationEpoch: number } {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = this.db.prepare('DELETE FROM paired_clients WHERE revoked_at IS NOT NULL').run();
      const revocationEpoch = this.getRevocationEpoch();
      this.db.exec('COMMIT');
      return {
        deletedCount: Number(result.changes ?? 0),
        revocationEpoch,
      };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  listClients(): PairedClientRecord[] {
    const rows = this.db.prepare(
      `SELECT client_id, client_name, e2ee_public_key, room_id, routing_endpoint_id, revocation_epoch, revoked_at, created_at, last_seen_at
       FROM paired_clients ORDER BY created_at DESC`
    ).all() as Array<{
      client_id: string;
      client_name: string;
      e2ee_public_key: string;
      room_id: string;
      routing_endpoint_id: string | null;
      revocation_epoch: number;
      revoked_at: number | null;
      created_at: number;
      last_seen_at: number;
    }>;
    return rows.map((row) => ({
      clientId: row.client_id,
      clientName: row.client_name,
      e2eePublicKey: row.e2ee_public_key,
      roomId: row.room_id,
      ...(row.routing_endpoint_id ? { routingEndpointId: row.routing_endpoint_id } : {}),
      revocationEpoch: row.revocation_epoch,
      revokedAt: row.revoked_at,
      createdAt: row.created_at,
      lastSeenAt: row.last_seen_at,
    }));
  }

  close(): void {
    this.db.close();
  }
}

export function buildHandshakePrologue(deviceId: string): Buffer {
  if (!HEX_16.test(deviceId)) throw new Error('Invalid device ID');
  return Buffer.from(`tokenfly-e2ee-v1|${deviceId}`, 'ascii');
}

export type PeerSessionPhase =
  | 'handshake'
  | 'awaiting_pair_request'
  | 'pending_confirmation'
  | 'awaiting_pair_decision'
  | 'awaiting_auth_ok'
  | 'authorized'
  | 'closed';

/**
 * Daemon-side Noise XX + authorization gate for one peer connection.
 * Blocks all business payloads until Noise completes AND pairing/reconnect authorization passes.
 */
export class DaemonE2eeSession {
  readonly mode: 'pairing' | 'reconnect';
  private phase: PeerSessionPhase = 'handshake';
  private handshake: NoiseXXHandshake | null;
  private transport: EncryptedTransport | null = null;
  private authorizedClient: PairedClientRecord | null = null;
  private pendingPair: {
    pendingId: string;
    inviteId: string;
    inviteSecret: string;
    clientId: string;
    clientName: string;
    clientPublicKey: Buffer;
    routingEndpointId?: string;
    verificationCode: string;
    expiresAt: number;
  } | null = null;
  private handshakeHash: Buffer | null = null;
  private remoteStaticKey: Buffer | null = null;
  private readonly deviceId: string;
  private readonly store: PairingStore;
  private readonly expectedRoomId?: string;
  private readonly onAuthorizedSession?: (session: DaemonE2eeSession, clientId: string) => void;
  private readonly onClosed?: (session: DaemonE2eeSession) => void;

  constructor(options: {
    mode: 'pairing' | 'reconnect';
    deviceId: string;
    daemonKeyPair: X25519KeyPair;
    store: PairingStore;
    maxMessageBytes?: number;
    expectedRoomId?: string;
    onAuthorizedSession?: (session: DaemonE2eeSession, clientId: string) => void;
    onClosed?: (session: DaemonE2eeSession) => void;
  }) {
    this.mode = options.mode;
    this.deviceId = options.deviceId;
    this.store = options.store;
    if (options.expectedRoomId !== undefined && !HEX_16.test(options.expectedRoomId)) throw new Error('Invalid expected room ID');
    this.expectedRoomId = options.expectedRoomId;
    this.onAuthorizedSession = options.onAuthorizedSession;
    this.onClosed = options.onClosed;
    this.handshake = new NoiseXXHandshake({
      role: 'responder',
      staticKeyPair: options.daemonKeyPair,
      prologue: buildHandshakePrologue(options.deviceId),
    });
    this.maxMessageBytes = options.maxMessageBytes;
  }

  private readonly maxMessageBytes?: number;

  getPhase(): PeerSessionPhase {
    return this.phase;
  }

  getAuthorizedClient(): PairedClientRecord | null {
    return this.authorizedClient;
  }

  getPendingPairing(): PendingPairing | null {
    if (this.phase !== 'pending_confirmation' || !this.pendingPair) return null;
    const pending = this.pendingPair;
    return {
      pendingId: pending.pendingId,
      inviteId: pending.inviteId,
      clientId: pending.clientId,
      clientName: pending.clientName,
      clientPublicKey: pending.clientPublicKey.toString('hex'),
      ...(pending.routingEndpointId ? { routingEndpointId: pending.routingEndpointId } : {}),
      verificationCode: pending.verificationCode,
      expiresAt: pending.expiresAt,
      confirm: () => this.confirmPendingPairing(),
      reject: (reason?: string) => this.rejectPendingPairing(reason),
    };
  }

  /**
   * Processes one incoming binary frame from the peer.
   * Returns any outgoing encrypted/handshake frames and, once authorized, any decrypted business message.
   */
  receiveFrame(frame: Uint8Array): {
    outgoing: Buffer[];
    businessMessage?: Buffer;
    pendingPairing?: PendingPairing;
  } {
    if (this.phase === 'closed') throw new Error('E2EE session is closed');
    if (this.phase === 'authorized') this.assertClientStillAuthorized();

    if (this.phase === 'handshake') {
      const hs = this.handshake!;
      if (hs.getAction() !== 'read') {
        this.close();
        throw new Error('Unexpected handshake state');
      }
      const payload = hs.readMessage(frame);
      if (payload.byteLength !== 0) {
        this.close();
        throw new Error('Unexpected non-empty Noise handshake payload');
      }

      if (hs.getAction() === 'write') {
        const msg2 = hs.writeMessage();
        return { outgoing: [msg2] };
      }

      if (hs.getAction() === 'split') {
        const remoteStatic = hs.getRemoteStaticPublicKey();
        if (!remoteStatic) {
          this.close();
          throw new Error('Missing peer static key');
        }
        const split = hs.split();
        this.handshake = null;
        this.handshakeHash = split.handshakeHash;
        this.remoteStaticKey = remoteStatic;
        this.transport = new EncryptedTransport({
          send: split.send,
          receive: split.receive,
          maxMessageBytes: this.maxMessageBytes,
        });

        if (this.mode === 'reconnect') {
          try {
            const client = this.store.authorizeReconnect(remoteStatic);
            if (this.expectedRoomId && client.roomId !== this.expectedRoomId) throw new Error('Client authorization does not match this room');
            this.authorizedClient = client;
            this.phase = 'authorized';
            this.onAuthorizedSession?.(this, client.clientId);
            const authOk = this.sealControl({
              type: 'auth_ok',
              deviceId: this.deviceId,
              clientId: client.clientId,
              roomId: client.roomId,
              revocationEpoch: client.revocationEpoch,
            });
            return { outgoing: authOk };
          } catch (error) {
            this.close();
            throw error;
          }
        }

        this.phase = 'awaiting_pair_request';
        return { outgoing: [] };
      }

      this.close();
      throw new Error('Invalid Noise handshake state');
    }

    const transport = this.transport;
    if (!transport) {
      this.close();
      throw new Error('Missing encrypted transport');
    }

    let message: Buffer | null;
    try {
      message = transport.openRecord(frame);
    } catch (error) {
      this.close();
      throw error;
    }
    if (!message) return { outgoing: [] };

    if (this.phase === 'awaiting_pair_request') {
      return this.handlePairRequest(message);
    }

    if (this.phase === 'pending_confirmation') {
      this.close();
      throw new Error('Cannot process messages before local pairing confirmation');
    }

    if (this.phase !== 'authorized') {
      this.close();
      throw new Error('Cannot process business messages before peer authorization');
    }

    return { outgoing: [], businessMessage: message };
  }

  /** Encrypts an outbound business payload (only permitted after authorization). */
  sendBusinessMessage(plaintext: Uint8Array): Buffer[] {
    if (this.phase !== 'authorized' || !this.transport) {
      throw new Error('Cannot send business message before peer authorization');
    }
    this.assertClientStillAuthorized();
    return this.transport.sealMessage(plaintext);
  }

  private assertClientStillAuthorized(): void {
    if (!this.authorizedClient || !this.store.isClientAuthorized(this.authorizedClient.clientId, this.authorizedClient.roomId, this.authorizedClient.revocationEpoch)) {
      this.close();
      throw new Error('Client authorization has been revoked');
    }
  }

  confirmPendingPairing(): { record: PairedClientRecord; outgoing: Buffer[] } {
    if (this.phase !== 'pending_confirmation' || !this.pendingPair || !this.transport) {
      throw new Error('No pending pairing confirmation');
    }
    const pending = this.pendingPair;
    try {
      const record = this.store.consumeInviteAndAuthorizeClient({
        inviteId: pending.inviteId,
        inviteSecret: pending.inviteSecret,
        clientId: pending.clientId,
        clientName: pending.clientName,
        clientPublicKey: pending.clientPublicKey,
        routingEndpointId: pending.routingEndpointId,
      });
      this.pendingPair = null;
      this.authorizedClient = record;
      this.phase = 'authorized';
      this.onAuthorizedSession?.(this, record.clientId);
      const outgoing = this.sealControl({
        type: 'pair_accepted',
        deviceId: this.deviceId,
        clientId: record.clientId,
        roomId: record.roomId,
        revocationEpoch: record.revocationEpoch,
      });
      return { record, outgoing };
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'Pairing confirmation failed';
      let outgoing: Buffer[] = [];
      if (this.transport) {
        try {
          outgoing = this.sealControl({ type: 'pair_rejected', reason });
        } catch {
          outgoing = [];
        }
      }
      this.close();
      throw new PairingConfirmationError(reason, outgoing);
    }
  }

  rejectPendingPairing(reason = 'Pairing rejected on host'): Buffer[] {
    if (this.phase !== 'pending_confirmation' || !this.transport) {
      this.close();
      return [];
    }
    const outgoing = this.sealControl({ type: 'pair_rejected', reason });
    this.close();
    return outgoing;
  }

  close(): void {
    if (this.phase === 'closed') return;
    this.phase = 'closed';
    this.handshake?.destroy();
    this.handshake = null;
    this.transport?.close();
    this.transport = null;
    this.pendingPair = null;
    this.handshakeHash?.fill(0);
    this.handshakeHash = null;
    this.onClosed?.(this);
  }

  private handlePairRequest(message: Buffer): {
    outgoing: Buffer[];
    pendingPairing?: PendingPairing;
  } {
    let parsed: Record<string, unknown>;
    try {
      const raw: unknown = JSON.parse(message.toString('utf8'));
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid pairing request');
      parsed = raw as Record<string, unknown>;
    } catch {
      this.close();
      throw new Error('Malformed pairing request');
    }

    if (
      parsed.type !== 'pair_request' ||
      typeof parsed.inviteId !== 'string' ||
      typeof parsed.inviteSecret !== 'string' ||
      typeof parsed.clientId !== 'string' ||
      typeof parsed.clientName !== 'string' ||
      (parsed.routingEndpointId !== undefined && typeof parsed.routingEndpointId !== 'string')
    ) {
      this.close();
      throw new Error('Invalid pairing request fields');
    }

    const check = this.store.validateInvite(parsed.inviteId, parsed.inviteSecret);
    if (!check.valid || !check.expiresAt) {
      const rejected = this.sealControl({ type: 'pair_rejected', reason: check.reason ?? 'Invalid invite' });
      this.close();
      return { outgoing: rejected };
    }

    if (!this.remoteStaticKey || !this.handshakeHash) {
      this.close();
      throw new Error('Missing handshake state');
    }

    const verificationCode = deriveVerificationCode(this.handshakeHash, Buffer.from(parsed.inviteId, 'utf8'));
    this.pendingPair = {
      pendingId: randomBytes(16).toString('hex'),
      inviteId: parsed.inviteId,
      inviteSecret: parsed.inviteSecret,
      clientId: parsed.clientId,
      clientName: parsed.clientName,
      clientPublicKey: Buffer.from(this.remoteStaticKey),
      ...(parsed.routingEndpointId ? { routingEndpointId: parsed.routingEndpointId } : {}),
      verificationCode,
      expiresAt: check.expiresAt,
    };
    this.phase = 'pending_confirmation';
    return { outgoing: [], pendingPairing: this.getPendingPairing()! };
  }

  private sealControl(payload: Record<string, unknown>): Buffer[] {
    if (!this.transport) throw new Error('Missing encrypted transport');
    return this.transport.sealMessage(Buffer.from(JSON.stringify(payload), 'utf8'));
  }
}

/**
 * Client-side (Android/test peer) Noise XX + pairing/reconnect state machine.
 * Verifies Daemon's static key or fingerprint BEFORE sending Noise message 3.
 */
export class ClientE2eeSession {
  readonly mode: 'pairing' | 'reconnect';
  private phase: PeerSessionPhase = 'handshake';
  private handshake: NoiseXXHandshake | null;
  private transport: EncryptedTransport | null = null;
  private daemonPublicKey: Buffer | null = null;
  private verificationCode: string | null = null;
  private revocationEpoch: number | null = null;
  private roomId: string | null = null;
  private readonly deviceId: string;
  private readonly expectedDaemonKeyFp?: string;
  private readonly pinnedDaemonPublicKey?: Buffer;
  private readonly pairingInfo?: {
    inviteId: string;
    inviteSecret: string;
    clientId: string;
    clientName: string;
    routingEndpointId?: string;
  };
  private readonly maxMessageBytes?: number;

  constructor(options: {
    mode: 'pairing';
    qr: PairingQrPayload;
    clientKeyPair: X25519KeyPair;
    clientId: string;
    clientName: string;
    routingEndpointId?: string;
    maxMessageBytes?: number;
  } | {
    mode: 'reconnect';
    deviceId: string;
    pinnedDaemonPublicKey: Uint8Array;
    clientKeyPair: X25519KeyPair;
    maxMessageBytes?: number;
  }) {
    this.mode = options.mode;
    this.maxMessageBytes = options.maxMessageBytes;
    if (options.mode === 'pairing') {
      validatePairingQrPayload(options.qr);
      this.deviceId = options.qr.deviceId;
      this.expectedDaemonKeyFp = options.qr.daemonKeyFp;
      this.pairingInfo = {
        inviteId: options.qr.inviteId,
        inviteSecret: options.qr.inviteSecret,
        clientId: options.clientId,
        clientName: options.clientName,
        ...(options.routingEndpointId ? { routingEndpointId: options.routingEndpointId } : {}),
      };
    } else {
      if (options.pinnedDaemonPublicKey.byteLength !== X25519_KEY_BYTES) {
        throw new Error('Pinned daemon public key must be 32 bytes');
      }
      this.deviceId = options.deviceId;
      this.pinnedDaemonPublicKey = Buffer.from(options.pinnedDaemonPublicKey);
    }
    this.handshake = new NoiseXXHandshake({
      role: 'initiator',
      staticKeyPair: options.clientKeyPair,
      prologue: buildHandshakePrologue(this.deviceId),
    });
  }

  getPhase(): PeerSessionPhase {
    return this.phase;
  }

  getDaemonPublicKey(): Buffer | null {
    return this.daemonPublicKey ? Buffer.from(this.daemonPublicKey) : null;
  }

  getVerificationCode(): string | null {
    return this.verificationCode;
  }

  getRevocationEpoch(): number | null {
    return this.revocationEpoch;
  }

  getRoomId(): string | null {
    return this.roomId;
  }

  /** Initiates Noise XX by emitting message 1 (`-> e`). */
  start(): Buffer {
    if (this.phase !== 'handshake' || !this.handshake || this.handshake.getAction() !== 'write') {
      throw new Error('E2EE client session already started');
    }
    return this.handshake.writeMessage();
  }

  receiveFrame(frame: Uint8Array): {
    outgoing: Buffer[];
    businessMessage?: Buffer;
    verificationCode?: string;
    authorized?: boolean;
  } {
    if (this.phase === 'closed') throw new Error('E2EE session is closed');

    if (this.phase === 'handshake') {
      const hs = this.handshake!;
      if (hs.getAction() !== 'read') {
        this.close();
        throw new Error('Unexpected client handshake state');
      }
      const payload = hs.readMessage(frame);
      if (payload.byteLength !== 0) {
        this.close();
        throw new Error('Unexpected non-empty Noise handshake payload');
      }
      const remoteStatic = hs.getRemoteStaticPublicKey();
      if (!remoteStatic) {
        this.close();
        throw new Error('Daemon static public key missing in handshake message 2');
      }
      // Verify Daemon identity BEFORE emitting message 3 (which reveals client static key).
      if (this.mode === 'pairing') {
        if (publicKeyFingerprint(remoteStatic) !== this.expectedDaemonKeyFp) {
          this.close();
          throw new Error('Daemon public key fingerprint does not match QR code');
        }
      } else if (!this.pinnedDaemonPublicKey || !constantTimeEqual(remoteStatic, this.pinnedDaemonPublicKey)) {
        this.close();
        throw new Error('Daemon public key does not match pinned identity');
      }
      this.daemonPublicKey = Buffer.from(remoteStatic);

      const msg3 = hs.writeMessage();
      const split = hs.split();
      this.handshake = null;
      this.transport = new EncryptedTransport({
        send: split.send,
        receive: split.receive,
        maxMessageBytes: this.maxMessageBytes,
      });

      if (this.mode === 'pairing') {
        const info = this.pairingInfo!;
        this.verificationCode = deriveVerificationCode(split.handshakeHash, Buffer.from(info.inviteId, 'utf8'));
        split.handshakeHash.fill(0);
        this.phase = 'awaiting_pair_decision';
        const pairRequest = this.transport.sealMessage(Buffer.from(JSON.stringify({
          type: 'pair_request',
          inviteId: info.inviteId,
          inviteSecret: info.inviteSecret,
          clientId: info.clientId,
          clientName: info.clientName,
          ...(info.routingEndpointId ? { routingEndpointId: info.routingEndpointId } : {}),
        }), 'utf8'));
        return { outgoing: [msg3, ...pairRequest], verificationCode: this.verificationCode };
      }

      split.handshakeHash.fill(0);
      this.phase = 'awaiting_auth_ok';
      return { outgoing: [msg3] };
    }

    const transport = this.transport;
    if (!transport) {
      this.close();
      throw new Error('Missing encrypted transport');
    }
    let message: Buffer | null;
    try {
      message = transport.openRecord(frame);
    } catch (error) {
      this.close();
      throw error;
    }
    if (!message) return { outgoing: [] };

    if (this.phase === 'awaiting_pair_decision' || this.phase === 'awaiting_auth_ok') {
      const parsed = JSON.parse(message.toString('utf8')) as Record<string, unknown>;
      if (parsed.type === 'pair_rejected') {
        const reason = typeof parsed.reason === 'string' ? parsed.reason : 'Pairing rejected';
        this.close();
        throw new Error(reason);
      }
      const expectedType = this.phase === 'awaiting_pair_decision' ? 'pair_accepted' : 'auth_ok';
      if (
        parsed.type !== expectedType ||
        parsed.deviceId !== this.deviceId ||
        typeof parsed.revocationEpoch !== 'number' ||
        typeof parsed.roomId !== 'string' ||
        !HEX_16.test(parsed.roomId)
      ) {
        this.close();
        throw new Error('Invalid authorization confirmation');
      }
      this.revocationEpoch = parsed.revocationEpoch;
      this.roomId = parsed.roomId;
      this.phase = 'authorized';
      return { outgoing: [], authorized: true };
    }

    return { outgoing: [], businessMessage: message };
  }

  sendBusinessMessage(plaintext: Uint8Array): Buffer[] {
    if (this.phase !== 'authorized' || !this.transport) {
      throw new Error('Cannot send business message before authorization');
    }
    return this.transport.sealMessage(plaintext);
  }

  close(): void {
    if (this.phase === 'closed') return;
    this.phase = 'closed';
    this.handshake?.destroy();
    this.handshake = null;
    this.transport?.close();
    this.transport = null;
  }
}

/**
 * Coordinates Daemon identity, invite lifecycle, active encrypted client sessions, and revocation.
 */
export class PairingManager {
  readonly deviceId: string;
  readonly fingerprint: string;
  private readonly keyPair: X25519KeyPair;
  private readonly store: PairingStore;
  private readonly activeSessions = new Map<string, Set<DaemonE2eeSession>>();

  constructor(options: {
    deviceId: string;
    keyPair: X25519KeyPair;
    store: PairingStore;
  }) {
    if (!HEX_16.test(options.deviceId)) throw new Error('Invalid device ID');
    this.deviceId = options.deviceId;
    this.keyPair = {
      publicKey: Buffer.from(options.keyPair.publicKey),
      secretKey: Buffer.from(options.keyPair.secretKey),
    };
    this.fingerprint = publicKeyFingerprint(this.keyPair.publicKey);
    this.store = options.store;
  }

  createInvite(options: { relayUrl: string; relayId?: string; ttlMs?: number }): { qr: PairingQrPayload; uri: string } {
    return this.store.createInvite({
      relayUrl: options.relayUrl,
      relayId: options.relayId,
      deviceId: this.deviceId,
      daemonPublicKey: this.keyPair.publicKey,
      ttlMs: options.ttlMs,
    });
  }

  openSession(mode: 'pairing' | 'reconnect', maxMessageBytes?: number, expectedRoomId?: string): DaemonE2eeSession {
    return new DaemonE2eeSession({
      mode,
      deviceId: this.deviceId,
      daemonKeyPair: this.keyPair,
      store: this.store,
      maxMessageBytes,
      expectedRoomId,
      onAuthorizedSession: (session, clientId) => {
        if (session.mode === 'pairing') {
          // Re-pairing replaces the previous authorization, including live relay and direct sessions.
          for (const active of [...(this.activeSessions.get(clientId) ?? [])]) active.close();
        }
        let set = this.activeSessions.get(clientId);
        if (!set) {
          set = new Set();
          this.activeSessions.set(clientId, set);
        }
        set.add(session);
      },
      onClosed: (session) => {
        for (const [clientId, set] of this.activeSessions.entries()) {
          if (set.delete(session) && set.size === 0) {
            this.activeSessions.delete(clientId);
          }
        }
      },
    });
  }

  revokeClient(clientId: string): { revoked: boolean; revocationEpoch: number; closedSessions: number; routingEndpointId?: string } {
    const result = this.store.revokeClient(clientId);
    return { ...result, closedSessions: this.closeClientSessions(clientId) };
  }

  deleteClient(clientId: string): { deleted: boolean; revocationEpoch: number; closedSessions: number; routingEndpointId?: string } {
    const result = this.store.deleteClient(clientId);
    return { ...result, closedSessions: this.closeClientSessions(clientId) };
  }

  clearRevokedClients(): { deletedCount: number; revocationEpoch: number } {
    return this.store.clearRevokedClients();
  }

  private closeClientSessions(clientId: string): number {
    const live = Array.from(this.activeSessions.get(clientId) ?? []);
    for (const session of live) {
      session.close();
    }
    return live.length;
  }

  listClients(): PairedClientRecord[] {
    return this.store.listClients();
  }

  close(): void {
    for (const set of this.activeSessions.values()) {
      for (const session of set) session.close();
    }
    this.activeSessions.clear();
    this.keyPair.publicKey.fill(0);
    this.keyPair.secretKey.fill(0);
  }
}
