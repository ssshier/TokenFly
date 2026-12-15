import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  clearSavedRelayCredentials,
  getEncryptedRelayCredentialsPath,
  getRelayCredentialsPath,
  loadSavedRelayCredentials,
  saveRelayCredentials,
} from '../../apps/tokenfly/src/config.ts';
import {
  CONFIG_SECRET_ENC_PREFIX,
  decryptConfigSecret,
  encryptConfigSecret,
  parseConfigEncryptionKey,
} from '../../apps/relay/src/core/crypto.ts';
import { RelayIdentityStore } from '../../apps/relay/src/identity-store.ts';

function fakeP256PublicKey(): Buffer {
  const buf = randomBytes(65);
  buf[0] = 4;
  return buf;
}

test('relay credentials are encrypted at rest and legacy plaintext files auto-migrate', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'tokenfly-creds-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const explicitKey = randomBytes(32).toString('base64');
  const creds = {
    url: 'https://relay.example.com',
    username: 'alice@example.com',
    password: 'super-secret-password-1234',
    relayId: randomBytes(16).toString('hex'),
    savedAt: 1_700_000_000_000,
  };

  const savedPath = saveRelayCredentials(dir, creds, explicitKey);
  assert.equal(savedPath, getEncryptedRelayCredentialsPath(dir));
  assert.equal(existsSync(getRelayCredentialsPath(dir)), false);
  const rawOnDisk = readFileSync(savedPath, 'utf8');
  assert.equal(rawOnDisk.includes(creds.password), false);
  assert.equal(rawOnDisk.includes(creds.username), false);

  const loaded = loadSavedRelayCredentials(dir, explicitKey);
  assert.deepEqual(loaded, creds);

  const wrongKey = randomBytes(32).toString('base64');
  assert.equal(loadSavedRelayCredentials(dir, wrongKey), undefined);

  assert.equal(clearSavedRelayCredentials(dir), true);
  assert.equal(existsSync(savedPath), false);

  // Legacy plaintext migration
  const legacyPath = getRelayCredentialsPath(dir);
  writeFileSync(legacyPath, `${JSON.stringify(creds, null, 2)}\n`, 'utf8');
  const migrated = loadSavedRelayCredentials(dir, explicitKey);
  assert.deepEqual(migrated, creds);
  assert.equal(existsSync(legacyPath), false);
  assert.equal(existsSync(getEncryptedRelayCredentialsPath(dir)), true);
});

test('SQLite replay nonces persist across RelayIdentityStore restarts and enforce TTL/capacity', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'tokenfly-nonce-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const endpointId = randomBytes(16).toString('hex');
  const nonceA = randomBytes(16).toString('hex');
  const nonceB = randomBytes(16).toString('hex');
  const t0 = 1_700_000_000_000;

  const store1 = new RelayIdentityStore(dir);
  assert.equal(store1.consumeReplayNonce(endpointId, nonceA, t0, 65_000, 2), true);
  assert.equal(store1.consumeReplayNonce(endpointId, nonceA, t0 + 1_000, 65_000, 2), false);
  store1.close();

  // Reopen after restart: nonceA must still be rejected inside the TTL window.
  const store2 = new RelayIdentityStore(dir);
  t.after(() => store2.close());
  assert.equal(store2.consumeReplayNonce(endpointId, nonceA, t0 + 10_000, 65_000, 2), false);
  assert.equal(store2.consumeReplayNonce(endpointId, nonceB, t0 + 10_000, 65_000, 2), true);

  // Capacity bound reached (2 active entries)
  const nonceC = randomBytes(16).toString('hex');
  assert.equal(store2.consumeReplayNonce(endpointId, nonceC, t0 + 10_000, 65_000, 2), false);

  // Once TTL elapses, expired nonces are pruned and new nonces succeed
  assert.equal(store2.consumeReplayNonce(endpointId, nonceC, t0 + 80_000, 65_000, 2), true);
});

