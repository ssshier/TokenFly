import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AGENT_IDS } from '../../packages/protocol/src/agents.ts';
import { AGENT_ADAPTERS, getAgentAdapter, listAgentAdapters } from '../../packages/core/src/adapters/index.ts';
import { detectClaudeAuthStatus } from '../../packages/core/src/adapters/claude.ts';
import { resolveClaudeBinary } from '../../packages/core/src/agent-cli.ts';
import { SessionManager } from '../../packages/core/src/sessions.ts';
import { closeAndRemove } from '../fixtures/close-session.ts';

async function until(predicate: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for condition');
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

test('AGENT_ADAPTERS registry covers every protocol AGENT_ID', () => {
  const adapters = listAgentAdapters();
  assert.deepEqual(adapters.map((a) => a.id), [...AGENT_IDS]);
  for (const id of AGENT_IDS) {
    const adapter = getAgentAdapter(id);
    assert.equal(adapter, AGENT_ADAPTERS[id]);
    assert.ok(adapter.displayName.length > 0);
  }
});

test('claudeAdapter resolves override, built-in bridge, binary, auth status, and local skills', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'tokenfly-claude-adapter-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const claudeAdapter = getAgentAdapter('claude');
  assert.deepEqual(claudeAdapter.resolveCommand({ CLAUDE_ACP_BIN: '/custom/claude-acp' }), {
    command: '/custom/claude-acp',
    args: [],
  });
  const defaultCmd = claudeAdapter.resolveCommand({});
  assert.equal(defaultCmd.command, process.execPath);
  assert.ok(defaultCmd.args[0]?.endsWith('claude-acp-bridge.ts'));

  // Auth detection
  assert.equal(detectClaudeAuthStatus({ HOME: root, ANTHROPIC_API_KEY: 'sk-ant-test' }), 'authenticated');
  assert.equal(detectClaudeAuthStatus({ HOME: root, ANTHROPIC_AUTH_TOKEN: 'proxy-token' }), 'authenticated');
  const configDir = join(root, '.claude');
  await mkdir(configDir, { recursive: true });
  await writeFile(join(configDir, '.credentials.json'), '{"claudeAiOauth":{}}');
  assert.equal(detectClaudeAuthStatus({ HOME: root, CLAUDE_CONFIG_DIR: configDir }), 'authenticated');

  // Binary override
  assert.equal(resolveClaudeBinary({ CLAUDE_BIN: '/opt/bin/claude' }), '/opt/bin/claude');

  // Local .claude/commands & .claude/skills scanning merged with ACP commands
  const ws = join(root, 'workspace');
  await mkdir(join(configDir, 'commands'), { recursive: true });
  await mkdir(join(ws, '.claude', 'commands'), { recursive: true });
  await mkdir(join(ws, '.claude', 'skills', 'code-review'), { recursive: true });
  await writeFile(join(configDir, 'commands', 'global-lint.md'), '---\ndescription: Global lint check\n---\nLint.\n');
  await writeFile(join(ws, '.claude', 'commands', 'deploy.md'), '---\ndescription: Deploy staging build\n---\nRun deploy.\n');
  await writeFile(join(ws, '.claude', 'skills', 'code-review', 'SKILL.md'), '---\ndescription: Review PR diff\n---\nInstructions.\n');

  const skills = claudeAdapter.extractSkills(
    [{ name: 'compact', description: 'Compact context' }],
    ws,
    { HOME: root, CLAUDE_CONFIG_DIR: configDir },
  );
  assert.ok(skills.some((s) => s.name === 'global-lint' && s.invocation === '/global-lint' && s.description === 'Global lint check'));
  assert.ok(skills.some((s) => s.name === 'deploy' && s.invocation === '/deploy' && s.description === 'Deploy staging build'));
  assert.ok(skills.some((s) => s.name === 'code-review' && s.invocation === '/code-review' && s.description === 'Review PR diff'));
  assert.ok(skills.some((s) => s.name === 'compact' && s.invocation === '/compact'));
});

