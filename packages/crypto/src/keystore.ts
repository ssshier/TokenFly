import { execFileSync } from 'node:child_process';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  constantTimeEqual,
  generateX25519KeyPair,
  publicKeyFingerprint,
  x25519PublicKeyFromSecret,
  type X25519KeyPair,
} from './noise.ts';

export type KeyStorageMode = 'macos-keychain' | 'master-key-encrypted' | 'ephemeral-memory';

export interface DaemonIdentity {
  deviceId: string;
  keyPair: X25519KeyPair;
  fingerprint: string;
  storageMode: KeyStorageMode;
}

export interface KeychainBackend {
  getSecret(service: string, account: string): string | null;
  setSecret(service: string, account: string, secret: string): void;
}

const DEVICE_ID_REGEX = /^[0-9a-f]{32}$/;
const KEYCHAIN_SERVICE = 'com.tokenfly.daemon.e2ee.v1';

interface StoredIdentityMetadata {
  version: 1;
  deviceId: string;
  publicKeyHex: string;
  storageMode: 'macos-keychain' | 'master-key-encrypted';
  wrappedSecretHex?: string;
}

/**
 * Loads or creates the Daemon's X25519 static identity.
 * Never silently falls back to writing plaintext secret keys on disk.
 */
export function loadOrCreateDaemonIdentity(options: {
  directory?: string;
  masterKey?: Uint8Array;
  useOsKeychain?: boolean;
  keychainBackend?: KeychainBackend;
  allowEphemeral?: boolean;
}): DaemonIdentity {
  if (options.masterKey !== undefined) {
    if (options.masterKey.byteLength !== 32) {
      throw new Error('Master key must be 32 bytes');
    }
    if (!options.directory) {
      throw new Error('A data directory is required for master-key-encrypted identity storage');
    }
    return loadOrCreateEncryptedFileIdentity(options.directory, options.masterKey);
  }

  if (options.useOsKeychain) {
    if (!options.directory) {
      throw new Error('A data directory is required for keychain identity metadata');
    }
    const backend = options.keychainBackend ?? createDefaultMacOsKeychainBackend();
    return loadOrCreateKeychainIdentity(options.directory, backend);
  }

  if (options.allowEphemeral) {
    const keyPair = generateX25519KeyPair();
    return {
      deviceId: randomBytes(16).toString('hex'),
      keyPair,
      fingerprint: publicKeyFingerprint(keyPair.publicKey),
      storageMode: 'ephemeral-memory',
    };
  }

  throw new Error('Secure key storage is required: provide a 32-byte masterKey, enable OS keychain, or opt into ephemeral-memory mode');
}

function loadOrCreateEncryptedFileIdentity(directory: string, masterKey: Uint8Array): DaemonIdentity {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const filePath = join(directory, 'daemon-identity.json');
  if (existsSync(filePath)) {
    const metadata = readMetadata(filePath);
    if (metadata.storageMode !== 'master-key-encrypted' || !metadata.wrappedSecretHex) {
      throw new Error(`Identity storage mode mismatch (${metadata.storageMode})`);
    }
    const secretKey = unwrapSecret(masterKey, metadata.deviceId, Buffer.from(metadata.wrappedSecretHex, 'hex'));
    const derivedPublic = x25519PublicKeyFromSecret(secretKey);
    const expectedPublic = Buffer.from(metadata.publicKeyHex, 'hex');
    if (!constantTimeEqual(derivedPublic, expectedPublic)) {
      secretKey.fill(0);
      throw new Error('Decrypted identity secret does not match stored public key');
    }
    return {
      deviceId: metadata.deviceId,
      keyPair: { publicKey: derivedPublic, secretKey },
      fingerprint: publicKeyFingerprint(derivedPublic),
      storageMode: 'master-key-encrypted',
    };
  }

  const deviceId = randomBytes(16).toString('hex');
  const keyPair = generateX25519KeyPair();
  const wrapped = wrapSecret(masterKey, deviceId, keyPair.secretKey);
  const metadata: StoredIdentityMetadata = {
    version: 1,
    deviceId,
    publicKeyHex: keyPair.publicKey.toString('hex'),
    storageMode: 'master-key-encrypted',
    wrappedSecretHex: wrapped.toString('hex'),
  };
  writeSecureFile(filePath, JSON.stringify(metadata, null, 2));
  return {
    deviceId,
    keyPair,
    fingerprint: publicKeyFingerprint(keyPair.publicKey),
    storageMode: 'master-key-encrypted',
  };
}

