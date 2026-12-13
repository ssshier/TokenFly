import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RequestError } from '@agentclientprotocol/sdk';
import { resolveExternalAgentCommand } from '../../packages/core/src/agent-cli.ts';
import { SessionManager } from '../../packages/core/src/sessions.ts';
import { closeAndRemove } from '../fixtures/close-session.ts';

const fixture = fileURLToPath(new URL('../fixtures/fake-agent.mjs', import.meta.url));

async function setup(t: import('node:test').TestContext): Promise<SessionManager> {
  const directory = await mkdtemp(join(tmpdir(), 'tokenfly-test-'));
  const command = { command: process.execPath, args: [fixture] };
  const manager = new SessionManager({ workspace: directory, commands: { codex: command, opencode: command }, env: { ...process.env, TOKENFLY_DATA_KEY: 'private-key' } });
  t.after(() => closeAndRemove(manager, directory));
  return manager;
}

async function until(predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 3_000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for session state');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test('streams ACP messages and deduplicates the same operation', async (t) => {
  const manager = await setup(t);
  const session = await manager.create('codex');
  const first = manager.prompt(session.id, 'operation_001', 'hello');
  const repeated = manager.prompt(session.id, 'operation_001', 'hello');
  assert.equal(first.runId, repeated.runId);
  assert.throws(() => manager.prompt(session.id, 'operation_001', 'different'), /conflicts/);
  await until(() => manager.get(session.id).status === 'idle');
  const result = manager.get(session.id);
  assert.equal(result.timeline.filter((item) => item.kind === 'user').length, 1);
  assert.equal(result.timeline.find((item) => item.kind === 'assistant')?.text, '你好，完成。');
});

test('an approval can be answered once with an advertised option', async (t) => {
  const manager = await setup(t);
  const session = await manager.create('opencode');
  manager.prompt(session.id, 'operation_002', 'approval');
  await until(() => manager.get(session.id).status === 'waiting_approval');
  const approval = manager.get(session.id).approvals[0];
  assert.ok(approval);
  assert.throws(() => manager.approve(session.id, approval.id, 'invented'), /invalid/);
  manager.approve(session.id, approval.id, 'allow');
  assert.throws(() => manager.approve(session.id, approval.id, 'allow'), /no longer pending/);
  await until(() => manager.get(session.id).status === 'idle');
  assert.equal(manager.get(session.id).approvals.length, 0);
});

test('only an explicit cancellation stops the active turn', async (t) => {
  const manager = await setup(t);
  const session = await manager.create('codex');
  manager.prompt(session.id, 'operation_003', 'wait');
  await until(() => manager.get(session.id).status === 'running');
  manager.get(session.id); // Simulates a client reading and disconnecting.
  assert.equal(manager.get(session.id).status, 'running');
  manager.cancel(session.id);
  await until(() => manager.get(session.id).status === 'idle');
  assert.equal(manager.get(session.id).timeline.at(-1)?.code, 'turn.cancelled');
  assert.ok(Number(manager.get(session.id).timeline.at(-1)?.params?.durationMs) >= 0);
  assert.equal(manager.get(session.id).timeline.at(-1)?.text, 'Task cancelled');
});

test('closing an idle session releases a slot and supports explicit history loading', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'tokenfly-slots-'));
  const manager = new SessionManager({ workspace: directory, commands: { codex: { command: process.execPath, args: [fixture, 'support-load'] } } });
  t.after(() => closeAndRemove(manager, directory));
  const first = await manager.create('codex');
  const second = await manager.create('codex');
  await assert.rejects(manager.create('codex'), /limit reached/);
  manager.closeSession(first.id);
  assert.equal(manager.get(first.id).status, 'failed');
  assert.equal(manager.get(first.id).canAttemptResume, true);
  const third = await manager.create('codex');
  assert.equal(third.status, 'idle');
  manager.closeSession(second.id);
  assert.equal((await manager.resume(first.id)).status, 'idle');
  manager.prompt(first.id, 'operation_not_idle', 'wait');
  assert.throws(() => manager.closeSession(first.id), /idle/);
  manager.cancel(first.id);
});

test('a process crash leaves the result unknown and does not replay the prompt', async (t) => {
  const manager = await setup(t);
  const session = await manager.create('codex');
  const original = manager.prompt(session.id, 'operation_004', 'die');
  await until(() => manager.get(session.id).status === 'unknown');
  assert.equal(manager.prompt(session.id, 'operation_004', 'die').runId, original.runId);
  assert.equal(manager.get(session.id).timeline.filter((item) => item.kind === 'user').length, 1);
});

test('an explicit authentication rejection leaves the session usable', async (t) => {
  const manager = await setup(t);
  const session = await manager.create('codex');
  manager.prompt(session.id, 'operation_auth', 'auth');
  await until(() => manager.get(session.id).status === 'idle');
  assert.match(manager.get(session.id).error ?? '', /登录状态/);
  manager.prompt(session.id, 'operation_after_auth', 'hello');
  await until(() => manager.get(session.id).status === 'idle');
});

