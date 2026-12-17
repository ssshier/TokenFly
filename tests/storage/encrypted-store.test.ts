import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EncryptedStore, parseStorageKey, type StoredSession } from '../../packages/storage/src/encrypted-store.ts';
import { SessionManager } from '../../packages/core/src/sessions.ts';

const fixture = fileURLToPath(new URL('../fixtures/fake-agent.mjs', import.meta.url));

test('snapshots are encrypted on disk and a wrong key is rejected', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'tokenfly-store-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const key = randomBytes(32);
  assert.deepEqual(parseStorageKey(key.toString('base64')), key);
  assert.throws(() => parseStorageKey('not-a-key'), /32-byte/);
  const store = new EncryptedStore(dir, key);
  const marker = 'private-session-content-77a9';
  store.save({
    view: { id: 'session-1', agent: 'codex', workspace: '/private/project', title: marker, status: 'idle', revision: 1, timeline: [], historyTruncated: false, canAttemptResume: false, approvals: [] },
    agentSessionId: 'agent-session-1', operations: [],
  });
  assert.equal(store.load()[0].view.title, marker);
  for (const file of ['tokenfly.sqlite', 'tokenfly.sqlite-wal']) {
    const bytes = await readFile(join(dir, file));
    assert.equal(bytes.includes(Buffer.from(marker)), false);
    assert.equal(bytes.includes(Buffer.from('/private/project')), false);
  }
  store.close();
  assert.throws(() => new EncryptedStore(dir, randomBytes(32)), /incorrect or local data is damaged/);
  const reopened = new EncryptedStore(dir, key);
  assert.equal(reopened.load()[0].view.title, marker);
  reopened.close();
});

test('restart preserves accepted operation IDs and marks an active turn unknown', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'tokenfly-restore-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const key = randomBytes(32);
  const command = { command: process.execPath, args: [fixture] };
  const first = new SessionManager({ workspace: dir, commands: { codex: command }, store: new EncryptedStore(dir, key) });
  const session = await first.create('codex', 'creation_restore');
  const sent = first.prompt(session.id, 'operation_restore', 'wait');
  first.close();
  const second = new SessionManager({ workspace: dir, commands: { codex: command }, store: new EncryptedStore(dir, key) });
  assert.equal(second.get(session.id).status, 'unknown');
  assert.equal((await second.create('codex', 'creation_restore')).id, session.id);
  await assert.rejects(second.resume(session.id), /unknown/);
  assert.equal(second.prompt(session.id, 'operation_restore', 'wait').runId, sent.runId);
  assert.throws(() => second.prompt(session.id, 'operation_new', 'new prompt'), /not ready/);
  second.close();
  const third = new SessionManager({ workspace: dir, commands: { codex: command }, store: new EncryptedStore(dir, key) });
  assert.equal(third.get(session.id).status, 'unknown');
  assert.match(third.get(session.id).error ?? '', /结果待确认/);
  third.close();
});

test('an idle session can explicitly reload ACP history without duplicating cached messages', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'tokenfly-resume-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const key = randomBytes(32);
  const command = { command: process.execPath, args: [fixture, 'support-load'] };
  const first = new SessionManager({ workspace: dir, commands: { codex: command }, store: new EncryptedStore(dir, key) });
  const session = await first.create('codex', 'creation_resume');
  first.prompt(session.id, 'operation_before_resume', 'hello');
  const deadline = Date.now() + 3000;
  while (first.get(session.id).status !== 'idle') {
    if (Date.now() > deadline) throw new Error('Timed out waiting for prompt');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  first.close();
  const second = new SessionManager({ workspace: dir, commands: { codex: command }, store: new EncryptedStore(dir, key) });
  t.after(() => second.close());
  assert.equal(second.get(session.id).canAttemptResume, true);
  const resumed = await second.resume(session.id);
  assert.equal(resumed.status, 'idle');
  assert.deepEqual(resumed.timeline.map((item) => item.text), ['之前的问题', '之前的回答']);
  second.prompt(session.id, 'operation_after_resume', 'hello again');
});

test('a storage failure prevents dispatching a newly accepted prompt', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'tokenfly-store-failure-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let saves = 0;
  const store = { load: () => [], save: () => { if (++saves > 2) throw new Error('disk full'); }, remove: () => {}, close: () => {} };
  const command = { command: process.execPath, args: [fixture] };
  const manager = new SessionManager({ workspace: dir, commands: { codex: command }, store });
  t.after(() => manager.close());
  const session = await manager.create('codex');
  assert.throws(() => manager.prompt(session.id, 'operation_storage', 'hello'), /message was not sent/);
  assert.equal(manager.get(session.id).timeline.length, 0);
});

test('a storage failure after session creation keeps the reservation for recovery', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'tokenfly-creation-failure-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let saves = 0;
  let removed = false;
  const store = { load: () => [], save: () => { if (++saves > 1) throw new Error('disk full'); }, remove: () => { removed = true; }, close: () => {} };
  const command = { command: process.execPath, args: [fixture] };
  const manager = new SessionManager({ workspace: dir, commands: { codex: command }, store });
  t.after(() => manager.close());
  await assert.rejects(manager.create('codex', 'creation_storage_failure'), /result is unknown/);
  assert.equal(removed, false);
  assert.equal(manager.list()[0].status, 'unknown');
});

