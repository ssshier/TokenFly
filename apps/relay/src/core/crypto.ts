/**
 * Runtime-agnostic Web Crypto primitives for TokenFly Relay.
 * Works identically on Node.js (>=24) and Cloudflare Workers without Node-only imports.
 */

const textEncoder = new TextEncoder();

export const HEX_8 = /^[0-9a-f]{16}$/;
export const HEX_16 = /^[0-9a-f]{32}$/;
export const HEX_32 = /^[0-9a-f]{64}$/;
export const P256_PUBLIC = /^04[0-9a-f]{128}$/;
export const P256_SIGNATURE = /^(?:[0-9a-f]{2}){8,72}$/;

/**
 * Cloudflare Workers caps Web Crypto PBKDF2 at 100,000 iterations.
 * Using 100,000 iterations gives strong password stretching while staying
 * 100% portable between Cloudflare Workers and Node.js.
 */
export const PBKDF2_ITERATIONS = 100_000;
export const PBKDF2_PREFIX = 'pbkdf2$';

export function utf8ToBytes(value: string): Uint8Array<ArrayBuffer> {
  const encoded = textEncoder.encode(value);
  const copy = new Uint8Array(new ArrayBuffer(encoded.byteLength));
  copy.set(encoded);
  return copy;
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i]!.toString(16).padStart(2, '0');
  }
  return out;
}

export function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  if (hex.length % 2 !== 0 || !/^[0-9a-f]*$/i.test(hex)) {
    throw new Error('Invalid hex string');
  }
  const out = new Uint8Array(new ArrayBuffer(hex.length / 2));
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary);
}

export function toArrayBufferBytes(input: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(input.byteLength));
  out.set(input);
  return out;
}

export function randomHex(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

export function constantTimeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  let diff = 0;
  for (let i = 0; i < a.byteLength; i += 1) {
    diff |= a[i]! ^ b[i]!;
  }
  return diff === 0;
}

export function constantTimeEqualString(a: string, b: string): boolean {
  return constantTimeEqualBytes(utf8ToBytes(a), utf8ToBytes(b));
}

export async function sha256Hex(input: string | Uint8Array): Promise<string> {
  const data = typeof input === 'string' ? utf8ToBytes(input) : toArrayBufferBytes(input);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return bytesToHex(new Uint8Array(digest));
}

export async function hmacSha1Base64(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    utf8ToBytes(secret),
    { name: 'HMAC', hash: 'SHA-1' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, utf8ToBytes(message));
  return bytesToBase64(new Uint8Array(sig));
}

export const CONFIG_SECRET_ENC_PREFIX = 'enc:v1:';
const CONFIG_SECRET_AAD = utf8ToBytes('tokenfly-relay-v1:config-secret');

export function parseConfigEncryptionKey(raw?: string): Uint8Array<ArrayBuffer> | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  if (HEX_32.test(trimmed.toLowerCase())) {
    return hexToBytes(trimmed.toLowerCase());
  }
  if (/^[A-Za-z0-9+/]{43}=$/.test(trimmed)) {
    const bin = atob(trimmed);
    const out = new Uint8Array(new ArrayBuffer(bin.length));
    for (let i = 0; i < bin.length; i += 1) {
      out[i] = bin.charCodeAt(i);
    }
    if (out.byteLength === 32) return out;
  }
  throw new Error('TOKENFLY_RELAY_CONFIG_KEY must be a 32-byte hex (64 chars) or base64 (44 chars) key');
}

export async function encryptConfigSecret(key: Uint8Array, plaintext: string): Promise<string> {
  const iv = new Uint8Array(new ArrayBuffer(12));
  crypto.getRandomValues(iv);
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    toArrayBufferBytes(key),
    { name: 'AES-GCM' },
    false,
    ['encrypt'],
  );
  const cipherAndTag = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: CONFIG_SECRET_AAD, tagLength: 128 },
      cryptoKey,
      utf8ToBytes(plaintext),
    ),
  );
  return `${CONFIG_SECRET_ENC_PREFIX}${bytesToHex(iv)}:${bytesToHex(cipherAndTag)}`;
}

