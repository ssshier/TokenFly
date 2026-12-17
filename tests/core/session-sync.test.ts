import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { closeAndRemove } from '../fixtures/close-session.ts';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { RemoteRpcDispatcher } from '../../apps/tokenfly/src/relay-bridge.ts';
import { SessionManager } from '../../packages/core/src/sessions.ts';
import { parseRemoteRequest } from '../../packages/protocol/src/remote-rpc.ts';
import { EncryptedStore } from '../../packages/storage/src/encrypted-store.ts';
import {
  HISTORY_PAGE_VISIBLE_LIMIT,
  loadEarlierHistoryBatch,
  type HistoryTimelineItem,
} from '../../packages/protocol/src/history.ts';

const fixture = fileURLToPath(new URL('../fixtures/fake-agent.mjs', import.meta.url));
const DAY_MS = 24 * 60 * 60 * 1000;

async function waitUntil(fn: () => boolean, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!fn()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 15));
  }
}

test('turn timing survives delta sync, pagination, encrypted restart and matching ACP history', async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'tokenfly-turn-')));
  const key = randomBytes(32);
  let clock = 1_800_000_000_000;
  const open = () => new SessionManager({
    workspace: dir, store: new EncryptedStore(dir, key), now: () => clock,
    commands: { codex: { command: process.execPath, args: [fixture, 'support-load'] } },
  });
  let manager = open();
  t.after(() => closeAndRemove(manager, dir));
  const session = await manager.create('codex');
  const startedAt = clock;
  const { runId } = manager.prompt(session.id, 'timed-operation', '之前的问题');
  const afterRevision = manager.get(session.id).revision;
  clock += 142_000;
  await waitUntil(() => manager.get(session.id).status === 'idle');
  const delta = manager.syncSession(session.id, { knownEpoch: session.projectionEpoch, afterRevision });
  assert.equal(delta.mode, 'delta');
  const end = delta.items.at(-1)!;
  assert.equal(end.code, 'turn.end');
  assert.deepEqual(end.params, {
    runId, startedAt: String(startedAt), endedAt: String(clock), durationMs: '142000',
    promptSequence: String(afterRevision), answerSequence: String(delta.items[0].sequence),
  });
  assert.deepEqual(manager.syncSession(session.id, { pageSize: 1 }).items, [end]);
  manager.close();
  manager = open();
  assert.deepEqual(manager.get(session.id).timeline.at(-1), end);
  assert.deepEqual((await manager.resume(session.id)).timeline.at(-1), end);
  manager.prompt(session.id, 'timed-operation-2', 'steps');
  clock -= 100;
  await waitUntil(() => manager.get(session.id).status === 'idle');
  const timeline = manager.get(session.id).timeline;
  assert.equal(timeline.at(-1)?.params?.durationMs, '0');
  assert.equal(timeline.at(-1)?.params?.answerSequence, String(timeline.at(-2)?.sequence));
  assert.equal(timeline.at(-3)?.params?.status, 'completed');
  assert.equal(timeline.filter(item => item.code === 'turn.end').length, 2);
});

