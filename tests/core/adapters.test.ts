import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AcpClient } from '../../packages/acp-client/src/client.ts';
import { AGENT_IDS } from '../../packages/protocol/src/agents.ts';
import { AGENT_ADAPTERS, getAgentAdapter, listAgentAdapters } from '../../packages/core/src/adapters/index.ts';
import { detectClaudeAuthStatus, resolveBundledClaudeCli } from '../../packages/core/src/adapters/claude.ts';
import { resolveClaudeBinary } from '../../packages/core/src/agent-cli.ts';

test('AGENT_ADAPTERS registry covers every protocol AGENT_ID', () => {
  const adapters = listAgentAdapters();
  assert.deepEqual(adapters.map((a) => a.id), [...AGENT_IDS]);
  for (const id of AGENT_IDS) {
    const adapter = getAgentAdapter(id);
    assert.equal(adapter, AGENT_ADAPTERS[id]);
    assert.ok(adapter.displayName.length > 0);
  }
});

test('claudeAdapter resolves override, official adapter bin, env, binary, auth status, and local skills', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'tokenfly-claude-adapter-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const claudeAdapter = getAgentAdapter('claude');
  assert.deepEqual(claudeAdapter.capabilities, {
    resume: true,
    nativeHistoryImport: true,
    imageAttachments: true,
    skills: true,
  });

  assert.deepEqual(claudeAdapter.resolveCommand({ CLAUDE_ACP_BIN: '/custom/claude-acp' }), {
    command: '/custom/claude-acp',
    args: [],
  });
  const defaultCmd = claudeAdapter.resolveCommand({});
  assert.equal(defaultCmd.command, process.execPath);
  assert.ok(defaultCmd.args[0]?.endsWith(join('claude-agent-acp', 'dist', 'index.js')));
  assert.ok(existsSync(defaultCmd.args[0]!));

  // Environment preparation
  const fromExplicit: NodeJS.ProcessEnv = {};
  claudeAdapter.prepareEnvironment?.(fromExplicit, {
    CLAUDE_CODE_EXECUTABLE: '/opt/claude/latest',
    CLAUDE_BIN: '/opt/claude/ignored',
    ANTHROPIC_AUTH_TOKEN: 'proxy-token',
    CLAUDE_CONFIG_DIR: join(root, '.claude'),
    CLAUDE_AGENT_ACP_PROTOCOL: 'v1',
  });
  assert.equal(fromExplicit.CLAUDE_CODE_EXECUTABLE, '/opt/claude/latest');
  assert.equal(fromExplicit.ANTHROPIC_AUTH_TOKEN, 'proxy-token');
  assert.equal(fromExplicit.CLAUDE_CONFIG_DIR, join(root, '.claude'));
  assert.equal(fromExplicit.CLAUDE_AGENT_ACP_PROTOCOL, 'v1');

  const fromLegacyBin: NodeJS.ProcessEnv = {};
  claudeAdapter.prepareEnvironment?.(fromLegacyBin, { CLAUDE_BIN: '/opt/bin/claude' });
  assert.equal(fromLegacyBin.CLAUDE_CODE_EXECUTABLE, '/opt/bin/claude');

  const fromLegacyPath: NodeJS.ProcessEnv = {};
  claudeAdapter.prepareEnvironment?.(fromLegacyPath, { CLAUDE_PATH: '/usr/local/bin/claude' });
  assert.equal(fromLegacyPath.CLAUDE_CODE_EXECUTABLE, '/usr/local/bin/claude');

  if (resolveBundledClaudeCli()) {
    const withBundled: NodeJS.ProcessEnv = { CLAUDE_CODE_EXECUTABLE: '   ' };
    claudeAdapter.prepareEnvironment?.(withBundled, { PATH: root });
    assert.equal(withBundled.CLAUDE_CODE_EXECUTABLE, undefined);
  }

  // Auth detection
  assert.equal(detectClaudeAuthStatus({ HOME: root, ANTHROPIC_API_KEY: 'sk-ant-test' }), 'authenticated');
  assert.equal(detectClaudeAuthStatus({ HOME: root, ANTHROPIC_AUTH_TOKEN: 'proxy-token' }), 'authenticated');
  const configDir = join(root, '.claude');
  await mkdir(configDir, { recursive: true });
  await writeFile(join(configDir, '.credentials.json'), '{"claudeAiOauth":{}}');
  assert.equal(detectClaudeAuthStatus({ HOME: root, CLAUDE_CONFIG_DIR: configDir }), 'authenticated');

  // Binary override precedence
  assert.equal(resolveClaudeBinary({ CLAUDE_CODE_EXECUTABLE: '/opt/exec/claude', CLAUDE_BIN: '/opt/bin/claude' }), '/opt/exec/claude');
  assert.equal(resolveClaudeBinary({ CLAUDE_BIN: '/opt/bin/claude' }), '/opt/bin/claude');
  assert.equal(resolveClaudeBinary({ CLAUDE_PATH: '/opt/path/claude' }), '/opt/path/claude');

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

  // Diagnose override
  const overrideDiag = await claudeAdapter.diagnose({ HOME: root, CLAUDE_ACP_BIN: '/custom/claude-acp' });
  assert.equal(overrideDiag.status, 'ok');
  assert.equal(overrideDiag.installed, true);
  assert.equal(overrideDiag.binaryPath, '/custom/claude-acp');
});

test('claudeAdapter handshakes ACP v1 with official @agentclientprotocol/claude-agent-acp', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'tokenfly-claude-acp-'));
  const workspace = join(root, 'project');
  const configDir = join(root, '.claude');
  await mkdir(workspace, { recursive: true });
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

  const claudeAdapter = getAgentAdapter('claude');
  const cmd = claudeAdapter.resolveCommand({});
  const client = new AcpClient({
    ...cmd,
    cwd: workspace,
    env: {
      PATH: process.env.PATH,
      HOME: root,
      USERPROFILE: root,
      TMPDIR: root,
      TEMP: root,
      CLAUDE_CONFIG_DIR: configDir,
      ELECTRON_RUN_AS_NODE: '1',
    },
  });
  t.after(() => client.close());

  const init = await client.initialize() as {
    protocolVersion?: number;
    agentInfo?: { name?: string };
    agentCapabilities?: {
      loadSession?: boolean;
      promptCapabilities?: { image?: boolean };
      sessionCapabilities?: { list?: unknown };
    };
  };
  assert.equal(init.protocolVersion, 1);
  assert.equal(init.agentInfo?.name, '@agentclientprotocol/claude-agent-acp');
  assert.equal(init.agentCapabilities?.promptCapabilities?.image, true);
  assert.equal(init.agentCapabilities?.loadSession, true);
  assert.equal(typeof init.agentCapabilities?.sessionCapabilities?.list, 'object');

  const listed = await client.request('session/list', { cwd: workspace }, 10_000) as { sessions?: unknown[] };
  assert.ok(Array.isArray(listed.sessions));
  assert.equal(listed.sessions.length, 0);

  if (resolveBundledClaudeCli()) {
    const diag = await claudeAdapter.diagnose({
      PATH: process.env.PATH,
      HOME: root,
      USERPROFILE: root,
      CLAUDE_CONFIG_DIR: configDir,
    });
    assert.equal(diag.status, 'ok');
    assert.equal(diag.installed, true);
    assert.ok(diag.version && diag.version.length > 0);
  }
});
