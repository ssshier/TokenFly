import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  getCiphers,
  hkdfSync,
  timingSafeEqual,
  type KeyObject,
} from 'node:crypto';
import { chacha20poly1305 } from '@noble/ciphers/chacha.js';

export const NOISE_PROTOCOL_NAME = 'Noise_XX_25519_ChaChaPoly_SHA256';
export const X25519_KEY_BYTES = 32;
export const AEAD_TAG_BYTES = 16;
export const MAX_NOISE_NONCE = 0xffff_ffff_ffff_ffffn;

const X25519_SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex');
const X25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b656e04220420', 'hex');
const EMPTY_BUFFER = Buffer.alloc(0);
const ALL_ZERO_KEY = Buffer.alloc(X25519_KEY_BYTES, 0);
// Electron's BoringSSL-backed Node can omit this cipher even when Node itself is recent.
const HAS_NATIVE_CHACHA20_POLY1305 = getCiphers().includes('chacha20-poly1305');

export interface X25519KeyPair {
  publicKey: Buffer;
  secretKey: Buffer;
}

export type NoiseRole = 'initiator' | 'responder';
export type NoiseAction = 'write' | 'read' | 'split' | 'complete' | 'failed';

/** Generates an X25519 keypair and returns raw 32-byte public and secret keys. */
export function generateX25519KeyPair(): X25519KeyPair {
  const { publicKey, privateKey } = generateKeyPairSync('x25519');
  return {
    publicKey: exportRawPublicKey(publicKey),
    secretKey: exportRawSecretKey(privateKey),
  };
}

/** Derives the raw 32-byte X25519 public key from a raw 32-byte secret key. */
export function x25519PublicKeyFromSecret(secretKey: Uint8Array): Buffer {
  const key = importX25519SecretKey(secretKey);
  return exportRawPublicKey(createPublicKey(key));
}

/** Computes the SHA-256 hex fingerprint of a 32-byte X25519 public key. */
export function publicKeyFingerprint(publicKey: Uint8Array): string {
  assertKeyLength(publicKey, 'X25519 public key');
  return sha256(publicKey).toString('hex');
}

/**
 * Derives a 12-digit numeric SAS verification code (`XXXX-XXXX-XXXX`)
 * bound to the Noise handshake hash and pairing context.
 */
export function deriveVerificationCode(handshakeHash: Uint8Array, context: Uint8Array = EMPTY_BUFFER): string {
  if (handshakeHash.byteLength !== 32) {
    throw new Error('Noise handshake hash must be 32 bytes');
  }
  const okm = Buffer.from(hkdfSync('sha256', handshakeHash, context, Buffer.from('tokenfly-sas-v1', 'utf8'), 32));
  try {
    let value = 0n;
    for (const byte of okm) {
      value = (value << 8n) | BigInt(byte);
    }
    const digits = (value % 1_000_000_000_000n).toString(10).padStart(12, '0');
    return `${digits.slice(0, 4)}-${digits.slice(4, 8)}-${digits.slice(8, 12)}`;
  } finally {
    okm.fill(0);
  }
}

export function constantTimeEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false;
  return timingSafeEqual(left, right);
}

function assertKeyLength(bytes: Uint8Array, label: string): void {
  if (bytes.byteLength !== X25519_KEY_BYTES) {
    throw new Error(`${label} must be ${X25519_KEY_BYTES} bytes`);
  }
}

function importX25519PublicKey(raw: Uint8Array): KeyObject {
  assertKeyLength(raw, 'X25519 public key');
  return createPublicKey({
    key: Buffer.concat([X25519_SPKI_PREFIX, raw]),
    format: 'der',
    type: 'spki',
  });
}

function importX25519SecretKey(raw: Uint8Array): KeyObject {
  assertKeyLength(raw, 'X25519 secret key');
  return createPrivateKey({
    key: Buffer.concat([X25519_PKCS8_PREFIX, raw]),
    format: 'der',
    type: 'pkcs8',
  });
}