test('does not pass TokenFly secrets to the agent process', async (t) => {
  const manager = await setup(t);
  const session = await manager.create('opencode');
  manager.prompt(session.id, 'operation_005', 'envcheck');
  await until(() => manager.get(session.id).status === 'idle');
  assert.equal(manager.get(session.id).timeline.find((item) => item.kind === 'assistant')?.text, 'not-forwarded');
});

test('OpenCode honors OPENCODE_BIN and forwards provider configuration without TokenFly secrets', { skip: process.platform === 'win32' }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'tokenfly-opencode-env-'));
  const executable = join(directory, 'opencode');
  await writeFile(executable, `#!${process.execPath}\n${await readFile(fixture, 'utf8')}`, { mode: 0o755 });
  const manager = new SessionManager({
    workspace: directory,
    env: {
      PATH: '/usr/bin:/bin',
      OPENCODE_BIN: executable,
      ANTHROPIC_API_KEY: 'fixture-anthropic',
      OPENAI_BASE_URL: 'https://provider.example.invalid',
      AWS_REGION: 'fixture-region',
      TOKENFLY_RELAY_ADMIN_TOKEN: 'fixture-private-token',
    },
  });
  t.after(() => closeAndRemove(manager, directory));
  const session = await manager.create('opencode');
  manager.prompt(session.id, 'operation_provider_001', 'provider-env');
  await until(() => manager.get(session.id).status === 'idle');
  const answer = manager.get(session.id).timeline.find((item) => item.kind === 'assistant')?.text;
  assert.deepEqual(JSON.parse(answer ?? '{}'), {
    anthropic: 'fixture-anthropic',
    openaiBase: 'https://provider.example.invalid',
    awsRegion: 'fixture-region',
    privateToken: null,
  });
});

for (const mode of ['legacy-model', 'legacy-model-invalid']) {
  test(`falls back to session/set_model for ${mode}`, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'tokenfly-opencode-model-'));
    const manager = new SessionManager({ workspace: directory, commands: { opencode: { command: process.execPath, args: [fixture, mode] } } });
    t.after(() => closeAndRemove(manager, directory));
    const session = await manager.create('opencode');
    const updated = await manager.setConfigOption(session.id, 'model', 'model-b');
    assert.equal(updated.configOptions?.find((option) => option.id === 'model')?.currentValue, 'model-b');
    manager.prompt(session.id, 'operation_model_001', 'modelcheck');
    await until(() => manager.get(session.id).status === 'idle');
    assert.equal(manager.get(session.id).timeline.find((item) => item.kind === 'assistant')?.text, 'model-b');
  });
}

test('bounds long stream memory and discloses removed history', async (t) => {
  const manager = await setup(t);
  const session = await manager.create('opencode');
  manager.prompt(session.id, 'operation_006', 'large');
  await until(() => manager.get(session.id).status === 'idle');
  const snapshot = manager.get(session.id);
  assert.equal(snapshot.historyTruncated, true);
  assert.ok(snapshot.timeline.reduce((sum, item) => sum + item.text.length, 0) <= 1024 * 1024);
});

test('cancelling a turn with an open permission request clears that approval', async (t) => {
  const manager = await setup(t);
  const session = await manager.create('codex');
  manager.prompt(session.id, 'operation_007', 'approval');
  await until(() => manager.get(session.id).status === 'waiting_approval');
  const approvalId = manager.get(session.id).approvals[0].id;
  manager.cancel(session.id);
  await until(() => manager.get(session.id).status === 'idle');
  assert.equal(manager.get(session.id).approvals.length, 0);
  assert.throws(() => manager.approve(session.id, approvalId, 'allow'), /no longer pending/);
});

test('an unresponsive cancellation can be force-stopped without replaying the operation', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'tokenfly-stuck-'));
  const manager = new SessionManager({ workspace: directory, commands: { codex: { command: process.execPath, args: [fixture, 'ignore-term'] } } });
  t.after(() => closeAndRemove(manager, directory));
  const session = await manager.create('codex');
  const sent = manager.prompt(session.id, 'operation_stuck', 'wait');
  await until(() => manager.get(session.id).status === 'running');
  manager.cancel(session.id);
  assert.equal(manager.get(session.id).status, 'cancelling');
  manager.forceStop(session.id);
  assert.equal(manager.get(session.id).status, 'unknown');
  assert.match(manager.get(session.id).error ?? '', /子进程/);
  assert.equal(manager.prompt(session.id, 'operation_stuck', 'wait').runId, sent.runId);
  assert.throws(() => manager.prompt(session.id, 'operation_new_stuck', 'hello'), /not ready/);
});