test('prunes sessions older than 30 days on load/sync while preserving active or recent sessions', async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'tokenfly-sync-retention-')));
  const key = randomBytes(32);
  let now = 1_800_000_000_000;

  const store1 = new EncryptedStore(dir, key);
  const oldTime = now - 35 * DAY_MS;
  const recentTime = now - 5 * DAY_MS;
  store1.save({
    view: {
      id: '11111111-1111-1111-1111-111111111111',
      agent: 'codex',
      workspace: dir,
      title: '35天前旧会话',
      status: 'idle',
      revision: 3,
      updatedAt: oldTime,
      projectionEpoch: 1,
      timeline: [{ id: 'm1', sequence: 1, kind: 'user', text: 'old' }],
      historyTruncated: false,
      canAttemptResume: true,
      approvals: [],
    },
    agentSessionId: 'agent-old',
    operations: [],
  });
  store1.save({
    view: {
      id: '22222222-2222-2222-2222-222222222222',
      agent: 'opencode',
      workspace: dir,
      title: '5天前近期会话',
      status: 'idle',
      revision: 4,
      updatedAt: recentTime,
      projectionEpoch: 1,
      timeline: [{ id: 'm2', sequence: 1, kind: 'user', text: 'recent' }],
      historyTruncated: false,
      canAttemptResume: true,
      approvals: [],
    },
    agentSessionId: 'agent-recent',
    operations: [],
  });
  store1.close();

  const store2 = new EncryptedStore(dir, key);
  const manager = new SessionManager({
    workspace: dir,
    commands: { codex: { command: process.execPath, args: [fixture] } },
    store: store2,
    retentionDays: 30,
    now: () => now,
  });
  t.after(() => closeAndRemove(manager, dir));

  const initialList = manager.getSyncList(0);
  assert.deepEqual(
    initialList.sessions.map((s) => s.id),
    ['22222222-2222-2222-2222-222222222222'],
  );
  assert.equal(initialList.retentionDays, 30);
  assert.equal(initialList.tombstones.some((tb) => tb.id === '11111111-1111-1111-1111-111111111111'), true);

  // Advance clock by 26 days -> 5-day-old session becomes 31 days old and expires cleanly.
  now += 26 * DAY_MS;
  const afterExpire = manager.getSyncList(initialList.serverTime - 1);
  assert.equal(afterExpire.sessions.length, 0);
  assert.equal(afterExpire.tombstones.some((tb) => tb.id === '22222222-2222-2222-2222-222222222222'), true);
});

test('supports incremental delta sync, paged older history, and delete tombstones', async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'tokenfly-sync-delta-')));
  const manager = new SessionManager({
    workspace: dir,
    commands: { codex: { command: process.execPath, args: [fixture] } },
  });
  t.after(() => closeAndRemove(manager, dir));

  const dispatcher = new RemoteRpcDispatcher(manager, 'b'.repeat(32));
  const call = async (method: string, params: Record<string, unknown> = {}) => {
    const raw = Buffer.from(JSON.stringify({ kind: 'request', requestId: 'req_sync_1', method, params }), 'utf8');
    return dispatcher.dispatch(parseRemoteRequest(raw));
  };

  const created = await manager.create('codex', 'op_sync_delta_1');
  for (let i = 1; i <= 5; i++) {
    manager.prompt(created.id, `op_msg_${i}_${'a'.repeat(8)}`, `消息 ${i}`);
    await waitUntil(() => manager.get(created.id).status === 'idle');
  }

  // Initial sync with small pageSize=3 returns snapshot tail + hasMoreOlder=true.
  const firstSync = await call('sessions.sync', { sessionId: created.id, pageSize: 3 });
  assert.equal(firstSync.ok, true);
  const firstResult = firstSync.result as {
    mode: string;
    projectionEpoch: number;
    items: Array<{ id: string; sequence: number; text: string }>;
    hasMoreOlder: boolean;
    oldestSequence: number;
    session: { revision: number };
  };
  assert.equal(firstResult.mode, 'snapshot');
  assert.equal(firstResult.items.length, 3);
  assert.equal(firstResult.hasMoreOlder, true);

  // Page older items backward cleanly without duplicates.
  const pageResp = await call('sessions.historyPage', {
    sessionId: created.id,
    projectionEpoch: firstResult.projectionEpoch,
    beforeSequence: firstResult.oldestSequence,
    limit: 5,
  });
  assert.equal(pageResp.ok, true);
  const page = pageResp.result as { items: Array<{ id: string; sequence: number }>; hasMoreOlder: boolean };
  assert.ok(page.items.length > 0);
  assert.ok(page.items.every((item) => item.sequence < firstResult.oldestSequence));

  // Send a new turn -> incremental delta sync returns only items updated after known revision.
  const prevRev = firstResult.session.revision;
  manager.prompt(created.id, 'op_msg_delta_new', '增量消息');
  await waitUntil(() => manager.get(created.id).status === 'idle');

  const deltaSync = await call('sessions.sync', {
    sessionId: created.id,
    knownEpoch: firstResult.projectionEpoch,
    afterRevision: prevRev,
    pageSize: 3,
  });
  assert.equal(deltaSync.ok, true);
  const delta = deltaSync.result as { mode: string; items: Array<{ text: string }>; session: { status: string } };
  assert.equal(delta.mode, 'delta');
  assert.ok(delta.items.some((item) => item.text.includes('增量消息')));
  assert.ok(delta.items.length < manager.get(created.id).timeline.length);

  // Delete session -> produces tombstone in sessions.list.
  const del = await call('sessions.delete', { sessionId: created.id });
  assert.equal(del.ok, true);
  const syncList = (await call('sessions.list', { sinceDeletedAt: 0 })).result as {
    sessions: Array<{ id: string }>;
    tombstones: Array<{ id: string; deletedAt: number }>;
  };
  assert.equal(syncList.sessions.length, 0);
  assert.equal(syncList.tombstones.some((tb) => tb.id === created.id), true);
});

