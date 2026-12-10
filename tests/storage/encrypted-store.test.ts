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
