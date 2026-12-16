import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import test from 'node:test';
import { D1RelayStore } from '../../apps/relay/src/cloudflare/d1-store.ts';
import worker, { RelayHubDO } from '../../apps/relay/src/cloudflare/worker.ts';
import type {
  CfWebSocket, D1Database, DurableObjectStorage, RelayWorkerEnv,
} from '../../apps/relay/src/cloudflare/types.ts';

// Run the Worker login path against the real D1 schema without a Wrangler installation.
function localD1(db: DatabaseSync): D1Database {
  db.exec(readFileSync(new URL('../../deploy/cloudflare/migrations/0001_init.sql', import.meta.url), 'utf8'));
  return {
    prepare(sql: string) {
      const statement = db.prepare(sql);
      let args: SQLInputValue[] = [];
      return {
        bind(...values: SQLInputValue[]) { args = values; return this; },
        async first<T>() { return (statement.get(...args) as T | undefined) ?? null; },
        async all<T>() { return { success: true, results: statement.all(...args) as T[] }; },
        async run() { return { success: true, results: [], meta: { changes: Number(statement.run(...args).changes) } }; },
      };
    },
    async batch() { throw new Error('Unexpected D1 batch'); },
    async exec() { throw new Error('Unexpected D1 exec'); },
  };
}

test('Worker cold login honors a demoted bootstrap account and its replacement admin', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const database = localD1(db);
  const store = new D1RelayStore(database);
  const password = 'original-password';
  const original = await store.ensureAdminAccount('first@example.org', password);
  const replacement = await store.createAccount({
    username: 'next@example.org', password: 'replacement-password', role: 'admin',
  });
  await store.updateAccount(original.id, { role: 'user' });
  const env: RelayWorkerEnv = {
    RELAY_DB: database,
    RELAY_HUB: {
      idFromName: (name) => name,
      get: () => ({ fetch: async () => Response.json({ allowed: true }) }),
    },
    TOKENFLY_RELAY_ADMIN_TOKEN: 'a'.repeat(64),
    TOKENFLY_RELAY_ADMIN_EMAIL: original.username,
    TOKENFLY_RELAY_ADMIN_PASSWORD: 'different-bootstrap-password',
  };
  async function login(username: string, password: string) {
    const request = new Request('https://relay.test/api/v1/auth/login', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    const response = await worker.fetch(request, env, { waitUntil() {} });
    assert.equal(response.status, 200);
    return (await response.json()).account.role;
  }
  assert.equal(await login(replacement.username, 'replacement-password'), 'admin');
  assert.equal(await login(original.username, password), 'user');
  assert.equal(await store.authenticateAccount(original.username, env.TOKENFLY_RELAY_ADMIN_PASSWORD!), undefined);
  db.prepare('DELETE FROM accounts WHERE id = ?').run(original.id);
  assert.equal((await store.ensureAdminAccount(original.username, password)).id, replacement.id);
  assert.equal(await store.getAccountByUsername(original.username), undefined);
});

class Socket implements CfWebSocket {
  readyState = 1;
  messages: string[] = [];
  attachment: unknown;
  constructor(attachment?: unknown) { this.attachment = attachment; }
  accept() {}
  send(message: string) { this.messages.push(JSON.parse(message).type); }
  close() { this.readyState = 3; }
  serializeAttachment(value: unknown) { this.attachment = structuredClone(value); }
  deserializeAttachment() { return structuredClone(this.attachment); }
}