function exportRawPublicKey(key: KeyObject): Buffer {
  const der = key.export({ format: 'der', type: 'spki' });
  if (der.length !== X25519_SPKI_PREFIX.length + X25519_KEY_BYTES || !der.subarray(0, X25519_SPKI_PREFIX.length).equals(X25519_SPKI_PREFIX)) {
    throw new Error('Unexpected X25519 SPKI encoding');
  }
  return Buffer.from(der.subarray(X25519_SPKI_PREFIX.length));
}

function exportRawSecretKey(key: KeyObject): Buffer {
  const der = key.export({ format: 'der', type: 'pkcs8' });
  if (der.length !== X25519_PKCS8_PREFIX.length + X25519_KEY_BYTES || !der.subarray(0, X25519_PKCS8_PREFIX.length).equals(X25519_PKCS8_PREFIX)) {
    throw new Error('Unexpected X25519 PKCS8 encoding');
  }
  return Buffer.from(der.subarray(X25519_PKCS8_PREFIX.length));
}

function x25519(secretKey: Uint8Array, remotePublicKey: Uint8Array): Buffer {
  const shared = diffieHellman({
    privateKey: importX25519SecretKey(secretKey),
    publicKey: importX25519PublicKey(remotePublicKey),
  });
  // Reject low-order / all-zero shared secrets per RFC 7748 §6.1.
  if (timingSafeEqual(shared, ALL_ZERO_KEY)) {
    shared.fill(0);
    throw new Error('Invalid X25519 shared secret');
  }
  return shared;
}

function sha256(data: Uint8Array): Buffer {
  return createHash('sha256').update(data).digest();
}

function hmacSha256(key: Uint8Array, ...chunks: Uint8Array[]): Buffer {
  const mac = createHmac('sha256', key);
  for (const chunk of chunks) mac.update(chunk);
  return mac.digest();
}

function noiseHkdf(chainingKey: Uint8Array, inputKeyMaterial: Uint8Array, outputs: 2 | 3): [Buffer, Buffer, Buffer?] {
  const tempKey = hmacSha256(chainingKey, inputKeyMaterial);
  try {
    const out1 = hmacSha256(tempKey, Buffer.from([0x01]));
    const out2 = hmacSha256(tempKey, out1, Buffer.from([0x02]));
    if (outputs === 2) return [out1, out2];
    const out3 = hmacSha256(tempKey, out2, Buffer.from([0x03]));
    return [out1, out2, out3];
  } finally {
    tempKey.fill(0);
  }
}

function encodeNoiseNonce(counter: bigint): Buffer {
  if (counter < 0n || counter >= MAX_NOISE_NONCE) {
    throw new Error('Noise nonce exhausted; re-handshake required');
  }
  const nonce = Buffer.alloc(12);
  nonce.writeBigUInt64LE(counter, 4);
  return nonce;
}

function aeadEncrypt(key: Uint8Array, counter: bigint, ad: Uint8Array, plaintext: Uint8Array): Buffer {
  const nonce = encodeNoiseNonce(counter);
  if (!HAS_NATIVE_CHACHA20_POLY1305) {
    return Buffer.from(chacha20poly1305(key, nonce, ad).encrypt(plaintext));
  }
  const cipher = createCipheriv('chacha20-poly1305', key, nonce, { authTagLength: AEAD_TAG_BYTES });
  cipher.setAAD(ad, { plaintextLength: plaintext.byteLength });
  const encrypted = cipher.update(plaintext);
  const final = cipher.final();
  const tag = cipher.getAuthTag();
  return Buffer.concat([encrypted, final, tag]);
}

function aeadDecrypt(key: Uint8Array, counter: bigint, ad: Uint8Array, ciphertext: Uint8Array): Buffer {
  if (ciphertext.byteLength < AEAD_TAG_BYTES) {
    throw new Error('Ciphertext shorter than authentication tag');
  }
  const nonce = encodeNoiseNonce(counter);
  if (!HAS_NATIVE_CHACHA20_POLY1305) {
    return Buffer.from(chacha20poly1305(key, nonce, ad).decrypt(ciphertext));
  }
  const body = ciphertext.subarray(0, ciphertext.byteLength - AEAD_TAG_BYTES);
  const tag = ciphertext.subarray(ciphertext.byteLength - AEAD_TAG_BYTES);
  const decipher = createDecipheriv('chacha20-poly1305', key, nonce, { authTagLength: AEAD_TAG_BYTES });
  decipher.setAAD(ad, { plaintextLength: body.byteLength });
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(body), decipher.final()]);
}

