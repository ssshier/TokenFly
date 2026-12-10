import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import {
  EncryptedTransport,
  MAX_CIPHERTEXT_RECORD_BYTES,
  MAX_NOISE_NONCE,
  NoiseCipherState,
  NoiseXXHandshake,
  deriveVerificationCode,
  generateX25519KeyPair,
  x25519PublicKeyFromSecret,
} from '../../packages/crypto/src/index.ts';

function hex(value: string): Buffer {
  return Buffer.from(value, 'hex');
}

test('matches the official Noise_XX_25519_ChaChaPoly_SHA256 cacophony test vector', () => {
  const initStaticSecret = hex('e61ef9919cde45dd5f82166404bd08e38bceb5dfdfded0a34c8df7ed542214d1');
  const initEphemeralSecret = hex('893e28b9dc6ca8d611ab664754b8ceb7bac5117349a4439a6b0569da977c464a');
  const respStaticSecret = hex('4a3acbfdb163dec651dfa3194dece676d437029c62a408b4c5ea9114246e4893');
  const respEphemeralSecret = hex('bbdb4cdbd309f1a1f2e1456967fe288cadd6f712d65dc7b7793d5e63da6b375b');
  const prologue = hex('4a6f686e2047616c74');

  const expected = [
    {
      payload: hex('4c756477696720766f6e204d69736573'),
      ciphertext: hex('ca35def5ae56cec33dc2036731ab14896bc4c75dbb07a61f879f8e3afa4c79444c756477696720766f6e204d69736573'),
    },
    {
      payload: hex('4d757272617920526f746862617264'),
      ciphertext: hex('95ebc60d2b1fa672c1f46a8aa265ef51bfe38e7ccb39ec5be34069f14480884381cbad1f276e038c48378ffce2b65285e08d6b68aaa3629a5a8639392490e5b9bd5269c2f1e4f488ed8831161f19b7815528f8982ffe09be9b5c412f8a0db50f8814c7194e83f23dbd8d162c9326ad'),
    },
    {
      payload: hex('462e20412e20486179656b'),
      ciphertext: hex('c7195ffacac1307ff99046f219750fc47693e23c3cb08b89c2af808b444850a80ae475b9df0f169ae80a89be0865b57f58c9fea0d4ec82a286427402f113e4b6ae769a1d95941d49b25030'),
    },
    {
      payload: hex('4361726c204d656e676572'),
      ciphertext: hex('96763ed773f8e47bb3712f0e29b3060ffc956ffc146cee53d5e1df'),
    },
    {
      payload: hex('4a65616e2d426170746973746520536179'),
      ciphertext: hex('3e40f15f6f3a46ae446b253bf8b1d9ffb6ed9b174d272328ff91a7e2e5c79c07f5'),
    },
    {
      payload: hex('457567656e2042f6686d20766f6e2042617765726b'),
      ciphertext: hex('eb3f3515110702e047a6c9da4478b6ead94873c11c0f2d710ddb3f09fce024b3a58502ae3f'),
    },
  ];

  const initiator = new NoiseXXHandshake({
    role: 'initiator',
    prologue,
    staticKeyPair: { publicKey: x25519PublicKeyFromSecret(initStaticSecret), secretKey: initStaticSecret },
    fixedEphemeralKeyPair: { publicKey: x25519PublicKeyFromSecret(initEphemeralSecret), secretKey: initEphemeralSecret },
  });
  const responder = new NoiseXXHandshake({
    role: 'responder',
    prologue,
    staticKeyPair: { publicKey: x25519PublicKeyFromSecret(respStaticSecret), secretKey: respStaticSecret },
    fixedEphemeralKeyPair: { publicKey: x25519PublicKeyFromSecret(respEphemeralSecret), secretKey: respEphemeralSecret },
  });

  const msg1 = initiator.writeMessage(expected[0].payload);
  assert.deepEqual(msg1, expected[0].ciphertext);
  assert.deepEqual(responder.readMessage(msg1), expected[0].payload);

  const msg2 = responder.writeMessage(expected[1].payload);
  assert.deepEqual(msg2, expected[1].ciphertext);
  assert.deepEqual(initiator.readMessage(msg2), expected[1].payload);

  const msg3 = initiator.writeMessage(expected[2].payload);
  assert.deepEqual(msg3, expected[2].ciphertext);
  assert.deepEqual(responder.readMessage(msg3), expected[2].payload);

  const initSplit = initiator.split();
  const respSplit = responder.split();
  assert.deepEqual(initSplit.handshakeHash, respSplit.handshakeHash);

  // Message 4 (transport alternates): responder -> initiator
  const ct4 = respSplit.send.encryptWithAd(Buffer.alloc(0), expected[3].payload);
  assert.deepEqual(ct4, expected[3].ciphertext);
  assert.deepEqual(initSplit.receive.decryptWithAd(Buffer.alloc(0), ct4), expected[3].payload);

  // Message 5: initiator -> responder
  const ct5 = initSplit.send.encryptWithAd(Buffer.alloc(0), expected[4].payload);
  assert.deepEqual(ct5, expected[4].ciphertext);
  assert.deepEqual(respSplit.receive.decryptWithAd(Buffer.alloc(0), ct5), expected[4].payload);

  // Message 6: responder -> initiator
  const ct6 = respSplit.send.encryptWithAd(Buffer.alloc(0), expected[5].payload);
  assert.deepEqual(ct6, expected[5].ciphertext);
  assert.deepEqual(initSplit.receive.decryptWithAd(Buffer.alloc(0), ct6), expected[5].payload);

  initSplit.send.destroy();
  initSplit.receive.destroy();
  respSplit.send.destroy();
  respSplit.receive.destroy();
});