test('single-room takeover detaches all old multiplex rooms without dropping the new connection', async (t) => {
  const host = 'a'.repeat(32);
  const target = '1'.repeat(32);
  const other = '2'.repeat(32);
  const empty = '3'.repeat(32);
  const old = new Socket({ kind: 'multiplex', endpointId: host, joinedRooms: [target, other, empty] });
  const peer = new Socket({ kind: 'room', endpointId: 'b'.repeat(32), roomId: target, role: 'b' });
  const otherPeer = new Socket({ kind: 'room', endpointId: 'c'.repeat(32), roomId: other, role: 'b' });
  const next = new Socket();
  const state = {
    storage: {} as DurableObjectStorage, getWebSockets: () => [old, peer, otherPeer], acceptWebSocket() {},
  };
  const hub = new RelayHubDO(state, {} as RelayWorkerEnv);
  async function rooms() {
    const response = await hub.fetch(new Request('https://hub/_internal/presence'));
    return (await response.json()).activeRooms;
  }
  assert.equal(await rooms(), 3);

  // Node has neither WebSocketPair nor a Response constructor accepting HTTP 101.
  const runtime = globalThis as typeof globalThis & { WebSocketPair?: unknown };
  const previousPair = runtime.WebSocketPair;
  runtime.WebSocketPair = class { 0 = new Socket(); 1 = next; };
  t.after(() => {
    if (previousPair === undefined) delete runtime.WebSocketPair;
    else runtime.WebSocketPair = previousPair;
  });
  const NativeResponse = Response;
  t.mock.method(globalThis, 'Response', class extends NativeResponse {
    constructor(body: BodyInit | null, init: ResponseInit) {
      super(body, init.status === 101 ? { status: 200 } : init);
    }
  });
  await hub.fetch(new Request(`https://hub/_ws/room?roomId=${target}&role=a&endpointId=${host}`));
  assert.equal(old.readyState, 3);
  assert.equal(await rooms(), 2);
  hub.webSocketClose(old);
  assert.deepEqual(otherPeer.messages, ['peer-offline']);
  assert.deepEqual(peer.messages, ['peer-offline', 'peer-online']);
  assert.deepEqual(next.messages, ['peer-online']);
  hub.webSocketClose(otherPeer);
  assert.equal(await rooms(), 1);
  hub.webSocketClose(next);
  assert.deepEqual(peer.messages, ['peer-offline', 'peer-online', 'peer-offline']);
  hub.webSocketClose(peer);
  assert.equal(await rooms(), 0);
});

test('Worker login cookieOnly omits plaintext token and enforces per-username rate limit', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const database = localD1(db);
  const store = new D1RelayStore(database);
  await store.createAccount({
    username: 'console@example.org',
    password: 'console-password-1234',
    role: 'user',
  });

  const seenBuckets: string[] = [];
  const env: RelayWorkerEnv = {
    RELAY_DB: database,
    RELAY_HUB: {
      idFromName: (name) => name,
      get: () => ({
        fetch: async (input: string | Request, init?: RequestInit) => {
          const url = typeof input === 'string' ? input : input.url;
          if (url.endsWith('/_internal/rate') && init?.body) {
            const parsed = JSON.parse(String(init.body)) as { bucketKey: string };
            seenBuckets.push(parsed.bucketKey);
          }
          return Response.json({ allowed: true });
        },
      }),
    },
    TOKENFLY_RELAY_ADMIN_TOKEN: 'b'.repeat(64),
  };

  const res = await worker.fetch(
    new Request('https://relay.test/api/v1/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        username: 'console@example.org',
        password: 'console-password-1234',
        cookieOnly: true,
      }),
    }),
    env,
    { waitUntil() {} },
  );
  assert.equal(res.status, 200);
  assert.match(res.headers.get('set-cookie') ?? '', /tokenfly_session=[0-9a-f]{64};.*HttpOnly/i);
  const body = (await res.json()) as { account: { username: string }; token?: string };
  assert.equal(body.account.username, 'console@example.org');
  assert.equal(body.token, undefined);
  assert.ok(seenBuckets.includes('login-user:console@example.org'));
});