/**
 * Stateful Noise CipherState for ChaChaPoly with strict 64-bit nonce overflow protection.
 */
export class NoiseCipherState {
  private key: Buffer | null;
  private nonce = 0n;

  constructor(key: Uint8Array | null) {
    this.key = key ? Buffer.from(key) : null;
    if (this.key && this.key.byteLength !== 32) {
      this.key.fill(0);
      throw new Error('Noise cipher key must be 32 bytes');
    }
  }

  hasKey(): boolean {
    return this.key !== null;
  }

  /** Exposed only for testing nonce exhaustion boundaries; never call in production. */
  setNonceForTest(nonce: bigint): void {
    if (nonce < 0n || nonce > MAX_NOISE_NONCE) {
      throw new Error('Invalid nonce');
    }
    this.nonce = nonce;
  }

  encryptWithAd(ad: Uint8Array, plaintext: Uint8Array): Buffer {
    if (!this.key) return Buffer.from(plaintext);
    const out = aeadEncrypt(this.key, this.nonce, ad, plaintext);
    this.nonce += 1n;
    return out;
  }

  decryptWithAd(ad: Uint8Array, ciphertext: Uint8Array): Buffer {
    if (!this.key) return Buffer.from(ciphertext);
    const out = aeadDecrypt(this.key, this.nonce, ad, ciphertext);
    this.nonce += 1n;
    return out;
  }

  destroy(): void {
    this.key?.fill(0);
    this.key = null;
    this.nonce = 0n;
  }
}

export interface NoiseSplitResult {
  send: NoiseCipherState;
  receive: NoiseCipherState;
  handshakeHash: Buffer;
}

export interface NoiseHandshakeOptions {
  role: NoiseRole;
  staticKeyPair: X25519KeyPair;
  prologue?: Uint8Array;
  /** Optional deterministic ephemeral keypair for test-vector verification only. */
  fixedEphemeralKeyPair?: X25519KeyPair;
}

/**
 * Spec-compliant `Noise_XX_25519_ChaChaPoly_SHA256` handshake state machine.
 */
export class NoiseXXHandshake {
  readonly role: NoiseRole;
  private ck: Buffer;
  private h: Buffer;
  private cipher: NoiseCipherState;
  private readonly localStatic: X25519KeyPair;
  private readonly fixedEphemeral?: X25519KeyPair;
  private ephemeral: X25519KeyPair | null = null;
  private remoteEphemeral: Buffer | null = null;
  private remoteStatic: Buffer | null = null;
  private step = 0;
  private failed = false;
  private destroyed = false;

  constructor(options: NoiseHandshakeOptions) {
    assertKeyLength(options.staticKeyPair.publicKey, 'Local static public key');
    assertKeyLength(options.staticKeyPair.secretKey, 'Local static secret key');
    if (options.fixedEphemeralKeyPair) {
      assertKeyLength(options.fixedEphemeralKeyPair.publicKey, 'Fixed ephemeral public key');
      assertKeyLength(options.fixedEphemeralKeyPair.secretKey, 'Fixed ephemeral secret key');
      this.fixedEphemeral = {
        publicKey: Buffer.from(options.fixedEphemeralKeyPair.publicKey),
        secretKey: Buffer.from(options.fixedEphemeralKeyPair.secretKey),
      };
    }

    this.role = options.role;
    this.localStatic = {
      publicKey: Buffer.from(options.staticKeyPair.publicKey),
      secretKey: Buffer.from(options.staticKeyPair.secretKey),
    };

    // Noise spec §5.2: if protocol_name <= HASHLEN (32), zero-pad to 32 bytes; else HASH(protocol_name).
    const protocolBytes = Buffer.from(NOISE_PROTOCOL_NAME, 'ascii');
    if (protocolBytes.byteLength <= 32) {
      this.h = Buffer.alloc(32);
      protocolBytes.copy(this.h);
    } else {
      this.h = sha256(protocolBytes);
    }
    this.ck = Buffer.from(this.h);
    this.cipher = new NoiseCipherState(null);
    this.mixHash(options.prologue ?? EMPTY_BUFFER);
  }

