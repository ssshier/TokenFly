import { createHmac } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mintIceServers, nativeIceServers, parseIceEnv, parseIceServers, validateSdp, withoutTurnServers } from '../../packages/transport/src/webrtc.ts';
import { parseRemoteRequest } from '../../packages/protocol/src/remote-rpc.ts';

test('direct-only signaling removes TURN on the host and validates the policy flag', () => {
  assert.deepEqual(withoutTurnServers([
    { urls: ['stun:stun.example.com:3478', 'turn:turn.example.com:3478'], username: 'user', credential: 'secret' },
    { urls: ['turns:turn.example.com:5349?transport=tcp'], username: 'user', credential: 'secret' },
  ]), [{ urls: ['stun:stun.example.com:3478'] }]);
  const request = (directOnly: unknown) => Buffer.from(JSON.stringify({
    kind: 'request', requestId: 'direct_only_1', method: 'transport.webrtcOffer',
    params: { sdp: 'v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n', directOnly },
  }));
  assert.equal(parseRemoteRequest(request(true)).params.directOnly, true);
  assert.throws(() => parseRemoteRequest(request('true')), /direct-only flag/i);
});

test('parseIceServers and nativeIceServers support STUN and self-hosted coturn TURN/TURNS', () => {
  assert.deepEqual(parseIceServers(undefined), []);
  assert.deepEqual(parseIceServers('[]'), []);

  const parsed = parseIceServers(
    JSON.stringify([
      { urls: 'stun:stun.example.com:3478' },
      {
        urls: ['turn:coturn.example.com:3478?transport=udp', 'turns:coturn.example.com:5349?transport=tcp'],
        username: 'tokenfly',
        credential: 'secret-turn-credential',
      },
    ]),
  );
  assert.equal(parsed.length, 2);

  const native = nativeIceServers(parsed);
  assert.deepEqual(native, [
    'stun:stun.example.com:3478',
    {
      hostname: 'coturn.example.com',
      port: 3478,
      username: 'tokenfly',
      password: 'secret-turn-credential',
      relayType: 'TurnUdp',
    },
    {
      hostname: 'coturn.example.com',
      port: 5349,
      username: 'tokenfly',
      password: 'secret-turn-credential',
      relayType: 'TurnTls',
    },
  ]);

  assert.throws(() => parseIceServers(JSON.stringify([{ urls: 'turn:coturn.example.com:3478' }])), /username and credential/i);
  assert.throws(
    () =>
      parseIceServers(
        JSON.stringify([{ urls: 'turns:coturn.example.com:5349?transport=udp', username: 'u', credential: 'p' }]),
      ),
    /requires TCP/i,
  );
  assert.throws(() => parseIceServers(JSON.stringify([{ urls: 'http://bad.example.com' }])), /Unsupported WebRTC ICE/i);

  assert.doesNotThrow(() => validateSdp('v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n'));
  assert.throws(() => validateSdp('invalid'), /Invalid WebRTC session description/i);
});

test('parseIceEnv and mintIceServers issue HMAC-SHA1 short-lived coturn credentials', () => {
  const cfg = parseIceEnv({
    TOKENFLY_STUN_URLS: 'stun:stun.example.com:3478',
    TOKENFLY_TURN_URLS: 'turns:turn.example.com:5349?transport=tcp',
    TOKENFLY_TURN_SECRET: 'super-secret-coturn-key',
    TOKENFLY_TURN_TTL_SECONDS: '300',
  });
  const now = 1_700_000_000_000;
  const minted = mintIceServers(cfg, 'client-abc', now);
  assert.equal(minted.length, 2);
  assert.deepEqual(minted[0], { urls: ['stun:stun.example.com:3478'] });
  assert.equal(minted[1]?.username, '1700000300:client-abc');
  const expectedCred = createHmac('sha1', 'super-secret-coturn-key').update('1700000300:client-abc').digest('base64');
  assert.equal(minted[1]?.credential, expectedCred);

  assert.throws(() => parseIceEnv({ TOKENFLY_TURN_URLS: 'turns:turn.example.com:5349?transport=tcp' }), /TOKENFLY_TURN_SECRET/);
  assert.throws(() => parseIceEnv({ TOKENFLY_TURN_SECRET: 'only-secret' }), /TOKENFLY_TURN_URLS is required/);
});