export async function decryptConfigSecret(key: Uint8Array | undefined, stored: string): Promise<string | undefined> {
  if (!stored.startsWith(CONFIG_SECRET_ENC_PREFIX)) return stored;
  if (!key) return undefined;
  const rest = stored.slice(CONFIG_SECRET_ENC_PREFIX.length);
  const parts = rest.split(':');
  if (parts.length !== 2 || parts[0]!.length !== 24 || parts[1]!.length < 32) return undefined;
  try {
    const iv = hexToBytes(parts[0]!);
    const cipherAndTag = hexToBytes(parts[1]!);
    const cryptoKey = await crypto.subtle.importKey(
      'raw',
      toArrayBufferBytes(key),
      { name: 'AES-GCM' },
      false,
      ['decrypt'],
    );
    const plaintext = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv, additionalData: CONFIG_SECRET_AAD, tagLength: 128 },
      cryptoKey,
      cipherAndTag,
    );
    return new TextDecoder().decode(plaintext);
  } catch {
    return undefined;
  }
}

export async function hashPasswordPbkdf2(
  password: string,
  salt = randomHex(16),
  iterations = PBKDF2_ITERATIONS,
): Promise<{ salt: string; hash: string }> {
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    utf8ToBytes(password),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const derived = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: utf8ToBytes(salt),
      iterations,
      hash: 'SHA-256',
    },
    keyMaterial,
    256,
  );
  return {
    salt,
    hash: `${PBKDF2_PREFIX}${iterations}$${bytesToHex(new Uint8Array(derived))}`,
  };
}

export async function verifyPasswordPbkdf2(
  password: string,
  salt: string,
  storedHash: string,
): Promise<boolean> {
  if (!storedHash.startsWith(PBKDF2_PREFIX)) return false;
  const parts = storedHash.split('$');
  if (parts.length !== 3) return false;
  const iterations = Number(parts[1]);
  const expectedHex = parts[2] ?? '';
  if (!Number.isSafeInteger(iterations) || iterations < 10_000 || iterations > PBKDF2_ITERATIONS) {
    return false;
  }
  if (!HEX_32.test(expectedHex)) return false;
  const { hash } = await hashPasswordPbkdf2(password, salt, iterations);
  return constantTimeEqualString(hash, storedHash);
}

/**
 * Converts an ASN.1 DER-encoded ECDSA P-256 signature to the IEEE P1363
 * 64-byte raw `(r || s)` format required by Web Crypto `crypto.subtle.verify`.
 */
export function derToRawEcdsaP256(der: Uint8Array): Uint8Array<ArrayBuffer> | null {
  if (der.length < 8 || der[0] !== 0x30) return null;
  let offset = 1;
  let seqLen = der[offset++]!;
  if (seqLen & 0x80) {
    const lenBytes = seqLen & 0x7f;
    if (lenBytes === 0 || lenBytes > 2 || offset + lenBytes > der.length) return null;
    seqLen = 0;
    for (let i = 0; i < lenBytes; i += 1) {
      seqLen = (seqLen << 8) | der[offset++]!;
    }
  }
  if (offset + seqLen !== der.length) return null;

  const readInt = (): Uint8Array | null => {
    if (offset + 2 > der.length || der[offset++] !== 0x02) return null;
    const len = der[offset++]!;
    if (len === 0 || offset + len > der.length) return null;
    const slice = der.subarray(offset, offset + len);
    offset += len;
    // Strip optional leading 0x00 sign byte
    let start = 0;
    while (start < slice.length - 1 && slice[start] === 0x00) {
      start += 1;
    }
    const trimmed = slice.subarray(start);
    if (trimmed.length > 32) return null;
    return trimmed;
  };

  const r = readInt();
  const s = readInt();
  if (!r || !s || offset !== der.length) return null;

  const raw = new Uint8Array(new ArrayBuffer(64));
  raw.set(r, 32 - r.length);
  raw.set(s, 64 - s.length);
  return raw;
}

