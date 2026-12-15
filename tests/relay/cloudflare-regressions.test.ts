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