test('TURN secrets are encrypted in SQLite when configKey is configured and interoperate with Web Crypto', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'tokenfly-ice-enc-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const configKeyHex = randomBytes(32).toString('hex');
  const store = new RelayIdentityStore(dir, { configKey: configKeyHex });
  store.setIceConfig({
    stunUrls: ['stun:stun.example.com:3478'],
    turnUrls: ['turn:turn.example.com:3478'],
    turnSecret: 'my-coturn-shared-secret',
    turnUsername: 'turn-user',
    turnPassword: 'my-static-turn-password',
    turnTtlSeconds: 600,
    enableDefaultStun: false,
  });

  const roundTrip = store.getIceConfig();
  assert.equal(roundTrip?.turnSecret, 'my-coturn-shared-secret');
  assert.equal(roundTrip?.turnPassword, 'my-static-turn-password');
  store.close();

  // Inspect raw SQLite row to confirm ciphertext at rest and Web Crypto compatibility.
  const rawDb = new DatabaseSync(join(dir, 'relay.sqlite'));
  t.after(() => rawDb.close());
  const row = rawDb.prepare("SELECT value FROM relay_info WHERE key = 'ice-config'").get() as { value: string };
  assert.equal(row.value.includes('my-coturn-shared-secret'), false);
  assert.equal(row.value.includes('my-static-turn-password'), false);
  const parsed = JSON.parse(row.value) as { turnSecret: string; turnPassword: string };
  assert.ok(parsed.turnSecret.startsWith(CONFIG_SECRET_ENC_PREFIX));
  assert.ok(parsed.turnPassword.startsWith(CONFIG_SECRET_ENC_PREFIX));

  const parsedKey = parseConfigEncryptionKey(configKeyHex)!;
  assert.equal(await decryptConfigSecret(parsedKey, parsed.turnSecret), 'my-coturn-shared-secret');
  assert.equal(await decryptConfigSecret(parsedKey, parsed.turnPassword), 'my-static-turn-password');

  // Verify Web Crypto encrypted value can be decrypted by Node sync store too.
  const webEncrypted = await encryptConfigSecret(parsedKey, 'web-crypto-secret');
  assert.equal(await decryptConfigSecret(parsedKey, webEncrypted), 'web-crypto-secret');
});

test('revoked endpoints cannot silently reactivate via same-account registration without allowReactivate', (t) => {
  const store = new RelayIdentityStore();
  t.after(() => store.close());

  const account = store.createAccount({
    username: 'alice@example.com',
    password: 'strong-password-1234',
    role: 'user',
  });
  const endpointId = randomBytes(16).toString('hex');
  const pubKey = fakeP256PublicKey();

  assert.equal(store.register(endpointId, pubKey, { accountId: account.id, label: 'Phone' }), 'created');
  assert.equal(store.revoke(endpointId, account.id), true);

  // Silent re-registration with same accountId must fail.
  assert.throws(
    () => store.register(endpointId, pubKey, { accountId: account.id, label: 'Phone' }),
    /Endpoint unavailable/,
  );

  // Explicit allowReactivate (e.g. fresh one-scan QR pairing grant or server admin) succeeds.
  assert.equal(
    store.register(endpointId, pubKey, { accountId: account.id, label: 'Phone', allowReactivate: true }),
    'existing',
  );
  assert.equal(store.get(endpointId)?.revoked, false);
});

test('RelayIdentityStore.registerEndpoint returns replacedEndpointIds for same deviceId and role', (t) => {
  const store = new RelayIdentityStore();
  t.after(() => store.close());

  const account = store.createAccount({
    username: 'bob@example.com',
    password: 'strong-password-5678',
    role: 'user',
  });
  const deviceId = randomBytes(16).toString('hex');
  const oldEp = randomBytes(16).toString('hex');
  const newEp = randomBytes(16).toString('hex');

  const first = store.registerEndpoint(oldEp, fakeP256PublicKey(), {
    accountId: account.id,
    deviceId,
    deviceRole: 'host',
    label: 'MacBook',
  });
  assert.equal(first.status, 'created');
  assert.deepEqual(first.replacedEndpointIds, []);

  const second = store.registerEndpoint(newEp, fakeP256PublicKey(), {
    accountId: account.id,
    deviceId,
    deviceRole: 'host',
    label: 'MacBook',
  });
  assert.equal(second.status, 'created');
  assert.deepEqual(second.replacedEndpointIds, [oldEp]);
  assert.equal(store.get(oldEp), undefined);
  assert.ok(store.get(newEp));
});

test('RelayIdentityStore rejects plaintext TURN secrets when requireEncryptedTurnSecrets is enabled', (t) => {
  const store = new RelayIdentityStore(undefined, { requireEncryptedTurnSecrets: true });
  t.after(() => store.close());

  assert.throws(
    () =>
      store.setIceConfig({
        stunUrls: ['stun:stun.example.com:3478'],
        turnUrls: ['turn:turn.example.com:3478'],
        turnSecret: 'plaintext-secret',
        turnTtlSeconds: 600,
        enableDefaultStun: false,
      }),
    /TOKENFLY_RELAY_CONFIG_KEY/,
  );

  // STUN-only config without TURN secrets is still allowed.
  const stunOnly = store.setIceConfig({
    stunUrls: ['stun:stun.example.com:3478'],
    turnUrls: [],
    turnTtlSeconds: 600,
    enableDefaultStun: false,
  });
  assert.deepEqual(stunOnly.stunUrls, ['stun:stun.example.com:3478']);
});

