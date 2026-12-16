import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  HOST_PROTOCOL_CAPABILITIES,
  MAX_REMOTE_PROTOCOL_VERSION,
  MIN_REMOTE_PROTOCOL_VERSION,
  REMOTE_PROTOCOL_VERSION,
  RemoteRpcProtocolError,
  negotiateProtocolHello,
  parseRemoteMessage,
  parseRemoteRequest,
} from '../../packages/protocol/src/remote-rpc.ts';
import { SessionManager } from '../../packages/core/src/sessions.ts';
import { RemoteRpcDispatcher } from '../../apps/tokenfly/src/relay-bridge.ts';

function encodeRequest(payload: Record<string, unknown>): Buffer {
  return Buffer.from(JSON.stringify(payload), 'utf8');
}

test('protocol v2 golden hello fixture negotiates version and capability intersection while ignoring unknown fields', () => {
  const golden = JSON.parse(
    readFileSync(new URL('../fixtures/protocol/hello-v2-golden.json', import.meta.url), 'utf8'),
  ) as {
    request: Record<string, unknown>;
    expectedNegotiatedCapabilities: string[];
  };

  const parsed = parseRemoteRequest(encodeRequest(golden.request));
  assert.equal(parsed.method, 'system.hello');

  const negotiated = negotiateProtocolHello(parsed.params, {
    daemonVersion: '0.2.0',
    deviceId: 'dev_test_001',
    deviceName: 'test-mac',
    workspace: '/tmp/ws',
    workspaces: ['/tmp/ws'],
    agents: ['codex', 'claude'],
    capabilities: HOST_PROTOCOL_CAPABILITIES,
  });

  assert.equal(negotiated.protocolVersion, REMOTE_PROTOCOL_VERSION);
  assert.equal(negotiated.minSupportedVersion, MIN_REMOTE_PROTOCOL_VERSION);
  assert.equal(negotiated.maxSupportedVersion, MAX_REMOTE_PROTOCOL_VERSION);
  assert.deepEqual(negotiated.negotiatedCapabilities, golden.expectedNegotiatedCapabilities);
  assert.equal(negotiated.capabilities.webrtc, true);
  assert.equal(negotiated.capabilities.trickleIce, true);
  assert.equal(negotiated.compatibility.status, 'ok');
});

test('protocol negotiation rejects disjoint client version ranges with PROTOCOL_VERSION_UNSUPPORTED', async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), 'tokenfly-proto-compat-'));
  const manager = new SessionManager({ workspace });
  t.after(async () => {
    manager.close();
    await rm(workspace, { recursive: true, force: true });
  });
  const dispatcher = new RemoteRpcDispatcher(manager, 'dev_compat');

  // Legacy v1-only client
  const v1Req = parseRemoteRequest(encodeRequest({
    kind: 'request',
    requestId: 'req_v1_only',
    method: 'system.hello',
    params: { minProtocolVersion: 1, maxProtocolVersion: 1, clientPlatform: 'android' },
  }));
  const v1Resp = await dispatcher.dispatch(v1Req);
  assert.equal(v1Resp.ok, false);
  assert.equal(v1Resp.error?.code, 'PROTOCOL_VERSION_UNSUPPORTED');
  assert.equal(v1Resp.error?.details?.minSupportedVersion, MIN_REMOTE_PROTOCOL_VERSION);
  assert.equal(v1Resp.error?.details?.maxSupportedVersion, MAX_REMOTE_PROTOCOL_VERSION);

  // Future v99-only client
  const v99Req = parseRemoteRequest(encodeRequest({
    kind: 'request',
    requestId: 'req_v99_only',
    method: 'system.hello',
    params: { minProtocolVersion: 99, maxProtocolVersion: 100 },
  }));
  const v99Resp = await dispatcher.dispatch(v99Req);
  assert.equal(v99Resp.ok, false);
  assert.equal(v99Resp.error?.code, 'PROTOCOL_VERSION_UNSUPPORTED');

  // Overlapping range (v1..v5) succeeds at v2
  const overlapReq = parseRemoteRequest(encodeRequest({
    kind: 'request',
    requestId: 'req_overlap',
    method: 'system.hello',
    params: { minProtocolVersion: 1, maxProtocolVersion: 5, capabilities: ['sync.delta'] },
  }));
  const overlapResp = await dispatcher.dispatch(overlapReq);
  assert.equal(overlapResp.ok, true);
  const result = overlapResp.result as {
    protocolVersion: number;
    negotiatedCapabilities: string[];
    capabilities: { webrtc: boolean; trickleIce: boolean };
  };
  assert.equal(result.protocolVersion, REMOTE_PROTOCOL_VERSION);
  assert.deepEqual(result.negotiatedCapabilities, ['sync.delta']);
  assert.equal(result.capabilities.webrtc, false);
  assert.equal(result.capabilities.trickleIce, false);
});