test('refuses nonce exhaustion and rejects tampered or replayed records', () => {
  const cipher = new NoiseCipherState(Buffer.alloc(32, 7));
  cipher.setNonceForTest(MAX_NOISE_NONCE - 1n);
  assert.equal(cipher.encryptWithAd(Buffer.alloc(0), Buffer.from('last')).byteLength, 20);
  assert.throws(() => cipher.encryptWithAd(Buffer.alloc(0), Buffer.from('overflow')), /nonce exhausted/i);
  cipher.destroy();

  const initKeys = generateX25519KeyPair();
  const respKeys = generateX25519KeyPair();
  const hsInit = new NoiseXXHandshake({ role: 'initiator', staticKeyPair: initKeys });
  const hsResp = new NoiseXXHandshake({ role: 'responder', staticKeyPair: respKeys });
  hsResp.readMessage(hsInit.writeMessage());
  hsInit.readMessage(hsResp.writeMessage());
  hsResp.readMessage(hsInit.writeMessage());

  const initSplit = hsInit.split();
  const respSplit = hsResp.split();
  assert.equal(
    deriveVerificationCode(initSplit.handshakeHash, Buffer.from('invite-1')),
    deriveVerificationCode(respSplit.handshakeHash, Buffer.from('invite-1')),
  );

  const clientTransport = new EncryptedTransport({ send: initSplit.send, receive: initSplit.receive });
  const serverTransport = new EncryptedTransport({ send: respSplit.send, receive: respSplit.receive });

  const [firstRecord] = clientTransport.sealMessage(Buffer.from('hello'));
  assert.deepEqual(serverTransport.openRecord(firstRecord), Buffer.from('hello'));
  assert.throws(() => serverTransport.openRecord(firstRecord));
  assert.equal(serverTransport.isClosed(), true);
  clientTransport.close();
});

test('chunks large payloads under 60 KiB records and rejects oversized reassembly', () => {
  const initKeys = generateX25519KeyPair();
  const respKeys = generateX25519KeyPair();
  const hsInit = new NoiseXXHandshake({ role: 'initiator', staticKeyPair: initKeys });
  const hsResp = new NoiseXXHandshake({ role: 'responder', staticKeyPair: respKeys });
  hsResp.readMessage(hsInit.writeMessage());
  hsInit.readMessage(hsResp.writeMessage());
  hsResp.readMessage(hsInit.writeMessage());
  const initSplit = hsInit.split();
  const respSplit = hsResp.split();

  const sender = new EncryptedTransport({ send: initSplit.send, receive: initSplit.receive, maxMessageBytes: 256 * 1024 });
  const receiver = new EncryptedTransport({ send: respSplit.send, receive: respSplit.receive, maxMessageBytes: 200 * 1024 });
  const smallReceiver = new EncryptedTransport({ send: new NoiseCipherState(Buffer.alloc(32, 1)), receive: new NoiseCipherState(Buffer.alloc(32, 2)), maxMessageBytes: 70 * 1024 });
  smallReceiver.close();

  const payload = randomBytes(150 * 1024);
  const records = sender.sealMessage(payload);
  assert.equal(records.length, 3);
  for (const record of records) {
    assert.ok(record.byteLength <= MAX_CIPHERTEXT_RECORD_BYTES);
  }
  assert.equal(receiver.openRecord(records[0]), null);
  assert.equal(receiver.openRecord(records[1]), null);
  assert.deepEqual(receiver.openRecord(records[2]), payload);

  // Oversized message rejected cleanly at sender and receiver budget boundaries.
  const tooLarge = randomBytes(210 * 1024);
  const bigRecords = sender.sealMessage(tooLarge);
  assert.equal(receiver.openRecord(bigRecords[0]), null);
  assert.equal(receiver.openRecord(bigRecords[1]), null);
  assert.equal(receiver.openRecord(bigRecords[2]), null);
  assert.throws(() => receiver.openRecord(bigRecords[3]), /exceeds maximum allowed size/i);
  assert.equal(receiver.isClosed(), true);
  sender.close();
});
