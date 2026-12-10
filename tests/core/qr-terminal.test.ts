import assert from 'node:assert/strict';
import test from 'node:test';
import { renderTerminalQr } from '../../apps/daemon/src/qr-terminal.ts';
import { encodeCompactPairingQrUri } from '../../packages/crypto/src/index.ts';

test('renderTerminalQr outputs crisp half-block QR matrix for pairing URI', () => {
  const sampleUri = encodeCompactPairingQrUri({
    v: 1,
    relayUrl: 'wss://relay.example.com',
    relayId: '00112233445566778899aabbccddeeff',
    roomId: '0123456789abcdef0123456789abcdef',
    deviceId: 'fedcba9876543210fedcba9876543210',
    daemonKeyFp: 'a'.repeat(64),
    inviteId: '11112222333344445555666677778888',
    inviteSecret: 'b'.repeat(64),
    expiresAt: 1800000000000,
  });

  const plain = renderTerminalQr(sampleUri, { ansi: false });
  const lines = plain.split('\n');
  assert.ok(lines.length >= 25 && lines.length <= 29, `Expected compact terminal QR rows, got ${lines.length}`);
  assert.ok(lines.every((line) => line.length === lines[0].length));
  assert.match(plain, /[█▀▄]/);

  const ansi = renderTerminalQr(sampleUri, { ansi: true });
  assert.ok(ansi.includes('\u001b[107m\u001b[30m'));
  assert.throws(() => renderTerminalQr(''), /empty/i);
});
