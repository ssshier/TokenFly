import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { agentSkills } from '../../packages/core/src/agent-skills.ts';
import { SessionManager } from '../../packages/core/src/sessions.ts';

test('only exposes advertised skill names and descriptions using each adapter’s syntax', () => {
  const commands = [
    { name: '$design', description: 'Design', _meta: { path: '/private' } },
    { name: 'skill:inspect', description: 'Inspect' },
    { name: 'skill:inspect', description: 'Duplicate' },
    { name: 'compact' }, { name: 'skill:bad\nname' }, null,
  ];
  assert.deepEqual(agentSkills('codex', commands), [{ name: 'design', invocation: '$design', description: 'Design' }]);
  for (const agent of ['pi', 'omp'] as const) {
    assert.deepEqual(agentSkills(agent, commands), [{ name: 'inspect', invocation: '/skill:inspect', description: 'Inspect' }]);
  }
  assert.deepEqual(agentSkills('opencode', [{ name: 'design' }]), [{ name: 'design', invocation: '/design', description: '' }]);
});

test('delayed ACP commands are scoped to the agent, workspace and live session', async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), 'tf-skill-'));
  const other = await mkdtemp(join(tmpdir(), 'tf-other-'));
  const fixture = fileURLToPath(new URL('../fixtures/fake-agent.mjs', import.meta.url));
  const command = { command: process.execPath, args: [fixture, 'skills'] };
  const manager = new SessionManager({ workspace, workspaces: [other], commands: { codex: command, omp: command } });
  t.after(async () => {
    manager.close();
    for (const dir of [workspace, other]) await rm(dir, { recursive: true, force: true });
  });
  await manager.probeAgentOptions('codex', workspace);
  assert.deepEqual((await manager.listAgentSkills('codex', workspace)).map((s) => s.invocation), ['$design']);
  const live = await manager.create('omp');
  assert.deepEqual((await manager.listAgentSkills('omp', workspace, live.id)).map((s) => s.invocation), ['/skill:inspect', '/skill:style']);
  await assert.rejects(manager.listAgentSkills('codex', workspace, live.id), /does not match/);
  await assert.rejects(manager.listAgentSkills('omp', other, live.id), /does not match/);
  await assert.rejects(manager.listAgentSkills('omp', tmpdir()), /not registered/);
  assert.deepEqual(manager.get(live.id).timeline, []);
});
