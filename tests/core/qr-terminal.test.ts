import assert from 'node:assert/strict';
import test from 'node:test';
import { renderTerminalQr } from '../../apps/daemon/src/qr-terminal.ts';

test('renderTerminalQr outputs crisp half-block QR matrix for pairing URI', () => {
  const sampleUri =
    'tokenfly://pair?v=1&relay=wss%3A%2F%2Frelay.example.com&room=0123456789abcdef0123456789abcdef&device=fedcba9876543210fedcba9876543210&fp=' +
    'a'.repeat(64) +
    '&invite=11112222333344445555666677778888&secret=' +
    'b'.repeat(64) +
    '&exp=1800000000000';

  const plain = renderTerminalQr(sampleUri, { ansi: false });
  const lines = plain.split('\n');
  assert.ok(lines.length >= 25);
  assert.ok(lines.every((line) => line.length === lines[0].length));
  assert.match(plain, /[█▀▄]/);

  const ansi = renderTerminalQr(sampleUri, { ansi: true });
  assert.ok(ansi.includes('\u001b[47m\u001b[30m'));
  assert.throws(() => renderTerminalQr(''), /empty/i);
});