test('RelayHubDO enforces room-level account isolation', async (t) => {
  const room = '4'.repeat(32);
  const accA = 'a'.repeat(32);
  const accB = 'b'.repeat(32);
  const hostWs = new Socket({ kind: 'room', endpointId: '1'.repeat(32), accountId: accA, roomId: room, role: 'a' });
  const peerNext = new Socket();
  const state = {
    storage: {} as DurableObjectStorage,
    getWebSockets: () => [hostWs],
    acceptWebSocket() {},
  };
  const hub = new RelayHubDO(state, {} as RelayWorkerEnv);

  const runtime = globalThis as typeof globalThis & { WebSocketPair?: unknown };
  const previousPair = runtime.WebSocketPair;
  runtime.WebSocketPair = class { 0 = new Socket(); 1 = peerNext; };
  t.after(() => {
    if (previousPair === undefined) delete runtime.WebSocketPair;
    else runtime.WebSocketPair = previousPair;
  });
  const NativeResponse = Response;
  t.mock.method(globalThis, 'Response', class extends NativeResponse {
    constructor(body: BodyInit | null, init: ResponseInit) {
      super(body, init.status === 101 ? { status: 200 } : init);
    }
  });

  // Different account cannot join the occupied room.
  const crossAcc = await hub.fetch(
    new Request(`https://hub/_ws/room?roomId=${room}&role=b&endpointId=${'2'.repeat(32)}&accountId=${accB}`),
  );
  assert.equal(crossAcc.status, 403);

  // Unbound endpoint cannot join an account-owned room.
  const unbound = await hub.fetch(
    new Request(`https://hub/_ws/room?roomId=${room}&role=b&endpointId=${'3'.repeat(32)}`),
  );
  assert.equal(unbound.status, 403);

  // Same account joins cleanly.
  const sameAcc = await hub.fetch(
    new Request(`https://hub/_ws/room?roomId=${room}&role=b&endpointId=${'4'.repeat(32)}&accountId=${accA}`),
  );
  assert.equal(sameAcc.status, 200);
});


test('Worker filters all routes using edge country metadata before D1 and Durable Objects', async () => {
  async function check(country: string | null, path: string, allowed = 'cn US') {
    const env = {
      TOKENFLY_RELAY_ADMIN_TOKEN: 'a'.repeat(64),
      TOKENFLY_RELAY_ALLOWED_COUNTRIES: allowed,
    } as RelayWorkerEnv;
    const headers = new Headers({ 'cf-ipcountry': 'CN' });
    if (path === '/v1/host/multiplex') headers.set('upgrade', 'websocket');
    const request = Object.assign(new Request('https://relay.test' + path, {
      headers, method: path === '/api/v1/auth/login' ? 'POST' : 'GET',
    }), { cf: { country } });
    return (await worker.fetch(request, env, { waitUntil() {} })).status;
  }
  assert.equal(await check('CN', '/healthz'), 200);
  assert.equal(await check('US', '/healthz'), 200);
  assert.equal(await check(null, '/healthz', ''), 200);
  assert.equal(await check('US', '/healthz', 'USA'), 500);
  for (const path of ['/', '/app.js', '/healthz', '/api/v1/auth/login', '/v1/host/multiplex']) {
    for (const country of ['JP', 'XX', 'T1', null]) assert.equal(await check(country, path), 403);
  }
});

class InspectableSocket extends Socket {
  binaryFrames: number[] = [];
  controlEvents: Array<{ type: string; roomId?: string }> = [];
  closeCode?: number;
  override send(message: unknown) {
    if (typeof message === 'string') {
      const parsed = JSON.parse(message) as { type: string; roomId?: string };
      this.messages.push(parsed.type);
      this.controlEvents.push(parsed);
      return;
    }
    const len = message instanceof ArrayBuffer ? message.byteLength : (message as Uint8Array).byteLength;
    this.binaryFrames.push(len);
  }
  override close(code?: number) {
    this.closeCode = code;
    this.readyState = 3;
  }
}

function patchCfUpgrade(t: test.TestContext, queue: InspectableSocket[]) {
  const runtime = globalThis as typeof globalThis & { WebSocketPair?: unknown };
  const previousPair = runtime.WebSocketPair;
  runtime.WebSocketPair = class {
    0 = new InspectableSocket();
    1 = queue.shift() ?? new InspectableSocket();
  };
  t.after(() => {
    if (previousPair === undefined) delete runtime.WebSocketPair;
    else runtime.WebSocketPair = previousPair;
  });
  const NativeResponse = Response;
  t.mock.method(globalThis, 'Response', class extends NativeResponse {
    constructor(body: BodyInit | null, init: ResponseInit) {
      super(body, init.status === 101 ? { status: 200, ...(init.headers ? { headers: init.headers } : {}) } : init);
    }
  });
}