test('unknown RPC method throws structured METHOD_NOT_SUPPORTED with requestId preserved', () => {
  assert.throws(
    () => parseRemoteRequest(encodeRequest({
      kind: 'request',
      requestId: 'req_future_method_1',
      method: 'sessions.searchFullText',
      params: { query: 'hello' },
    })),
    (err: unknown) => {
      assert.ok(err instanceof RemoteRpcProtocolError);
      assert.equal(err.code, 'METHOD_NOT_SUPPORTED');
      assert.equal(err.requestId, 'req_future_method_1');
      assert.equal(err.details?.method, 'sessions.searchFullText');
      return true;
    },
  );
});

test('transport.ping, bundled webrtcOffer candidates, and fire-and-forget candidate notifications validate cleanly', async (t) => {
  const sampleCandidate = { candidate: 'candidate:1 1 UDP 2122260223 192.0.2.1 54321 typ host', sdpMid: '0', sdpMLineIndex: 0 };

  const ping = parseRemoteRequest(encodeRequest({
    kind: 'request',
    requestId: 'req_ping_1',
    method: 'transport.ping',
    params: { ts: 1700000000000 },
  }));
  assert.equal(ping.method, 'transport.ping');
  assert.throws(() => parseRemoteRequest(encodeRequest({
    kind: 'request',
    requestId: 'req_ping_bad',
    method: 'transport.ping',
    params: { ts: 'not-a-number' },
  })));

  const offer = parseRemoteRequest(encodeRequest({
    kind: 'request',
    requestId: 'req_offer_1',
    method: 'transport.webrtcOffer',
    params: { sdp: 'v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n', candidates: [sampleCandidate] },
  }));
  assert.equal(offer.method, 'transport.webrtcOffer');
  assert.throws(() => parseRemoteRequest(encodeRequest({
    kind: 'request',
    requestId: 'req_offer_too_many',
    method: 'transport.webrtcOffer',
    params: { sdp: 'v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n', candidates: Array.from({ length: 65 }, () => sampleCandidate) },
  })));

  const batchReq = parseRemoteRequest(encodeRequest({
    kind: 'request',
    requestId: 'req_cands_1',
    method: 'transport.webrtcCandidates',
    params: { candidates: [sampleCandidate] },
  }));
  assert.equal(batchReq.method, 'transport.webrtcCandidates');
  assert.throws(() => parseRemoteRequest(encodeRequest({
    kind: 'request',
    requestId: 'req_cands_empty',
    method: 'transport.webrtcCandidates',
    params: { candidates: [] },
  })));

  const notifPayload = encodeRequest({
    kind: 'notification',
    method: 'transport.webrtcCandidates',
    params: { candidates: [sampleCandidate] },
  });
  const parsedNotif = parseRemoteMessage(notifPayload);
  assert.equal(parsedNotif.kind, 'notification');
  assert.equal(parsedNotif.method, 'transport.webrtcCandidates');
  assert.throws(() => parseRemoteRequest(notifPayload), /Expected RPC request/);

  assert.throws(
    () => parseRemoteMessage(encodeRequest({
      kind: 'notification',
      method: 'system.hello',
      params: {},
    })),
    (err: unknown) => err instanceof RemoteRpcProtocolError && err.code === 'METHOD_NOT_SUPPORTED',
  );

  const workspace = await mkdtemp(join(tmpdir(), 'tokenfly-proto-ping-'));
  const manager = new SessionManager({ workspace });
  t.after(async () => {
    manager.close();
    await rm(workspace, { recursive: true, force: true });
  });
  const dispatcher = new RemoteRpcDispatcher(manager, 'dev_ping');
  const resp = await dispatcher.dispatch(ping);
  assert.equal(resp.ok, true);
  assert.equal((resp.result as { pong: boolean; ts: number }).pong, true);
  assert.equal(typeof (resp.result as { pong: boolean; ts: number }).ts, 'number');
});