test('a lost session creation result remains unknown and is not repeated', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'tokenfly-create-'));
  const manager = new SessionManager({ workspace: directory, commands: { codex: { command: process.execPath, args: [fixture, 'die-on-new'] } } });
  t.after(() => closeAndRemove(manager, directory));
  const first = await manager.create('codex', 'create_unknown');
  assert.equal(first.status, 'unknown');
  assert.equal((await manager.create('codex', 'create_unknown')).id, first.id);
  assert.equal(manager.list().length, 1);
});

test('autoParkIdle frees the oldest idle slot and allows retrying pre-dispatch failures', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'tokenfly-autopark-'));
  const cmd = { command: process.execPath, args: [fixture, 'support-load'] };
  const strict = new SessionManager({ workspace: directory, maxSessions: 1, commands: { codex: cmd, pi: cmd } });
  t.after(async () => { strict.close(); });
  const active = await strict.create('codex', 'op_active_1');
  await assert.rejects(strict.create('pi', 'op_retry_1'), /limit reached/);
  strict.closeSession(active.id);
  // Pre-dispatch rejection must not poison subsequent retries with the same operationId.
  const retried = await strict.create('pi', 'op_retry_1');
  assert.equal(retried.status, 'idle');

  const manager = new SessionManager({
    workspace: directory,
    maxSessions: 2,
    autoParkIdle: true,
    commands: { codex: cmd, pi: cmd, opencode: cmd },
  });
  t.after(() => closeAndRemove(manager, directory));
  const first = await manager.create('opencode');
  const second = await manager.create('codex');
  // Creating a 3rd session automatically parks the oldest idle session instead of failing.
  const third = await manager.create('pi');
  assert.equal(third.status, 'idle');
  assert.equal(manager.get(first.id).status, 'failed');
  assert.equal(manager.get(first.id).canAttemptResume, true);
  assert.equal(manager.get(second.id).status, 'idle');

  // If all slots are actively running, creating a new session still rejects without killing active work.
  manager.prompt(second.id, 'op_run_2', 'wait');
  manager.prompt(third.id, 'op_run_3', 'wait');
  await until(() => manager.get(second.id).status === 'running' && manager.get(third.id).status === 'running');
  await assert.rejects(manager.create('codex'), /已达到同时运行会话上限/);
  manager.cancel(second.id);
  manager.cancel(third.id);
});

test('OMP resolves an explicit binary or a Bun CLI from a minimal GUI PATH', { skip: process.platform === 'win32' }, async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'tokenfly-omp-'));
  const bin = join(home, '.bun', 'bin');
  const runtime = join(home, '.local', 'share', 'mise', 'installs', 'bun', 'latest', 'bin');
  await mkdir(bin, { recursive: true });
  await mkdir(runtime, { recursive: true });
  const env = { HOME: home, PATH: '/usr/bin:/bin', OMP_TEST: 'passed' };
  t.after(async () => { await rm(home, { recursive: true, force: true }); });
  assert.deepEqual(resolveExternalAgentCommand('omp', { ...env, OMP_BIN: '/custom/omp' }), {
    command: '/custom/omp', args: ['acp'],
  });
  await writeFile(join(bin, 'omp'), '#!/usr/bin/env bun\n', { mode: 0o755 });
  await writeFile(join(runtime, 'bun'), [
    '#!/bin/sh',
    '[ "$2" = "acp" ] && [ "$OMP_TEST" = "passed" ] || exit 1',
    'exec ' + JSON.stringify(process.execPath) + ' ' + JSON.stringify(fixture),
  ].join('\n'), { mode: 0o755 });
  const manager = new SessionManager({ workspace: home, env });
  t.after(() => manager.close());
  const session = await manager.create('omp');
  manager.prompt(session.id, 'operation_omp', 'hello');
  await until(() => manager.get(session.id).status === 'idle');
  assert.equal(manager.get(session.id).timeline.find((item) => item.kind === 'assistant')?.text, '你好，完成。');
});

test('default codex and pi commands resolve workspace adapters without relying on PATH', { timeout: 60_000 }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'tokenfly-default-cmds-'));
  const manager = new SessionManager({
    workspace: directory,
    env: { ...process.env, PATH: '/usr/bin:/bin' },
  });
  t.after(() => closeAndRemove(manager, directory));
  const assertAdapterReachable = async (agent: 'codex' | 'pi') => {
    try {
      const options = await manager.probeAgentOptions(agent, directory, true);
      assert.ok(options.length > 0);
    } catch (error) {
      // On unauthenticated CI runners, the workspace adapter still resolves,
      // launches, and completes ACP initialize before rejecting session/new
      // with JSON-RPC AUTH_REQUIRED (-32000).
      const code = (error as { code?: unknown } | null)?.code;
      const message = error instanceof Error ? error.message : String(error);
      if ((error instanceof RequestError || (error instanceof Error && error.name === 'RequestError')) && code === -32000 && /authentication required/i.test(message)) {
        return;
      }
      throw error;
    }
  };
  await assertAdapterReachable('codex');
  await assertAdapterReachable('pi');
});