test('a storage failure before recovery leaves the historical session available for inspection', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'tokenfly-recovery-failure-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let record: StoredSession | undefined;
  let failWrites = false;
  const store = {
    load: () => record ? [structuredClone(record)] : [],
    save: (value: StoredSession) => { if (failWrites) throw new Error('disk full'); record = structuredClone(value); },
    remove: () => {}, close: () => {},
  };
  const command = { command: process.execPath, args: [fixture, 'support-load'] };
  const first = new SessionManager({ workspace: dir, commands: { codex: command }, store });
  const created = await first.create('codex');
  first.close();
  failWrites = true;
  const second = new SessionManager({ workspace: dir, commands: { codex: command }, store });
  t.after(() => second.close());
  await assert.rejects(second.resume(created.id), /recovery was not started/);
  assert.equal(second.get(created.id).status, 'failed');
  assert.equal(second.get(created.id).canAttemptResume, true);
});

test('v2 store wipes pre-release v1 database cleanly, pages >200 items, ref-counts attachments, and searches encrypted items', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'tokenfly-store-v2-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const key = randomBytes(32);

  // 1. Simulate a pre-release v1 SQLite database and verify automatic wipe under v2
  const { DatabaseSync } = await import('node:sqlite');
  const { createCipheriv } = await import('node:crypto');
  const legacyDb = new DatabaseSync(join(dir, 'tokenfly.sqlite'));
  legacyDb.exec('CREATE TABLE metadata (key TEXT PRIMARY KEY, value BLOB NOT NULL);');
  legacyDb.exec('CREATE TABLE sessions (id TEXT PRIMARY KEY, updated_at INTEGER NOT NULL, snapshot BLOB NOT NULL);');
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from('tokenfly-v1:key-check', 'utf8'));
  const v1Encrypted = Buffer.concat([cipher.update(Buffer.from('tokenfly-storage-v1')), cipher.final()]);
  const v1Check = Buffer.concat([nonce, cipher.getAuthTag(), v1Encrypted]);
  legacyDb.prepare('INSERT INTO metadata(key, value) VALUES (?, ?)').run('key-check', v1Check);
  legacyDb.prepare('INSERT INTO sessions(id, updated_at, snapshot) VALUES (?, ?, ?)').run('legacy-1', Date.now(), Buffer.from('old'));
  legacyDb.close();

  const store = new EncryptedStore(dir, key);
  t.after(() => store.close());
  assert.equal(store.load().length, 0);

  // 2. Store 250 timeline items and verify paged lazy loading beyond 200-item initial window
  const sharedAtt = {
    id: 'att-1',
    name: 'diagram.png',
    mimeType: 'image/png',
    size: 1024,
    sha256: 'a'.repeat(64),
    relativePath: '.tokenfly/uploads/diagram.png',
    source: 'upload' as const,
  };
  const timeline = Array.from({ length: 250 }, (_, idx) => ({
    id: `item-${idx + 1}`,
    sequence: idx + 1,
    kind: (idx % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
    text: idx === 10 ? 'Needle in deep history: quantum-bridge-42' : `Message #${idx + 1}`,
    ...(idx === 0 ? { attachments: [sharedAtt] } : {}),
  }));
  store.save({
    view: {
      id: 'sess-long',
      agent: 'claude',
      workspace: '/ws/long',
      title: 'Long Session',
      status: 'idle',
      revision: 250,
      updatedAt: Date.now(),
      projectionEpoch: 1,
      timeline,
      historyTruncated: false,
      canAttemptResume: false,
      approvals: [],
    },
    agentSessionId: 'agent-long',
    operations: [['op_1', { textHash: 'h1', runId: 'r1' }]],
  });

  assert.equal(store.countTimelineItems('sess-long'), 250);
  const loaded = store.load();
  assert.equal(loaded[0].view.timeline.length, 200);
  assert.equal(loaded[0].view.timeline[0].sequence, 51);
  assert.equal(loaded[0].view.timeline.at(-1)?.sequence, 250);

  const olderPage = store.loadHistoryPage('sess-long', 51, 30);
  assert.equal(olderPage.items.length, 30);
  assert.equal(olderPage.items[0].sequence, 21);
  assert.equal(olderPage.items.at(-1)?.sequence, 50);
  assert.equal(olderPage.hasMoreOlder, true);

  const oldestPage = store.loadHistoryPage('sess-long', 21, 30);
  assert.equal(oldestPage.items.length, 20);
  assert.equal(oldestPage.items[0].sequence, 1);
  assert.equal(oldestPage.hasMoreOlder, false);

  // 3. Encrypted cross-session search finds deep item #11
  const hits = store.searchTimeline('quantum-bridge-42');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].sessionId, 'sess-long');
  assert.equal(hits[0].sequence, 11);

  // 4. Attachment content-addressed ref counting across sessions
  store.save({
    view: {
      id: 'sess-ref2',
      agent: 'claude',
      workspace: '/ws/long',
      title: 'Ref 2',
      status: 'idle',
      revision: 1,
      updatedAt: Date.now(),
      projectionEpoch: 1,
      timeline: [{ id: 'i1', sequence: 1, kind: 'user', text: 'shared', attachments: [{ ...sharedAtt, id: 'att-2' }] }],
      historyTruncated: false,
      canAttemptResume: false,
      approvals: [],
    },
    agentSessionId: 'agent-ref2',
    operations: [],
  });
  assert.equal(store.getAttachmentRefCount(sharedAtt.sha256), 2);
  store.remove('sess-long');
  assert.equal(store.getAttachmentRefCount(sharedAtt.sha256), 1);
  store.remove('sess-ref2');
  assert.equal(store.getAttachmentRefCount(sharedAtt.sha256), 0);
});