function hexFrame(roomId: string, payloadByte = 0x42): ArrayBuffer {
  const buf = new Uint8Array(17);
  for (let i = 0; i < 16; i++) buf[i] = Number.parseInt(roomId.slice(i * 2, i * 2 + 2), 16);
  buf[16] = payloadByte;
  return buf.buffer;
}

test('D1RelayStore caches relayId across instances and resolves endpoint account state in one query', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const raw = localD1(db);
  let prepares = 0;
  const database: D1Database = {
    prepare(sql) { prepares += 1; return raw.prepare(sql); },
    batch: raw.batch,
    exec: raw.exec,
  };
  const storeA = new D1RelayStore(database);
  const relayId = await storeA.getRelayId();
  const afterFirst = prepares;
  const storeB = new D1RelayStore(database);
  assert.equal(await storeB.getRelayId(), relayId);
  assert.equal(prepares, afterFirst, 'second D1RelayStore should reuse isolate-level relayId cache');

  const account = await storeA.createAccount({ username: 'owner@example.org', password: 'owner-password-123', role: 'user' });
  const pub = new Uint8Array(65);
  pub[0] = 4;
  pub[1] = 7;
  const epOwned = 'a'.repeat(32);
  const epUnbound = 'b'.repeat(32);
  const now = Date.now();
  const insertEp = db.prepare(
    'INSERT INTO endpoints(id, public_key, revoked, account_id, device_id, device_role, label, created_at) VALUES (?, ?, 0, ?, ?, ?, ?, ?)',
  );
  insertEp.run(epOwned, pub, account.id, 'dev-1', 'host', 'mac', now);
  insertEp.run(epUnbound, pub, null, 'dev-2', 'client', 'phone', now);

  prepares = 0;
  const active = await storeB.getEndpointWithAccount(epOwned);
  assert.equal(prepares, 1);
  assert.equal(active?.endpoint.id, epOwned);
  assert.equal(active?.accountDisabled, false);

  db.prepare('UPDATE accounts SET disabled = 1 WHERE id = ?').run(account.id);
  assert.equal((await storeB.getEndpointWithAccount(epOwned))?.accountDisabled, true);

  db.prepare('DELETE FROM accounts WHERE id = ?').run(account.id);
  assert.equal((await storeB.getEndpointWithAccount(epOwned))?.accountDisabled, true);

  const unbound = await storeB.getEndpointWithAccount(epUnbound);
  assert.equal(unbound?.accountDisabled, false);
  assert.equal(await storeB.getEndpointWithAccount('not-hex'), undefined);
});