test('claude built-in ACP bridge streams turns, switches config, and imports native JSONL sessions', { skip: process.platform === 'win32' }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'tokenfly-claude-bridge-'));
  const workspace = join(root, 'project');
  const configDir = join(root, '.claude');
  const projectHistoryDir = join(configDir, 'projects', '-tmp-project');
  await mkdir(workspace, { recursive: true });
  await mkdir(join(workspace, '.claude', 'commands'), { recursive: true });
  await mkdir(projectHistoryDir, { recursive: true });
  await writeFile(join(workspace, '.claude', 'commands', 'ship.md'), '---\ndescription: Ship release\n---\nShip it.\n');

  // Fake `claude` CLI implemented in pure POSIX sh so it runs identically under Node or Electron.
  const fakeClaude = join(root, 'claude');
  await writeFile(fakeClaude, [
    '#!/bin/sh',
    'if [ "$1" = "--version" ]; then echo "2.1.0 (Claude Code)"; exit 0; fi',
    'PROMPT=$(cat)',
    'ARGS="$*"',
    'if echo "$PROMPT" | grep -q "trigger-auth-error"; then',
    '  echo "Not logged in · Please run /login" >&2',
    '  exit 1',
    'fi',
    'if echo "$PROMPT" | grep -q "trigger-result-fallback"; then',
    '  echo \'{"type":"system","subtype":"init","session_id":"bridge-sess"}\'',
    '  echo \'{"type":"result","subtype":"success","is_error":false,"result":"Fallback answer"}\'',
    '  exit 0',
    'fi',
    'if echo "$PROMPT" | grep -q "trigger-cancel"; then',
    '  echo \'{"type":"system","subtype":"init","session_id":"bridge-sess"}\'',
    '  sleep 30',
    '  exit 0',
    'fi',
    'echo \'{"type":"system","subtype":"init","session_id":"bridge-sess"}\'',
    'echo \'{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"Checking args"}}}\'',
    'echo \'{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t1","name":"Read"}]}}\'',
    'printf \'{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"OK:%s"}}}\\n\' "$ARGS"',
    'echo \'{"type":"result","subtype":"success","is_error":false,"result":"done"}\'',
  ].join('\n'), { mode: 0o755 });

  // Seed a native Claude JSONL history file for session/list & session/load.
  const nativeId = '11111111-2222-3333-4444-555555555555';
  await writeFile(join(projectHistoryDir, `${nativeId}.jsonl`), [
    JSON.stringify({ type: 'user', sessionId: nativeId, cwd: workspace, message: { role: 'user', content: 'Fix login bug' } }),
    JSON.stringify({ type: 'assistant', sessionId: nativeId, cwd: workspace, message: { role: 'assistant', content: [{ type: 'text', text: 'Login bug fixed.' }] } }),
  ].join('\n') + '\n');

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: root,
    PATH: '/usr/bin:/bin',
    CLAUDE_BIN: fakeClaude,
    CLAUDE_CONFIG_DIR: configDir,
    ANTHROPIC_API_KEY: 'sk-ant-fixture',
  };

  // Diagnose check
  const diag = await getAgentAdapter('claude').diagnose(env);
  assert.equal(diag.installed, true);
  assert.equal(diag.status, 'ok');
  assert.equal(diag.authStatus, 'authenticated');
  assert.match(diag.version ?? '', /2\.1\.0/);

  const manager = new SessionManager({ workspace, env });
  t.after(() => closeAndRemove(manager, root));

  // Create session & verify config options + skills
  const session = await manager.create('claude');
  assert.equal(session.status, 'idle');
  assert.ok(session.configOptions?.some((o) => o.id === 'model'));
  assert.ok(session.configOptions?.some((o) => o.id === 'mode'));

  const updated = await manager.setConfigOption(session.id, 'model', 'opus');
  assert.equal(updated.configOptions?.find((o) => o.id === 'model')?.currentValue, 'opus');
  await manager.setConfigOption(session.id, 'mode', 'acceptEdits');

  const skills = await manager.listAgentSkills('claude', workspace, session.id);
  assert.ok(skills.some((s) => s.name === 'ship' && s.invocation === '/ship'));

  // Turn 1: should use --session-id, --model opus, --permission-mode acceptEdits
  manager.prompt(session.id, 'claude_turn_001', 'hello claude');
  await until(() => manager.get(session.id).status === 'idle');
  const afterTurn1 = manager.get(session.id);
  assert.ok(afterTurn1.timeline.some((item) => item.kind === 'thought' && item.text.includes('Checking args')));
  assert.ok(afterTurn1.timeline.some((item) => item.kind === 'tool' && item.text.includes('Read')));
  const firstReply = afterTurn1.timeline.find((item) => item.kind === 'assistant')?.text ?? '';
  assert.match(firstReply, /--session-id/);
  assert.match(firstReply, /--model opus/);
  assert.match(firstReply, /--permission-mode acceptEdits/);

  // Turn 2: should switch to --resume
  manager.prompt(session.id, 'claude_turn_002', 'follow up');
  await until(() => manager.get(session.id).status === 'idle');
  const replies = manager.get(session.id).timeline.filter((item) => item.kind === 'assistant');
  assert.match(replies.at(-1)?.text ?? '', /--resume/);

  // Auth error maps cleanly to login rejection while keeping session usable
  manager.prompt(session.id, 'claude_turn_003', 'trigger-auth-error');
  await until(() => manager.get(session.id).status === 'idle');
  assert.match(manager.get(session.id).error ?? '', /登录状态/);

  // Result-only fallback emits assistant text when no assistant/delta blocks arrived
  manager.prompt(session.id, 'claude_turn_004', 'trigger-result-fallback');
  await until(() => manager.get(session.id).status === 'idle');
  assert.ok(manager.get(session.id).timeline.some((item) => item.kind === 'assistant' && item.text.includes('Fallback answer')));

  // Cancellation interrupts running claude subprocess and returns to idle
  manager.prompt(session.id, 'claude_turn_005', 'trigger-cancel');
  await until(() => manager.get(session.id).status === 'dispatching' || manager.get(session.id).status === 'running');
  manager.cancel(session.id);
  await until(() => manager.get(session.id).status === 'idle');
  assert.ok(manager.get(session.id).timeline.some((item) => item.code === 'turn.cancelled'));

  // Native session discovery & import
  const discovered = await manager.discoverNativeSessions({ agent: 'claude', workspace, refresh: true });
  const candidate = discovered.nativeSessions.find((item) => item.agentSessionId === nativeId);
  assert.ok(candidate);
  assert.equal(candidate.title, 'Fix login bug');

  const imported = await manager.importNativeSession({
    agent: 'claude',
    agentSessionId: candidate.agentSessionId,
    workspace: candidate.workspace,
    title: candidate.title,
    updatedAt: candidate.updatedAt,
    keepAlive: false,
  });
  assert.ok(imported.timeline.some((item) => item.kind === 'user' && item.text.includes('Fix login bug')));
  assert.ok(imported.timeline.some((item) => item.kind === 'assistant' && item.text.includes('Login bug fixed.')));

  // Path traversal / invalid sessionId in session/load must be rejected
  await assert.rejects(
    () => manager.importNativeSession({
      agent: 'claude',
      agentSessionId: '../secret',
      workspace,
      keepAlive: false,
    }),
    /Invalid sessionId/,
  );
  await assert.rejects(
    () => manager.importNativeSession({
      agent: 'claude',
      agentSessionId: 'dir/nested',
      workspace,
      keepAlive: false,
    }),
    /Invalid sessionId/,
  );
});