test('discovers and imports only native sessions active within 30 days in registered workspaces', async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'tokenfly-sync-native-')));
  const manager = new SessionManager({
    workspace: dir,
    commands: {
      opencode: { command: process.execPath, args: [fixture, 'support-list'] },
      codex: { command: process.execPath, args: [fixture] },
      pi: { command: process.execPath, args: [fixture] },
      omp: { command: process.execPath, args: [fixture] },
    },
  });
  t.after(() => closeAndRemove(manager, dir));

  const dispatcher = new RemoteRpcDispatcher(manager, 'c'.repeat(32));
  const call = async (method: string, params: Record<string, unknown> = {}) => {
    const raw = Buffer.from(JSON.stringify({ kind: 'request', requestId: 'req_nat_1', method, params }), 'utf8');
    return dispatcher.dispatch(parseRemoteRequest(raw));
  };

  const discovered = await call('sessions.discoverNative', { agent: 'opencode', workspace: dir, refresh: true });
  assert.equal(discovered.ok, true);
  const native = (discovered.result as {
    nativeSessions: Array<{ agentSessionId: string; title: string; workspace: string; updatedAt: number; importedSessionId?: string }>;
  }).nativeSessions;

  assert.equal(native.length, 1);
  assert.equal(native[0].agentSessionId, 'native-recent-1');
  assert.equal(native[0].workspace, dir);
  assert.equal(native[0].importedSessionId, undefined);

  // Import native session -> replays history via session/load cleanly.
  const imported1 = await call('sessions.importNative', {
    agent: 'opencode',
    agentSessionId: native[0].agentSessionId,
    workspace: dir,
    title: native[0].title,
    updatedAt: native[0].updatedAt,
  });
  assert.equal(imported1.ok, true);
  const session = (imported1.result as { session: { id: string; timeline: Array<{ text: string }> } }).session;
  assert.deepEqual(session.timeline.map((item) => item.text), ['之前的问题', '之前的回答']);

  // Second import is idempotent and returns the same session without duplication.
  const imported2 = await call('sessions.importNative', {
    agent: 'opencode',
    agentSessionId: native[0].agentSessionId,
    workspace: dir,
  });
  assert.equal(imported2.ok, true);
  assert.equal((imported2.result as { session: { id: string } }).session.id, session.id);
  assert.equal(manager.summaries().length, 1);

  // Explicit stale timestamp (> 30d) is rejected on import too.
  const staleImport = await call('sessions.importNative', {
    agent: 'opencode',
    agentSessionId: 'native-stale-45d',
    workspace: dir,
    updatedAt: Date.now() - 45 * DAY_MS,
  });
  assert.equal(staleImport.ok, false);
  assert.match(staleImport.error?.message ?? '', /30/);
});