test('loadHistoryPage countVisibleOnly skips tool/thought/turn.end across batches and respects safety caps', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'tokenfly-history-visible-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new EncryptedStore(dir, randomBytes(32));
  t.after(() => store.close());

  // Build 110 items:
  // 1..5: visible (user/assistant/notice)
  // 6..85: 80 tool/thought/turn.end items (forces multiple SQLite batches > 64)
  // 86..88: 3 visible items
  // 89..108: 20 tool items
  // 109..110: 2 visible items
  const timeline = Array.from({ length: 110 }, (_, idx) => {
    const seq = idx + 1;
    if (seq <= 5) {
      return seq === 3
        ? { id: `n-${seq}`, sequence: seq, kind: 'notice' as const, text: 'Warning notice', code: 'permission.mode' }
        : { id: `m-${seq}`, sequence: seq, kind: (seq % 2 === 1 ? 'user' : 'assistant') as 'user' | 'assistant', text: `msg ${seq}` };
    }
    if (seq <= 85) {
      if (seq === 85) return { id: `e-${seq}`, sequence: seq, kind: 'notice' as const, text: 'done', code: 'turn.end' };
      return { id: `t-${seq}`, sequence: seq, kind: (seq % 2 === 0 ? 'tool' : 'thought') as 'tool' | 'thought', text: `step ${seq}` };
    }
    if (seq <= 88) {
      return { id: `m-${seq}`, sequence: seq, kind: (seq % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant', text: `msg ${seq}` };
    }
    if (seq <= 108) {
      return { id: `t-${seq}`, sequence: seq, kind: 'tool' as const, text: `step ${seq}` };
    }
    return { id: `m-${seq}`, sequence: seq, kind: (seq === 109 ? 'user' : 'assistant') as 'user' | 'assistant', text: `msg ${seq}` };
  });

  store.save({
    view: {
      id: 'sess-vis',
      agent: 'claude',
      workspace: '/ws/vis',
      title: 'Visible Pagination',
      status: 'idle',
      revision: 110,
      updatedAt: Date.now(),
      projectionEpoch: 1,
      timeline,
      historyTruncated: false,
      canAttemptResume: false,
      approvals: [],
    },
    agentSessionId: 'agent-vis',
    operations: [],
  });

  // Load 5 visible items before 109 -> should span 89..108 (20 tools), 86..88 (3 visible), 6..85 (80 steps), 4..5 (2 visible).
  const page1 = store.loadHistoryPage('sess-vis', 109, 5, 256 * 1024, { countVisibleOnly: true, maxRawItems: 500 });
  assert.equal(page1.oldestSequence, 4);
  assert.equal(page1.items.length, 105);
  assert.equal(page1.items[0].sequence, 4);
  assert.equal(page1.items.at(-1)?.sequence, 108);
  assert.equal(page1.hasMoreOlder, true);

  // Remaining 1..3 (including non-turn.end notice at seq 3)
  const page2 = store.loadHistoryPage('sess-vis', 4, 5, 256 * 1024, { countVisibleOnly: true, maxRawItems: 500 });
  assert.deepEqual(page2.items.map((i) => i.sequence), [1, 2, 3]);
  assert.equal(page2.hasMoreOlder, false);

  // maxRawItems stops early while preserving hasMoreOlder
  const cappedRaw = store.loadHistoryPage('sess-vis', 109, 5, 256 * 1024, { countVisibleOnly: true, maxRawItems: 10 });
  assert.equal(cappedRaw.items.length, 10);
  assert.equal(cappedRaw.oldestSequence, 99);
  assert.equal(cappedRaw.hasMoreOlder, true);

  // maxBytes stops early when a page hits byte cap (still guarantees >= 1 item)
  const cappedBytes = store.loadHistoryPage('sess-vis', 109, 5, 50, { countVisibleOnly: true, maxRawItems: 500 });
  assert.equal(cappedBytes.items.length, 1);
  assert.equal(cappedBytes.oldestSequence, 108);
  assert.equal(cappedBytes.hasMoreOlder, true);
});