test('RelayHubDO enforces inline rateKey/nonce on single-RTT upgrade and sends peer-reconnected when opted in', async (t) => {
  const peer = new InspectableSocket();
  const host1 = new InspectableSocket();
  const host2 = new InspectableSocket();
  patchCfUpgrade(t, [peer, host1, host2]);
  const kv = new Map<string, unknown>();
  const storage = {
    async get<T>(key: string) { return kv.get(key) as T | undefined; },
    async put(key: string, value: unknown) { kv.set(key, value); },
    async delete(key: string) { return kv.delete(key); },
  } as unknown as DurableObjectStorage;
  const hub = new RelayHubDO(
    { storage, getWebSockets: () => [], acceptWebSocket() {} },
    {} as RelayWorkerEnv,
  );
  const room = '1'.repeat(32);
  const epPeer = '2'.repeat(32);
  const epHost = '3'.repeat(32);
  const nonceA = 'a'.repeat(32);
  const nonceB = 'b'.repeat(32);
  const nonceC = 'c'.repeat(32);

  assert.equal((await hub.fetch(new Request(`https://hub/_ws/room?roomId=${room}&role=b&endpointId=${epPeer}&nonce=bad`))).status, 401);
  assert.equal((await hub.fetch(new Request(`https://hub/_ws/room?roomId=${room}&role=b&endpointId=${epPeer}&nonce=${nonceA}&rateKey=k1&rateLimit=1&features=reconnected`))).status, 200);
  assert.equal((await hub.fetch(new Request(`https://hub/_ws/room?roomId=${room}&role=b&endpointId=${epPeer}&nonce=${nonceA}&rateKey=k2&rateLimit=5`))).status, 401);
  assert.equal((await hub.fetch(new Request(`https://hub/_ws/room?roomId=${room}&role=b&endpointId=${epPeer}&nonce=${nonceB}&rateKey=k1&rateLimit=1`))).status, 429);

  assert.equal((await hub.fetch(new Request(`https://hub/_ws/room?roomId=${room}&role=a&endpointId=${epHost}&nonce=${nonceB}`))).status, 200);
  assert.equal((await hub.fetch(new Request(`https://hub/_ws/room?roomId=${room}&role=a&endpointId=${epHost}&nonce=${nonceC}`))).status, 200);
  assert.deepEqual(peer.messages, ['peer-online', 'peer-reconnected']);
  assert.equal(host1.readyState, 3);
});

test('RelayHubDO supports room-scoped multiplex supersede, join-batch replace, duplicate join snapshot, and soft per-room rate limit', async (t) => {
  const host = 'f'.repeat(32);
  const r1 = '1'.repeat(32);
  const r2 = '2'.repeat(32);
  const r3 = '3'.repeat(32);
  const empty = '4'.repeat(32);
  const oldMux = new InspectableSocket({ kind: 'multiplex', endpointId: host, joinedRooms: [r1, r2, r3] });
  const peer1 = new InspectableSocket({ kind: 'room', endpointId: 'a'.repeat(32), roomId: r1, role: 'b' });
  const peer2 = new InspectableSocket({ kind: 'room', endpointId: 'b'.repeat(32), roomId: r2, role: 'b' });
  const newMux = new InspectableSocket();
  patchCfUpgrade(t, [newMux]);
  const hub = new RelayHubDO(
    { storage: {} as DurableObjectStorage, getWebSockets: () => [oldMux, peer1, peer2], acceptWebSocket() {} },
    { TOKENFLY_RELAY_MAX_FRAMES_PER_10S: '2' } as RelayWorkerEnv,
  );
  const muxRes = await hub.fetch(new Request(`https://hub/_ws/multiplex?endpointId=${host}`));
  assert.equal(muxRes.status, 200);
  assert.ok((muxRes.headers.get('x-tokenfly-features') ?? '').split(',').includes('join-batch'));

  // Move only r1: oldMux stays alive for r2 and r3.
  hub.webSocketMessage(newMux, JSON.stringify({ type: 'join-batch', roomIds: [r1] }));
  assert.equal(oldMux.readyState, 1);

  // Duplicate join on r1 returns peer-online snapshot; duplicate join on empty room returns peer-offline.
  newMux.controlEvents.length = 0;
  hub.webSocketMessage(newMux, JSON.stringify({ type: 'join', roomId: r1 }));
  assert.deepEqual(newMux.controlEvents, [{ type: 'peer-online', roomId: r1 }]);
  hub.webSocketMessage(newMux, JSON.stringify({ type: 'join', roomId: empty }));
  hub.webSocketMessage(newMux, JSON.stringify({ type: 'join', roomId: empty }));
  assert.deepEqual(newMux.controlEvents.slice(-1), [{ type: 'peer-offline', roomId: empty }]);
  hub.webSocketMessage(newMux, JSON.stringify({ type: 'leave', roomId: empty }));

  // Move r2 with replace=true: oldMux (still holding r3) closes cleanly.
  hub.webSocketMessage(newMux, JSON.stringify({ type: 'join-batch', roomIds: [r2], replace: true }));
  assert.equal(oldMux.readyState, 3);

  // Soft per-room rate limit (maxFramesPer10s=2, 2 rooms -> hard limit=8).
  newMux.controlEvents.length = 0;
  hub.webSocketMessage(newMux, hexFrame(r1));
  hub.webSocketMessage(newMux, hexFrame(r1));
  hub.webSocketMessage(newMux, hexFrame(r1));
  hub.webSocketMessage(newMux, hexFrame(r1));
  assert.equal(peer1.binaryFrames.length, 2);
  assert.equal(newMux.readyState, 1);
  assert.deepEqual(newMux.controlEvents, [{ type: 'rate-limited', roomId: r1 }]);

  // Healthy sibling room r2 still forwards frames while r1 is throttled.
  hub.webSocketMessage(newMux, hexFrame(r2));
  assert.equal(peer2.binaryFrames.length, 1);

  // Exceeding scaledLimit * 2 (8) closes the multiplex socket with 1008.
  for (let i = 0; i < 4; i++) hub.webSocketMessage(newMux, hexFrame(r1));
  assert.equal(newMux.readyState, 3);
  assert.equal(newMux.closeCode, 1008);
});