test('supports one-click batch import of recent native sessions without exceeding maxSessions', async (t) => {
  const dirA = realpathSync(mkdtempSync(join(tmpdir(), 'tokenfly-batch-a-')));
  const dirB = realpathSync(mkdtempSync(join(tmpdir(), 'tokenfly-batch-b-')));
  // Intentionally set maxSessions=1 while importing from 2 workspaces across multiple agents.
  const manager = new SessionManager({
    workspace: dirA,
    workspaces: [dirB],
    maxSessions: 1,
    commands: {
      opencode: { command: process.execPath, args: [fixture, 'support-list'] },
      codex: { command: process.execPath, args: [fixture, 'support-list'] },
      pi: { command: process.execPath, args: [fixture] },
      omp: { command: process.execPath, args: [fixture] },
    },
  });
  t.after(() => closeAndRemove(manager, dirA, dirB));

  const dispatcher = new RemoteRpcDispatcher(manager, 'd'.repeat(32));
  const call = async (method: string, params: Record<string, unknown> = {}) => {
    const raw = Buffer.from(JSON.stringify({ kind: 'request', requestId: 'req_batch_1', method, params }), 'utf8');
    return dispatcher.dispatch(parseRemoteRequest(raw));
  };

  const hello = await call('system.hello');
  assert.equal(hello.ok, true);
  const manifest = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'));
  assert.equal((hello.result as { daemonVersion: string }).daemonVersion, manifest.version);
  assert.ok(typeof (hello.result as { deviceName?: string }).deviceName === 'string' && (hello.result as { deviceName: string }).deviceName.length > 0);

  const batch1 = await call('sessions.importAllNative', { refresh: true });
  assert.equal(batch1.ok, true);
  const res1 = batch1.result as { importedCount: number; skippedCount: number; failedCount: number; sessions: Array<{ id: string; canAttemptResume: boolean }> };
  assert.equal(res1.importedCount, 2);
  assert.equal(res1.failedCount, 0);
  assert.ok(res1.sessions.every((s) => s.canAttemptResume));
  assert.equal(manager.summaries().length, 2);

  // Second batch import skips already-imported sessions idempotently.
  const batch2 = await call('sessions.importAllNative', { refresh: true });
  assert.equal(batch2.ok, true);
  const res2 = batch2.result as { importedCount: number; skippedCount: number };
  assert.equal(res2.importedCount, 0);
  assert.equal(res2.skippedCount, 2);
});

test('getHistoryPage defaults to 5 visible messages and bridges memory to SQLite', async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'tokenfly-history-bridge-')));
  const key = randomBytes(32);
  const store = new EncryptedStore(dir, key);
  // 230 items: 1..30 only in SQLite (after reload), 31..230 in memory (200-item window).
  // 1..20 visible, 21..45 tool/thought, 46..47 visible, 48..230 visible.
  const timeline = Array.from({ length: 230 }, (_, idx) => {
    const seq = idx + 1;
    if (seq >= 21 && seq <= 45) {
      return { id: `step-${seq}`, sequence: seq, kind: (seq % 2 === 0 ? 'tool' : 'thought') as 'tool' | 'thought', text: `tool output ${seq}` };
    }
    return { id: `msg-${seq}`, sequence: seq, kind: (seq % 2 === 1 ? 'user' : 'assistant') as 'user' | 'assistant', text: `message ${seq}` };
  });
  store.save({
    view: {
      id: '33333333-3333-3333-3333-333333333333',
      agent: 'codex',
      workspace: dir,
      title: 'Bridge Test',
      status: 'idle',
      revision: 230,
      updatedAt: Date.now(),
      projectionEpoch: 1,
      timeline,
      historyTruncated: false,
      canAttemptResume: false,
      approvals: [],
    },
    agentSessionId: 'agent-bridge',
    operations: [],
  });
  store.close();

  const manager = new SessionManager({
    workspace: dir,
    store: new EncryptedStore(dir, key),
    commands: { codex: { command: process.execPath, args: [fixture] } },
  });
  t.after(() => closeAndRemove(manager, dir));

  // Request before seq 48 (inside memory window 31..230) with default limit=5:
  // Memory has 46..47 (2 visible) + 31..45 (15 steps) -> must bridge into SQLite for 21..30 (10 steps) + 18..20 (3 visible).
  const page = manager.getHistoryPage('33333333-3333-3333-3333-333333333333', 1, 48);
  assert.equal(page.oldestSequence, 18);
  assert.equal(page.items.length, 30);
  assert.equal(page.items[0].sequence, 18);
  assert.equal(page.items.at(-1)?.sequence, 47);
  assert.equal(page.hasMoreOlder, true);
  const visible = page.items.filter((i) => i.kind !== 'tool' && i.kind !== 'thought');
  assert.deepEqual(visible.map((i) => i.sequence), [18, 19, 20, 46, 47]);
});