  getAction(): NoiseAction {
    if (this.failed) return 'failed';
    if (this.destroyed) return 'complete';
    if (this.step >= 3) return 'split';
    const isInitiatorTurn = this.step % 2 === 0;
    const isMyWrite = (this.role === 'initiator') === isInitiatorTurn;
    return isMyWrite ? 'write' : 'read';
  }

  /** Returns a copy of the peer's static X25519 public key once received, or null. */
  getRemoteStaticPublicKey(): Buffer | null {
    return this.remoteStatic ? Buffer.from(this.remoteStatic) : null;
  }

  /** Writes the next handshake message (`-> e`, `<- e, ee, s, es`, or `-> s, se`). */
  writeMessage(payload: Uint8Array = EMPTY_BUFFER): Buffer {
    if (this.getAction() !== 'write') {
      throw new Error(`Cannot write handshake message in state ${this.getAction()}`);
    }
    try {
      const chunks: Buffer[] = [];
      if (this.step === 0) {
        // Message 1 (initiator): -> e
        this.ephemeral = this.allocateEphemeral();
        this.mixHash(this.ephemeral.publicKey);
        chunks.push(Buffer.from(this.ephemeral.publicKey));
        chunks.push(this.encryptAndHash(payload));
      } else if (this.step === 1) {
        // Message 2 (responder): <- e, ee, s, es
        if (!this.remoteEphemeral) throw new Error('Missing initiator ephemeral key');
        this.ephemeral = this.allocateEphemeral();
        this.mixHash(this.ephemeral.publicKey);
        chunks.push(Buffer.from(this.ephemeral.publicKey));

        this.mixKeyDh(this.ephemeral.secretKey, this.remoteEphemeral);
        chunks.push(this.encryptAndHash(this.localStatic.publicKey));
        this.mixKeyDh(this.localStatic.secretKey, this.remoteEphemeral);
        chunks.push(this.encryptAndHash(payload));
      } else if (this.step === 2) {
        // Message 3 (initiator): -> s, se
        if (!this.remoteEphemeral) throw new Error('Missing responder ephemeral key');
        chunks.push(this.encryptAndHash(this.localStatic.publicKey));
        this.mixKeyDh(this.localStatic.secretKey, this.remoteEphemeral);
        chunks.push(this.encryptAndHash(payload));
      }
      this.step += 1;
      return Buffer.concat(chunks);
    } catch (error) {
      this.fail();
      throw error;
    }
  }