test('RelayHubDO SQL consumeReplayNonce succeeds when unconsumed write cursor reports rowsWritten 0', async (t) => {
  const nonces = new Map<string, number>();
  const sql = {
    exec(query: string, ...bindings: unknown[]) {
      const q = query.trim();
      if (q.startsWith('DELETE FROM used_nonces WHERE expires_at <= ?')) {
        const cutoff = Number(bindings[0]);
        for (const [k, exp] of nonces) {
          if (exp <= cutoff) nonces.delete(k);
        }
        return { rowsWritten: 0, toArray: () => [], one: () => ({}) };
      }
      if (q.startsWith('SELECT COUNT(*) AS cnt FROM used_nonces')) {
        return { rowsWritten: 0, toArray: () => [{ cnt: nonces.size }], one: () => ({ cnt: nonces.size }) };
      }
      if (q.startsWith('SELECT expires_at FROM used_nonces WHERE cache_key = ?')) {
        const exp = nonces.get(String(bindings[0]));
        const rows = exp === undefined ? [] : [{ expires_at: exp }];
        return { rowsWritten: 0, toArray: () => rows, one: () => rows[0] };
      }
      if (q.startsWith('INSERT OR REPLACE INTO used_nonces')) {
        nonces.set(String(bindings[0]), Number(bindings[1]));
        return { rowsWritten: 0, toArray: () => [], one: () => ({}) };
      }
      return { rowsWritten: 0, toArray: () => [], one: () => ({ cnt: 0 }) };
    },
  };
  const makeHub = () => new RelayHubDO(
    { storage: { sql } as unknown as DurableObjectStorage, getWebSockets: () => [], acceptWebSocket() {} },
    {} as RelayWorkerEnv,
  );
  patchCfUpgrade(t, [new InspectableSocket(), new InspectableSocket(), new InspectableSocket()]);
  const ep = '4'.repeat(32);
  const room = '5'.repeat(32);
  const nonce1 = 'd'.repeat(32);
  const nonce2 = 'e'.repeat(32);

  const hub1 = makeHub();
  assert.equal((await hub1.fetch(new Request(`https://hub/_ws/room?roomId=${room}&role=b&endpointId=${ep}&nonce=${nonce1}`))).status, 200);
  assert.equal((await hub1.fetch(new Request(`https://hub/_ws/room?roomId=${room}&role=b&endpointId=${ep}&nonce=${nonce1}`))).status, 401);

  // Cold DO instance (empty in-memory cache) reads SQLite state and still rejects replay while accepting fresh nonce.
  const hub2 = makeHub();
  assert.equal((await hub2.fetch(new Request(`https://hub/_ws/room?roomId=${room}&role=b&endpointId=${ep}&nonce=${nonce1}`))).status, 401);
  assert.equal((await hub2.fetch(new Request(`https://hub/_ws/room?roomId=${room}&role=b&endpointId=${ep}&nonce=${nonce2}`))).status, 200);
});