test('loadEarlierHistoryBatch continuously loads past tool-only and safety-capped pages', async () => {
  assert.equal(HISTORY_PAGE_VISIBLE_LIMIT, 5);
  const mk = (seq: number, kind: HistoryTimelineItem['kind'], text = `x${seq}`, code?: string): HistoryTimelineItem => ({
    id: `id-${seq}`,
    sequence: seq,
    kind,
    text,
    ...(code ? { code } : {}),
  });

  // 1) 10 tool-only/thought/turn.end pages, then a page with 2 visible, then a page with 3 visible.
  const requestedLimits: number[] = [];
  const result = await loadEarlierHistoryBatch({
    beforeSequence: 200,
    fetchPage: async (cursor, limit) => {
      requestedLimits.push(limit);
      if (cursor > 100) {
        const start = cursor - 10;
        return {
          items: [
            mk(start, 'tool'),
            mk(start + 1, 'thought'),
            mk(start + 2, 'notice', 'done', 'turn.end'),
          ],
          oldestSequence: start,
          hasMoreOlder: true,
        };
      }
      if (cursor === 100) {
        return {
          items: [mk(98, 'user'), mk(99, 'assistant')],
          oldestSequence: 98,
          hasMoreOlder: true,
        };
      }
      return {
        items: [mk(95, 'user'), mk(96, 'assistant'), mk(97, 'user')],
        oldestSequence: 95,
        hasMoreOlder: true,
      };
    },
  });
  // After 10 tool-only pages (visible=0), page 11 returns 2 visible and stops because pagesFetched (11) >= maxPages (8).
  assert.equal(result.aborted, false);
  assert.equal(result.pagesFetched, 11);
  assert.equal(result.visibleCount, 2);
  assert.equal(result.oldestSequence, 98);
  assert.equal(result.hasMoreOlder, true);
  assert.equal(requestedLimits[0], 5);

  // 2) Within maxPages, continues from partial visible (2) with remaining limit (3) to reach 5.
  const limits2: number[] = [];
  const result2 = await loadEarlierHistoryBatch({
    beforeSequence: 110,
    fetchPage: async (cursor, limit) => {
      limits2.push(limit);
      if (cursor === 110) return { items: [mk(108, 'user'), mk(109, 'assistant')], oldestSequence: 108, hasMoreOlder: true };
      return { items: [mk(105, 'user'), mk(106, 'assistant'), mk(107, 'notice', 'err', 'turn.error')], oldestSequence: 105, hasMoreOlder: false };
    },
  });
  assert.deepEqual(limits2, [5, 3]);
  assert.equal(result2.visibleCount, 5);
  assert.equal(result2.oldestSequence, 105);
  assert.equal(result2.hasMoreOlder, false);
  assert.deepEqual(result2.items.map((i) => i.sequence), [105, 106, 107, 108, 109]);

  // 3) Preserves partial pages via onPage when a later fetch fails, and guards against non-advancing cursor.
  const partial: number[] = [];
  await assert.rejects(() => loadEarlierHistoryBatch({
    beforeSequence: 50,
    fetchPage: async (cursor) => {
      if (cursor === 50) return { items: [mk(49, 'tool')], oldestSequence: 49, hasMoreOlder: true };
      throw new Error('network failed');
    },
    onPage: (page) => partial.push(...page.items.map((i) => i.sequence)),
  }), /network failed/);
  assert.deepEqual(partial, [49]);

  const stuck = await loadEarlierHistoryBatch({
    beforeSequence: 50,
    fetchPage: async () => ({ items: [mk(50, 'tool')], oldestSequence: 50, hasMoreOlder: true }),
  });
  assert.equal(stuck.hasMoreOlder, false);
  assert.equal(stuck.pagesFetched, 1);

  // 4) Aborts cleanly when shouldContinue flips false mid-flight.
  let active = true;
  const aborted = await loadEarlierHistoryBatch({
    beforeSequence: 50,
    shouldContinue: () => active,
    fetchPage: async () => {
      active = false;
      return { items: [mk(49, 'tool')], oldestSequence: 49, hasMoreOlder: true };
    },
  });
  assert.equal(aborted.aborted, true);
  assert.equal(aborted.items.length, 0);
});