export async function verifyP256Proof(
  publicKey: Uint8Array,
  signatureHex: string,
  message: Uint8Array,
): Promise<boolean> {
  if (publicKey.byteLength !== 65 || publicKey[0] !== 4 || !P256_SIGNATURE.test(signatureHex)) {
    return false;
  }
  const der = hexToBytes(signatureHex);
  const rawSig = derToRawEcdsaP256(der);
  if (!rawSig) return false;
  try {
    const key = await crypto.subtle.importKey(
      'raw',
      toArrayBufferBytes(publicKey),
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify'],
    );
    return await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      key,
      rawSig,
      toArrayBufferBytes(message),
    );
  } catch {
    return false;
  }
}

export type RelayRole = 'a' | 'b';

export function registrationProofBytes(
  relayId: string,
  endpointId: string,
  publicKey: string,
  challengeId: string,
  nonce: string,
): Uint8Array<ArrayBuffer> {
  if (!HEX_16.test(relayId) || !HEX_16.test(endpointId) || !P256_PUBLIC.test(publicKey) || !HEX_16.test(challengeId) || !HEX_32.test(nonce)) {
    throw new Error('Invalid proof fields');
  }
  return utf8ToBytes(`tokenfly-relay-v1\n${relayId}\nregister\n${endpointId}\n${publicKey}\n${challengeId}\n${nonce}\n`);
}

export function connectionProofBytes(
  relayId: string,
  endpointId: string,
  roomId: string,
  role: RelayRole,
  challengeId: string,
  nonce: string,
): Uint8Array<ArrayBuffer> {
  if (!HEX_16.test(relayId) || !HEX_16.test(endpointId) || !HEX_16.test(roomId) || (role !== 'a' && role !== 'b') || !HEX_16.test(challengeId) || !HEX_32.test(nonce)) {
    throw new Error('Invalid proof fields');
  }
  return utf8ToBytes(`tokenfly-relay-v1\n${relayId}\nconnect\n${endpointId}\n${roomId}\n${role}\n${challengeId}\n${nonce}\n`);
}

export function directConnectionProofBytes(
  relayId: string,
  endpointId: string,
  roomId: string,
  role: RelayRole,
  timestampSec: number,
  clientNonce: string,
): Uint8Array<ArrayBuffer> {
  if (!HEX_16.test(relayId) || !HEX_16.test(endpointId) || !HEX_16.test(roomId) || (role !== 'a' && role !== 'b') || !Number.isSafeInteger(timestampSec) || timestampSec <= 0 || !HEX_16.test(clientNonce)) {
    throw new Error('Invalid direct proof fields');
  }
  return utf8ToBytes(`tokenfly-relay-v1\n${relayId}\nconnect-direct\n${endpointId}\n${roomId}\n${role}\n${timestampSec}\n${clientNonce}\n`);
}

export function multiplexConnectionProofBytes(
  relayId: string,
  endpointId: string,
  timestampSec: number,
  clientNonce: string,
): Uint8Array<ArrayBuffer> {
  if (!HEX_16.test(relayId) || !HEX_16.test(endpointId) || !Number.isSafeInteger(timestampSec) || timestampSec <= 0 || !HEX_16.test(clientNonce)) {
    throw new Error('Invalid multiplex proof fields');
  }
  return utf8ToBytes(`tokenfly-relay-v1\n${relayId}\nmultiplex\n${endpointId}\n${timestampSec}\n${clientNonce}\n`);
}

export function iceConfigProofBytes(
  relayId: string,
  endpointId: string,
  timestampSec: number,
  clientNonce: string,
): Uint8Array<ArrayBuffer> {
  if (!HEX_16.test(relayId) || !HEX_16.test(endpointId) || !Number.isSafeInteger(timestampSec) || timestampSec <= 0 || !HEX_16.test(clientNonce)) {
    throw new Error('Invalid ICE config proof fields');
  }
  return utf8ToBytes(`tokenfly-relay-v1\n${relayId}\nice-config\n${endpointId}\n${timestampSec}\n${clientNonce}\n`);
}