function loadOrCreateKeychainIdentity(directory: string, backend: KeychainBackend): DaemonIdentity {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const filePath = join(directory, 'daemon-identity.json');
  if (existsSync(filePath)) {
    const metadata = readMetadata(filePath);
    if (metadata.storageMode !== 'macos-keychain') {
      throw new Error(`Identity storage mode mismatch (${metadata.storageMode})`);
    }
    const encoded = backend.getSecret(KEYCHAIN_SERVICE, metadata.deviceId);
    if (!encoded || !/^[0-9a-f]{64}$/i.test(encoded.trim())) {
      throw new Error('Daemon identity key is missing or invalid in OS keychain');
    }
    const secretKey = Buffer.from(encoded.trim(), 'hex');
    const derivedPublic = x25519PublicKeyFromSecret(secretKey);
    const expectedPublic = Buffer.from(metadata.publicKeyHex, 'hex');
    if (!constantTimeEqual(derivedPublic, expectedPublic)) {
      secretKey.fill(0);
      throw new Error('Keychain identity secret does not match stored public key');
    }
    return {
      deviceId: metadata.deviceId,
      keyPair: { publicKey: derivedPublic, secretKey },
      fingerprint: publicKeyFingerprint(derivedPublic),
      storageMode: 'macos-keychain',
    };
  }

  const deviceId = randomBytes(16).toString('hex');
  const keyPair = generateX25519KeyPair();
  backend.setSecret(KEYCHAIN_SERVICE, deviceId, keyPair.secretKey.toString('hex'));
  const metadata: StoredIdentityMetadata = {
    version: 1,
    deviceId,
    publicKeyHex: keyPair.publicKey.toString('hex'),
    storageMode: 'macos-keychain',
  };
  writeSecureFile(filePath, JSON.stringify(metadata, null, 2));
  return {
    deviceId,
    keyPair,
    fingerprint: publicKeyFingerprint(keyPair.publicKey),
    storageMode: 'macos-keychain',
  };
}

function createDefaultMacOsKeychainBackend(): KeychainBackend {
  if (process.platform !== 'darwin') {
    throw new Error(`OS keychain backend is unavailable on ${process.platform}`);
  }
  return {
    getSecret(service: string, account: string): string | null {
      try {
        return execFileSync('security', ['find-generic-password', '-s', service, '-a', account, '-w'], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        }).trim();
      } catch {
        return null;
      }
    },
    setSecret(service: string, account: string, secret: string): void {
      execFileSync('security', ['add-generic-password', '-U', '-s', service, '-a', account, '-w', secret], {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    },
  };
}

function readMetadata(filePath: string): StoredIdentityMetadata {
  const parsed: unknown = JSON.parse(readFileSync(filePath, 'utf8'));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Invalid daemon identity metadata');
  }
  const value = parsed as Record<string, unknown>;
  if (
    value.version !== 1 ||
    typeof value.deviceId !== 'string' || !DEVICE_ID_REGEX.test(value.deviceId) ||
    typeof value.publicKeyHex !== 'string' || !/^[0-9a-f]{64}$/.test(value.publicKeyHex) ||
    (value.storageMode !== 'macos-keychain' && value.storageMode !== 'master-key-encrypted')
  ) {
    throw new Error('Invalid daemon identity metadata');
  }
  if (value.wrappedSecretHex !== undefined && typeof value.wrappedSecretHex !== 'string') {
    throw new Error('Invalid daemon identity metadata');
  }
  return value as unknown as StoredIdentityMetadata;
}

function wrapSecret(masterKey: Uint8Array, deviceId: string, secretKey: Uint8Array): Buffer {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', masterKey, nonce);
  cipher.setAAD(Buffer.from(`tokenfly-daemon-identity-v1:${deviceId}`, 'utf8'));
  const encrypted = Buffer.concat([cipher.update(secretKey), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), encrypted]);
}

function unwrapSecret(masterKey: Uint8Array, deviceId: string, blob: Uint8Array): Buffer {
  const bytes = Buffer.from(blob);
  if (bytes.length !== 12 + 16 + 32) {
    throw new Error('Invalid wrapped identity secret');
  }
  const decipher = createDecipheriv('aes-256-gcm', masterKey, bytes.subarray(0, 12));
  decipher.setAAD(Buffer.from(`tokenfly-daemon-identity-v1:${deviceId}`, 'utf8'));
  decipher.setAuthTag(bytes.subarray(12, 28));
  return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]);
}

function writeSecureFile(filePath: string, content: string): void {
  const fd = openSync(filePath, 'w', 0o600);
  try {
    writeFileSync(fd, content, 'utf8');
  } finally {
    closeSync(fd);
  }
}