  /** Reads and authenticates the next handshake message, returning any decrypted payload. */
  readMessage(message: Uint8Array): Buffer {
    if (this.getAction() !== 'read') {
      throw new Error(`Cannot read handshake message in state ${this.getAction()}`);
    }
    try {
      let offset = 0;
      const take = (bytes: number): Uint8Array => {
        if (offset + bytes > message.byteLength) {
          throw new Error('Truncated Noise handshake message');
        }
        const slice = message.subarray(offset, offset + bytes);
        offset += bytes;
        return slice;
      };

      let payload: Buffer = Buffer.alloc(0);
      if (this.step === 0) {
        // Message 1 (responder reads): -> e
        const re = Buffer.from(take(X25519_KEY_BYTES));
        this.remoteEphemeral = re;
        this.mixHash(re);
        payload = this.decryptAndHash(message.subarray(offset));
      } else if (this.step === 1) {
        // Message 2 (initiator reads): <- e, ee, s, es
        if (!this.ephemeral) throw new Error('Missing initiator ephemeral key');
        const re = Buffer.from(take(X25519_KEY_BYTES));
        this.remoteEphemeral = re;
        this.mixHash(re);
        this.mixKeyDh(this.ephemeral.secretKey, re);

        const encryptedStaticLen = X25519_KEY_BYTES + (this.cipher.hasKey() ? AEAD_TAG_BYTES : 0);
        this.remoteStatic = this.decryptAndHash(take(encryptedStaticLen));
        this.mixKeyDh(this.ephemeral.secretKey, this.remoteStatic);
        payload = this.decryptAndHash(message.subarray(offset));
      } else if (this.step === 2) {
        // Message 3 (responder reads): -> s, se
        if (!this.ephemeral) throw new Error('Missing responder ephemeral key');
        const encryptedStaticLen = X25519_KEY_BYTES + (this.cipher.hasKey() ? AEAD_TAG_BYTES : 0);
        this.remoteStatic = this.decryptAndHash(take(encryptedStaticLen));
        this.mixKeyDh(this.ephemeral.secretKey, this.remoteStatic);
        payload = this.decryptAndHash(message.subarray(offset));
      }
      this.step += 1;
      return payload;
    } catch (error) {
      this.fail();
      throw error;
    }
  }

  /** Splits completed handshake into directional transport CipherStates and wipes handshake secrets. */
  split(): NoiseSplitResult {
    if (this.getAction() !== 'split') {
      throw new Error(`Cannot split Noise handshake in state ${this.getAction()}`);
    }
    const [k1, k2] = noiseHkdf(this.ck, EMPTY_BUFFER, 2);
    const c1 = new NoiseCipherState(k1);
    const c2 = new NoiseCipherState(k2);
    k1.fill(0);
    k2.fill(0);
    const handshakeHash = Buffer.from(this.h);
    this.destroy();
    return this.role === 'initiator'
      ? { send: c1, receive: c2, handshakeHash }
      : { send: c2, receive: c1, handshakeHash };
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.ck.fill(0);
    this.h.fill(0);
    this.cipher.destroy();
    this.localStatic.publicKey.fill(0);
    this.localStatic.secretKey.fill(0);
    if (this.fixedEphemeral) {
      this.fixedEphemeral.publicKey.fill(0);
      this.fixedEphemeral.secretKey.fill(0);
    }
    if (this.ephemeral) {
      this.ephemeral.publicKey.fill(0);
      this.ephemeral.secretKey.fill(0);
      this.ephemeral = null;
    }
    this.remoteEphemeral?.fill(0);
    this.remoteEphemeral = null;
  }

  private fail(): void {
    this.failed = true;
    this.destroy();
  }

  private allocateEphemeral(): X25519KeyPair {
    if (this.fixedEphemeral) {
      return {
        publicKey: Buffer.from(this.fixedEphemeral.publicKey),
        secretKey: Buffer.from(this.fixedEphemeral.secretKey),
      };
    }
    return generateX25519KeyPair();
  }

  private mixHash(data: Uint8Array): void {
    this.h = createHash('sha256').update(this.h).update(data).digest();
  }

  private mixKey(inputKeyMaterial: Uint8Array): void {
    const [newCk, tempK] = noiseHkdf(this.ck, inputKeyMaterial, 2);
    this.ck.fill(0);
    this.ck = newCk;
    this.cipher.destroy();
    this.cipher = new NoiseCipherState(tempK);
    tempK.fill(0);
  }

  private mixKeyDh(secretKey: Uint8Array, remotePublicKey: Uint8Array): void {
    const shared = x25519(secretKey, remotePublicKey);
    try {
      this.mixKey(shared);
    } finally {
      shared.fill(0);
    }
  }

  private encryptAndHash(plaintext: Uint8Array): Buffer {
    const ciphertext = this.cipher.encryptWithAd(this.h, plaintext);
    this.mixHash(ciphertext);
    return ciphertext;
  }

  private decryptAndHash(ciphertext: Uint8Array): Buffer {
    const plaintext = this.cipher.decryptWithAd(this.h, ciphertext);
    this.mixHash(ciphertext);
    return plaintext;
  }
}
