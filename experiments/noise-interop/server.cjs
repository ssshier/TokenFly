// Test-only interop fixture. The fixed identity keys are PUBLIC test vectors;
// this is not a pairing protocol, a relay, or a production transport.
const net = require('node:net');
const { timingSafeEqual } = require('node:crypto');
const noise = require('noise-protocol');
const cipher = require('noise-protocol/cipher')();
const cipherState = require('noise-protocol/cipher-state')({ cipher });

const prologue = Buffer.from('tokenfly-noise-interop-v0');
const androidKey = noise.seedKeygen(Buffer.alloc(32, 1));
const daemonKey = noise.seedKeygen(Buffer.alloc(32, 2));
const expectedAndroid = Buffer.from(androidKey.publicKey);
androidKey.secretKey.fill(0);

function send(socket, payload) {
  if (payload.length < 1 || payload.length > 60 * 1024) throw new Error('Invalid frame size');
  const size = Buffer.alloc(2);
  size.writeUInt16BE(payload.length);
  socket.write(Buffer.concat([size, payload]));
}

async function* frames(socket) {
  let pending = Buffer.alloc(0);
  for await (const chunk of socket) {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 2) {
      const size = pending.readUInt16BE(0);
      if (!size || size > 60 * 1024) throw new Error('Invalid frame size');
      if (pending.length < size + 2) break;
      yield pending.subarray(2, size + 2);
      pending = pending.subarray(size + 2);
    }
  }
  if (pending.length) throw new Error('Incomplete frame');
}

async function next(iterator) {
  const result = await iterator.next();
  if (result.done) throw new Error('Peer closed');
  return result.value;
}

const server = net.createServer(async (socket) => {
  socket.setTimeout(5_000, () => socket.destroy());
  const state = noise.initialize('XX', false, prologue, daemonKey);
  let split;
  let completed = false;
  try {
    const input = frames(socket);
    const payload = Buffer.alloc(60 * 1024);
    noise.readMessage(state, await next(input), payload);
    if (noise.readMessage.bytes !== 0) throw new Error('Unexpected handshake payload');
    const message = Buffer.alloc(128);
    noise.writeMessage(state, Buffer.alloc(0), message);
    send(socket, message.subarray(0, noise.writeMessage.bytes));
    split = noise.readMessage(state, await next(input), payload);
    if (!split || noise.readMessage.bytes !== 0 || !state.rs || !timingSafeEqual(Buffer.from(state.rs), expectedAndroid)) throw new Error('Peer identity was not accepted');

    const encrypted = await next(input);
    const plaintext = Buffer.alloc(encrypted.length);
    cipherState.decryptWithAd(split.rx, plaintext, null, encrypted);
    const text = plaintext.subarray(0, cipherState.decryptWithAd.bytesWritten).toString('utf8');
    if (text !== 'tokenfly-interop-ping' && text !== 'tokenfly-interop-replay') throw new Error('Unexpected application payload');
    const response = Buffer.from(text === 'tokenfly-interop-replay' ? 'first frame accepted' : 'tokenfly-interop-pong');
    const ciphertext = Buffer.alloc(response.length + 16);
    cipherState.encryptWithAd(split.tx, ciphertext, null, response);
    send(socket, ciphertext.subarray(0, cipherState.encryptWithAd.bytesWritten));
    if (text === 'tokenfly-interop-replay') {
      const replay = await next(input);
      cipherState.decryptWithAd(split.rx, Buffer.alloc(replay.length), null, replay);
      // A deliberately visible failure marker ensures the test fails if replay is accepted.
      send(socket, Buffer.from('replay accepted'));
      console.log('ERROR: replay was unexpectedly accepted');
      completed = true;
      return;
    }
    console.log('Authenticated interop exchange completed');
    completed = true;
  } catch {
    // Wrong identity, a modified frame, or an aborted handshake must not proceed.
    console.log('Rejected or closed interop exchange');
  } finally {
    if (split) { split.tx.fill(0); split.rx.fill(0); }
    noise.destroy(state);
    if (completed) socket.end(); else socket.destroy();
  }
});
server.listen(18789, '127.0.0.1', () => console.log('Test-only Noise fixture listening on 127.0.0.1:18789'));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {
  daemonKey.secretKey.fill(0);
  server.close();
});