test('keeps concurrent session order stable during execution and metadata updates', async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'tokenfly-order-')));
  const key = randomBytes(32);
  let clock = 1_800_000_000_000;
  const manager = new SessionManager({
    workspace: dir,
    store: new EncryptedStore(dir, key),
    now: () => clock,
    commands: { codex: { command: process.execPath, args: [fixture] } },
  });
  t.after(() => closeAndRemove(manager, dir));

  // Sessions created at the same timestamp sort deterministically by id.
  const first = await manager.create('codex');
  const second = await manager.create('codex');
  const tieExpected = [first.id, second.id].sort((a, b) => a.localeCompare(b));
  assert.deepEqual(manager.summaries().map((s) => s.id), tieExpected);
  assert.deepEqual(manager.list().map((s) => s.id), tieExpected);

  // Prompt A earlier (pauses on approval), then prompt B later (stays running).
  clock += 1_000;
  const promptATime = clock;
  manager.prompt(first.id, 'order-a-1', 'approval');
  await waitUntil(() => manager.get(first.id).status === 'waiting_approval');

  clock += 1_000;
  const promptBTime = clock;
  manager.prompt(second.id, 'order-b-1', 'wait');
  await waitUntil(() => manager.get(second.id).status === 'running');
  assert.deepEqual(manager.summaries().map((s) => s.id), [second.id, first.id]);

  // Approving A and letting it stream and finish does not move it ahead of B.
  clock += 5_000;
  const approvalId = manager.get(first.id).approvals[0]!.id;
  manager.approve(first.id, approvalId, 'allow');
  await waitUntil(() => manager.get(first.id).status === 'idle');
  assert.equal(manager.get(first.id).updatedAt, promptATime);
  assert.equal(manager.get(second.id).updatedAt, promptBTime);
  assert.deepEqual(manager.summaries().map((s) => s.id), [second.id, first.id]);

  // Metadata edits (rename/pin) also leave updatedAt and ordering unchanged.
  clock += 5_000;
  manager.updateMetadata(first.id, { title: 'Renamed A', pinned: true });
  assert.equal(manager.get(first.id).updatedAt, promptATime);
  assert.deepEqual(manager.summaries().map((s) => s.id), [second.id, first.id]);

  // Sending a new prompt on A bumps updatedAt and moves A above B, then stays fixed through streaming/tools.
  clock += 5_000;
  const promptA2Time = clock;
  manager.prompt(first.id, 'order-a-2', 'steps');
  assert.equal(manager.get(first.id).updatedAt, promptA2Time);
  assert.deepEqual(manager.summaries().map((s) => s.id), [first.id, second.id]);

  clock += 5_000;
  await waitUntil(() => manager.get(first.id).status === 'idle');
  assert.equal(manager.get(first.id).timeline.some((item) => item.kind === 'tool'), true);
  assert.equal(manager.get(first.id).updatedAt, promptA2Time);
  assert.deepEqual(manager.summaries().map((s) => s.id), [first.id, second.id]);

  // Cancelling B does not move it ahead of A.
  clock += 5_000;
  manager.cancel(second.id);
  await waitUntil(() => manager.get(second.id).status === 'idle');
  assert.equal(manager.get(second.id).updatedAt, promptBTime);
  assert.deepEqual(manager.summaries().map((s) => s.id), [first.id, second.id]);
});
