import assert from 'node:assert/strict';
import test from 'node:test';
import QRCode from 'qrcode';
import { renderTerminalQr } from '../../apps/tokenfly/src/qr-terminal.ts';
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
  const matrix = QRCode.create(sampleUri, { errorCorrectionLevel: 'L' }).modules;
  const margin = 4;
  const total = matrix.size + margin * 2;
  const expected = (y: number, x: number) => y >= margin && x >= margin && y < matrix.size + margin && x < matrix.size + margin
    ? Boolean(matrix.data[(y - margin) * matrix.size + x - margin]) : false;
  for (const [lineNumber, line] of ansi.split('\n').entries()) {
    let bg: boolean | undefined;
    let fg: boolean | undefined;
    let column = 0;
    for (const match of line.matchAll(/\u001b\[([\d;]+)m|([ ▄])/g)) {
      if (match[1]) {
        if (match[1] === '48;2;0;0;0') bg = true;
        if (match[1] === '48;2;255;255;255') bg = false;
        if (match[1] === '38;2;0;0;0') fg = true;
        if (match[1] === '38;2;255;255;255') fg = false;
      } else {
        assert.notEqual(bg, undefined);
        assert.equal(bg, expected(lineNumber * 2, column));
        assert.equal(match[2] === '▄' ? fg : bg, expected(lineNumber * 2 + 1, column));
        column++;
      }
    }
    assert.equal(column, total);
  }
  assert.ok(ansi.includes('\u001b[48;2;0;0;0m'), 'solid black modules use the full cell background');
  assert.throws(() => renderTerminalQr(''), /empty/i);
});
