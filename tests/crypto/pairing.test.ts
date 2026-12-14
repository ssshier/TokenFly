import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  ClientE2eeSession,
  PairingConfirmationError,
  PairingManager,
  PairingStore,
  encodeCompactPairingQrUri,
  encodePairingQrUri,
  generateX25519KeyPair,
  loadOrCreateDaemonIdentity,
  parsePairingQrUri,
  type KeychainBackend,
} from '../../packages/crypto/src/index.ts';

test('daemon identity storage refuses plaintext fallback and protects master-key and keychain secrets', () => {
  assert.throws(() => loadOrCreateDaemonIdentity({}), /Secure key storage is required/i);

  const dir = mkdtempSync(join(tmpdir(), 'tokenfly-id-'));
  try {
    const masterKey = randomBytes(32);
    const created = loadOrCreateDaemonIdentity({ directory: dir, masterKey });
    assert.equal(created.storageMode, 'master-key-encrypted');
    const rawFile = readFileSync(join(dir, 'daemon-identity.json'), 'utf8');
    assert.equal(rawFile.includes(created.keyPair.secretKey.toString('hex')), false);

    const reloaded = loadOrCreateDaemonIdentity({ directory: dir, masterKey });
    assert.equal(reloaded.deviceId, created.deviceId);
    assert.deepEqual(reloaded.keyPair.publicKey, created.keyPair.publicKey);
    assert.deepEqual(reloaded.keyPair.secretKey, created.keyPair.secretKey);
    assert.throws(() => loadOrCreateDaemonIdentity({ directory: dir, masterKey: randomBytes(32) }));
    created.keyPair.secretKey.fill(0);
    reloaded.keyPair.secretKey.fill(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  const kcDir = mkdtempSync(join(tmpdir(), 'tokenfly-kc-'));
  const vault = new Map<string, string>();
  const backend: KeychainBackend = {
    getSecret: (s, a) => vault.get(`${s}:${a}`) ?? null,
    setSecret: (s, a, secret) => { vault.set(`${s}:${a}`, secret); },
  };
  try {
    const created = loadOrCreateDaemonIdentity({ directory: kcDir, useOsKeychain: true, keychainBackend: backend });
    assert.equal(created.storageMode, 'macos-keychain');
    const reloaded = loadOrCreateDaemonIdentity({ directory: kcDir, useOsKeychain: true, keychainBackend: backend });
    assert.deepEqual(reloaded.keyPair.secretKey, created.keyPair.secretKey);
    created.keyPair.secretKey.fill(0);
    reloaded.keyPair.secretKey.fill(0);
  } finally {
    rmSync(kcDir, { recursive: true, force: true });
  }
});

test('validates pairing QR URIs and rejects remote cleartext relays', () => {
  const daemon = loadOrCreateDaemonIdentity({ allowEphemeral: true });
  const store = new PairingStore();
  const manager = new PairingManager({ deviceId: daemon.deviceId, keyPair: daemon.keyPair, store });
  const { qr, uri } = manager.createInvite({ relayUrl: 'wss://relay.example.com/ws', relayId: 'a'.repeat(32) });
  assert.deepEqual(parsePairingQrUri(uri), qr);
  const compact = encodeCompactPairingQrUri(qr);
  assert.ok(compact.startsWith('TOKENFLY://P2/'));
  assert.deepEqual(parsePairingQrUri(compact), qr);

  const oneScan = { ...qr, enrollmentToken: 'c'.repeat(32) };
  const compactOneScan = encodeCompactPairingQrUri(oneScan);
  assert.ok(compactOneScan.startsWith('TOKENFLY://P3/'));
  assert.ok(compactOneScan.endsWith('/'));
  assert.deepEqual(parsePairingQrUri(compactOneScan.trim()), oneScan);
  assert.deepEqual(parsePairingQrUri(encodePairingQrUri(oneScan)), oneScan);
  assert.throws(() => parsePairingQrUri(compactOneScan.slice(0, -1)), /one-scan/i);

  const { qr: noRelayIdQr } = manager.createInvite({ relayUrl: 'ws://127.0.0.1:8788' });
  assert.deepEqual(parsePairingQrUri(encodeCompactPairingQrUri(noRelayIdQr)), noRelayIdQr);

  assert.throws(() => encodePairingQrUri({ ...qr, relayUrl: 'ws://relay.example.com/ws' }), /wss:\/\//i);
  assert.throws(() => parsePairingQrUri('https://example.com/pair'), /Unsupported pairing URI/i);
  manager.close();
  store.close();
});

test('completes pairing with matching SAS, blocks pre-confirm business traffic, reconnects, and enforces revocation', () => {
  let now = 1_000_000;
  const dir = mkdtempSync(join(tmpdir(), 'tokenfly-pair-'));
  try {
    const daemon = loadOrCreateDaemonIdentity({ allowEphemeral: true });
    const store = new PairingStore({ directory: dir, now: () => now });
    const manager = new PairingManager({ deviceId: daemon.deviceId, keyPair: daemon.keyPair, store });
    const { qr } = manager.createInvite({ relayUrl: 'wss://relay.example.com/ws', relayId: 'b'.repeat(32), ttlMs: 300_000 });

    const clientKeys = generateX25519KeyPair();
    const clientId = randomBytes(16).toString('hex');
    const client = new ClientE2eeSession({
      mode: 'pairing',
      qr,
      clientKeyPair: clientKeys,
      clientId,
      clientName: 'Pixel 9',
    });
    const daemonSession = manager.openSession('pairing');

    // Run Noise handshake + encrypted pair_request.
    const msg1 = client.start();
    const msg2 = daemonSession.receiveFrame(msg1).outgoing;
    assert.equal(msg2.length, 1);
    const clientStep2 = client.receiveFrame(msg2[0]);
    assert.ok(clientStep2.verificationCode);
    assert.equal(client.getPhase(), 'awaiting_pair_decision');

    let pending: ReturnType<typeof daemonSession.getPendingPairing> = null;
    for (const frame of clientStep2.outgoing) {
      const res = daemonSession.receiveFrame(frame);
      if (res.pendingPairing) pending = res.pendingPairing;
    }
    assert.ok(pending);
    assert.equal(daemonSession.getPhase(), 'pending_confirmation');
    assert.equal(pending.verificationCode, clientStep2.verificationCode);

    // Business payload MUST be rejected before host confirms!
    assert.throws(() => daemonSession.sendBusinessMessage(Buffer.from('premature')), /before peer authorization/i);
    assert.throws(() => client.sendBusinessMessage(Buffer.from('premature')), /before authorization/i);

    // Host confirms -> invite atomically consumed -> pair_accepted sent encrypted.
    const { record, outgoing } = pending.confirm();
    assert.equal(record.clientId, clientId);
    for (const frame of outgoing) {
      client.receiveFrame(frame);
    }
    assert.equal(client.getPhase(), 'authorized');
    assert.equal(daemonSession.getPhase(), 'authorized');

    // Bidirectional encrypted business payloads (including chunked > 60 KiB).
    const bigPayload = randomBytes(96 * 1024);
    const toDaemon = client.sendBusinessMessage(bigPayload);
    assert.ok(toDaemon.length >= 2);
    let received: Buffer | undefined;
    for (const frame of toDaemon) {
      const res = daemonSession.receiveFrame(frame);
      if (res.businessMessage) received = res.businessMessage;
    }
    assert.deepEqual(received, bigPayload);

    // Single-use invite: a second client cannot reuse the same QR invite.
    const secondClient = new ClientE2eeSession({
      mode: 'pairing',
      qr,
      clientKeyPair: generateX25519KeyPair(),
      clientId: randomBytes(16).toString('hex'),
      clientName: 'Rogue Phone',
    });
    const secondSession = manager.openSession('pairing');
    const secondStep2 = secondClient.receiveFrame(secondSession.receiveFrame(secondClient.start()).outgoing[0]);
    const rejectFrames: Buffer[] = [];
    for (const frame of secondStep2.outgoing) {
      rejectFrames.push(...secondSession.receiveFrame(frame).outgoing);
    }
    assert.equal(secondSession.getPhase(), 'closed');
    assert.throws(() => {
      for (const frame of rejectFrames) secondClient.receiveFrame(frame);
    }, /already been used/i);

    // Reconnect using pinned Daemon public key succeeds.
    const pinnedDaemonKey = client.getDaemonPublicKey()!;
    const reconnectClient = new ClientE2eeSession({
      mode: 'reconnect',
      deviceId: daemon.deviceId,
      pinnedDaemonPublicKey: pinnedDaemonKey,
      clientKeyPair: clientKeys,
    });
    const reconnectDaemon = manager.openSession('reconnect');
    const r2 = reconnectClient.receiveFrame(reconnectDaemon.receiveFrame(reconnectClient.start()).outgoing[0]);
    const r3 = reconnectDaemon.receiveFrame(r2.outgoing[0]);
    for (const frame of r3.outgoing) reconnectClient.receiveFrame(frame);
    assert.equal(reconnectClient.getPhase(), 'authorized');
    assert.equal(reconnectDaemon.getPhase(), 'authorized');

    // Revoking client kills BOTH live sessions and rejects future reconnects.
    const revoked = manager.revokeClient(clientId);
    assert.equal(revoked.revoked, true);
    assert.equal(revoked.closedSessions, 2);
    assert.equal(daemonSession.getPhase(), 'closed');
    assert.equal(reconnectDaemon.getPhase(), 'closed');

    const postRevokeClient = new ClientE2eeSession({
      mode: 'reconnect',
      deviceId: daemon.deviceId,
      pinnedDaemonPublicKey: pinnedDaemonKey,
      clientKeyPair: clientKeys,
    });
    const postRevokeDaemon = manager.openSession('reconnect');
    const pr2 = postRevokeClient.receiveFrame(postRevokeDaemon.receiveFrame(postRevokeClient.start()).outgoing[0]);
    assert.throws(() => postRevokeDaemon.receiveFrame(pr2.outgoing[0]), /revoked/i);
    assert.equal(postRevokeDaemon.getPhase(), 'closed');

    // Expired invite is rejected.
    const { qr: expiringQr } = manager.createInvite({ relayUrl: 'wss://relay.example.com/ws', ttlMs: 10_000 });
    now += 10_001;
    const expClient = new ClientE2eeSession({
      mode: 'pairing',
      qr: expiringQr,
      clientKeyPair: generateX25519KeyPair(),
      clientId: randomBytes(16).toString('hex'),
      clientName: 'Late Phone',
    });
    const expDaemon = manager.openSession('pairing');
    const expStep2 = expClient.receiveFrame(expDaemon.receiveFrame(expClient.start()).outgoing[0]);
    const expReject: Buffer[] = [];
    for (const frame of expStep2.outgoing) expReject.push(...expDaemon.receiveFrame(frame).outgoing);
    assert.throws(() => {
      for (const frame of expReject) expClient.receiveFrame(frame);
    }, /expired/i);

    client.close();
    reconnectClient.close();
    postRevokeClient.close();
    expClient.close();
    manager.close();
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('aborts before message 3 when daemon fingerprint or pinned key mismatches', () => {
  const realDaemon = loadOrCreateDaemonIdentity({ allowEphemeral: true });
  const rogueDaemon = loadOrCreateDaemonIdentity({ allowEphemeral: true });
  const store = new PairingStore();
  const realManager = new PairingManager({ deviceId: realDaemon.deviceId, keyPair: realDaemon.keyPair, store });
  const { qr } = realManager.createInvite({ relayUrl: 'wss://relay.example.com/ws' });

  const rogueManager = new PairingManager({ deviceId: realDaemon.deviceId, keyPair: rogueDaemon.keyPair, store });
  const client = new ClientE2eeSession({
    mode: 'pairing',
    qr,
    clientKeyPair: generateX25519KeyPair(),
    clientId: randomBytes(16).toString('hex'),
    clientName: 'Pixel 9',
  });
  const rogueSession = rogueManager.openSession('pairing');
  const msg2 = rogueSession.receiveFrame(client.start()).outgoing[0];
  assert.throws(() => client.receiveFrame(msg2), /fingerprint does not match/i);
  assert.equal(client.getPhase(), 'closed');

  // Reconnect mode rejects changed Daemon key before message 3 as well.
  const reconnectClient = new ClientE2eeSession({
    mode: 'reconnect',
    deviceId: realDaemon.deviceId,
    pinnedDaemonPublicKey: realDaemon.keyPair.publicKey,
    clientKeyPair: generateX25519KeyPair(),
  });
  const rogueReconnect = rogueManager.openSession('reconnect');
  const rMsg2 = rogueReconnect.receiveFrame(reconnectClient.start()).outgoing[0];
  assert.throws(() => reconnectClient.receiveFrame(rMsg2), /does not match pinned identity/i);
  assert.equal(reconnectClient.getPhase(), 'closed');

  realManager.close();
  rogueManager.close();
  store.close();
});

test('allows revoked identity to re-pair with fresh invite, rotates room, and sends pair_rejected on key mismatch', () => {
  const daemon = loadOrCreateDaemonIdentity({ allowEphemeral: true });
  const store = new PairingStore();
  const manager = new PairingManager({ deviceId: daemon.deviceId, keyPair: daemon.keyPair, store });
  const clientKeys = generateX25519KeyPair();
  const clientId = randomBytes(16).toString('hex');

  const runPairing = (qr: ReturnType<typeof manager.createInvite>['qr'], keyPair: typeof clientKeys, name: string) => {
    const client = new ClientE2eeSession({ mode: 'pairing', qr, clientKeyPair: keyPair, clientId, clientName: name });
    const daemonSession = manager.openSession('pairing');
    const step2 = client.receiveFrame(daemonSession.receiveFrame(client.start()).outgoing[0]);
    let pending: ReturnType<typeof daemonSession.getPendingPairing> = null;
    for (const frame of step2.outgoing) {
      const res = daemonSession.receiveFrame(frame);
      if (res.pendingPairing) pending = res.pendingPairing;
    }
    assert.ok(pending);
    return { client, daemonSession, pending };
  };

  // Initial pairing
  const first = runPairing(manager.createInvite({ relayUrl: 'wss://relay.example.com/ws' }).qr, clientKeys, 'Pixel 9');
  const firstConfirmed = first.pending.confirm();
  for (const frame of firstConfirmed.outgoing) first.client.receiveFrame(frame);
  const oldRoomId = firstConfirmed.record.roomId;
  const pinnedDaemonKey = first.client.getDaemonPublicKey()!;

  // Revoke client
  const revoked = manager.revokeClient(clientId);
  assert.equal(revoked.revoked, true);
  assert.equal(first.daemonSession.getPhase(), 'closed');

  // Re-pair same clientId + same E2EE public key with a fresh invite -> succeeds & rotates room
  const second = runPairing(manager.createInvite({ relayUrl: 'wss://relay.example.com/ws' }).qr, clientKeys, 'Pixel 9 Re-paired');
  const secondConfirmed = second.pending.confirm();
  assert.notEqual(secondConfirmed.record.roomId, oldRoomId);
  for (const frame of secondConfirmed.outgoing) second.client.receiveFrame(frame);
  assert.equal(second.client.getPhase(), 'authorized');

  // Old room remains permanently invalid even after re-pairing
  const oldRoomClient = new ClientE2eeSession({ mode: 'reconnect', deviceId: daemon.deviceId, pinnedDaemonPublicKey: pinnedDaemonKey, clientKeyPair: clientKeys });
  const oldRoomDaemon = manager.openSession('reconnect', undefined, oldRoomId);
  const oldStep2 = oldRoomClient.receiveFrame(oldRoomDaemon.receiveFrame(oldRoomClient.start()).outgoing[0]);
  assert.throws(() => oldRoomDaemon.receiveFrame(oldStep2.outgoing[0]), /does not match this room/i);

  // New room reconnects cleanly
  const newRoomClient = new ClientE2eeSession({ mode: 'reconnect', deviceId: daemon.deviceId, pinnedDaemonPublicKey: pinnedDaemonKey, clientKeyPair: clientKeys });
  const newRoomDaemon = manager.openSession('reconnect', undefined, secondConfirmed.record.roomId);
  const newStep2 = newRoomClient.receiveFrame(newRoomDaemon.receiveFrame(newRoomClient.start()).outgoing[0]);
  const newStep3 = newRoomDaemon.receiveFrame(newStep2.outgoing[0]);
  for (const frame of newStep3.outgoing) newRoomClient.receiveFrame(frame);
  assert.equal(newRoomClient.getPhase(), 'authorized');

  // Spoofed device with same clientId + different E2EE key -> throws PairingConfirmationError with encrypted pair_rejected
  const spoof = runPairing(manager.createInvite({ relayUrl: 'wss://relay.example.com/ws' }).qr, generateX25519KeyPair(), 'Spoofed Phone');
  let caught: unknown;
  try {
    spoof.pending.confirm();
  } catch (err) {
    caught = err;
  }
  assert.ok(caught instanceof PairingConfirmationError);
  assert.match(caught.message, /different E2EE public key/i);
  assert.ok(caught.outgoing.length > 0);
  assert.throws(() => {
    for (const frame of caught.outgoing) spoof.client.receiveFrame(frame);
  }, /different E2EE public key/i);

  first.client.close();
  second.client.close();
  oldRoomClient.close();
  newRoomClient.close();
  spoof.client.close();
  manager.close();
  store.close();
});

test('deleteClient closes sessions, bumps revocation epoch, prevents reconnect, and clearRevokedClients cleans only revoked entries', () => {
  const daemon = loadOrCreateDaemonIdentity({ allowEphemeral: true });
  const store = new PairingStore();
  const manager = new PairingManager({ deviceId: daemon.deviceId, keyPair: daemon.keyPair, store });

  const pairClient = (name: string) => {
    const keys = generateX25519KeyPair();
    const id = randomBytes(16).toString('hex');
    const invite = manager.createInvite({ relayUrl: 'wss://relay.example.com/ws' });
    const client = new ClientE2eeSession({ mode: 'pairing', qr: invite.qr, clientKeyPair: keys, clientId: id, clientName: name });
    const session = manager.openSession('pairing');
    const step2 = client.receiveFrame(session.receiveFrame(client.start()).outgoing[0]);
    let pending = session.getPendingPairing();
    for (const frame of step2.outgoing) pending = session.receiveFrame(frame).pendingPairing ?? pending;
    assert.ok(pending);
    const confirmed = pending.confirm();
    for (const frame of confirmed.outgoing) client.receiveFrame(frame);
    return { id, keys, client, session, roomId: confirmed.record.roomId, daemonKey: client.getDaemonPublicKey()! };
  };

  const activeDeleteTarget = pairClient('Delete Active');
  const revokeOnlyTarget = pairClient('Revoked First');
  const keepTarget = pairClient('Keep Active');

  assert.equal(manager.revokeClient(revokeOnlyTarget.id).revoked, true);
  assert.equal(manager.listClients().length, 3);

  const epochBeforeDelete = store.getRevocationEpoch();
  const delRes = manager.deleteClient(activeDeleteTarget.id);
  assert.equal(delRes.deleted, true);
  assert.equal(delRes.closedSessions, 1);
  assert.equal(delRes.revocationEpoch, epochBeforeDelete + 1);
  assert.equal(activeDeleteTarget.session.getPhase(), 'closed');

  // Deleted client can no longer reconnect using its previous room
  const staleReconnect = new ClientE2eeSession({
    mode: 'reconnect',
    deviceId: daemon.deviceId,
    pinnedDaemonPublicKey: activeDeleteTarget.daemonKey,
    clientKeyPair: activeDeleteTarget.keys,
  });
  const staleDaemonSession = manager.openSession('reconnect', undefined, activeDeleteTarget.roomId);
  const step2 = staleReconnect.receiveFrame(staleDaemonSession.receiveFrame(staleReconnect.start()).outgoing[0]);
  assert.throws(() => staleDaemonSession.receiveFrame(step2.outgoing[0]), /revoked|unknown/i);
  staleReconnect.close();

  // Only Revoked First + Keep Active remain; clearRevokedClients deletes only Revoked First without bumping epoch
  assert.equal(manager.listClients().length, 2);
  const cleared = manager.clearRevokedClients();
  assert.equal(cleared.deletedCount, 1);
  assert.equal(cleared.revocationEpoch, delRes.revocationEpoch);
  assert.deepEqual(manager.listClients().map((c) => c.clientId), [keepTarget.id]);

  // Deleting an unknown client returns deleted: false
  assert.equal(manager.deleteClient('f'.repeat(32)).deleted, false);

  activeDeleteTarget.client.close();
  revokeOnlyTarget.client.close();
  keepTarget.client.close();
  manager.close();
  store.close();
});
