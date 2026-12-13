import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveClaudeBinary } from '../agent-cli.ts';
import type { AgentSkill } from '../agent-skills.ts';
import { checkBinaryVersion, extractPrefixedAcpSkills, scanClaudeSkillDirs } from './shared.ts';
import type { AgentAdapter, AgentAuthStatus, AgentCommand, AgentDoctorItem } from './types.ts';

function resolveHomeDir(env: NodeJS.ProcessEnv): string {
  if (process.platform === 'win32') return env.USERPROFILE || env.HOME || homedir();
  return env.HOME || homedir();
}

export function detectClaudeAuthStatus(env: NodeJS.ProcessEnv): AgentAuthStatus {
  if (env.ANTHROPIC_API_KEY?.trim() || env.ANTHROPIC_AUTH_TOKEN?.trim()) {
    return 'authenticated';
  }
  const home = resolveHomeDir(env);
  const configDir = env.CLAUDE_CONFIG_DIR?.trim() || join(home, '.claude');
  if (existsSync(join(configDir, '.credentials.json'))) {
    return 'authenticated';
  }
  const claudeJsonPath = join(home, '.claude.json');
  if (existsSync(claudeJsonPath)) {
    try {
      const parsed = JSON.parse(readFileSync(claudeJsonPath, 'utf8')) as Record<string, unknown>;
      if (parsed && typeof parsed === 'object' && ('oauthAccount' in parsed || 'primaryApiKey' in parsed)) {
        return 'authenticated';
      }
    } catch {
      // Ignore malformed config file.
    }
  }
  return process.platform === 'darwin' ? 'unknown' : 'unauthenticated';
}

export function listLocalClaudeSkills(workspace?: string, env: NodeJS.ProcessEnv = process.env): AgentSkill[] {
  const home = resolveHomeDir(env);
  const configDir = env.CLAUDE_CONFIG_DIR?.trim() || join(home, '.claude');
  const dirs: string[] = [
    join(configDir, 'commands'),
    join(configDir, 'skills'),
  ];
  if (workspace) {
    dirs.push(
      join(workspace, '.claude', 'commands'),
      join(workspace, '.claude', 'skills'),
    );
  }
  return scanClaudeSkillDirs(dirs);
}

export const claudeAdapter: AgentAdapter = {
  id: 'claude',
  displayName: 'Claude Code',
  capabilities: {
    resume: true,
    nativeHistoryImport: true,
    imageAttachments: false,
    skills: true,
  },

  resolveCommand(env: NodeJS.ProcessEnv): AgentCommand {
    const override = env.CLAUDE_ACP_BIN?.trim();
    if (override) return { command: override, args: [] };
    return {
      command: process.execPath,
      args: [fileURLToPath(new URL('./claude-acp-bridge.ts', import.meta.url))],
    };
  },

  prepareEnvironment(targetEnv: NodeJS.ProcessEnv, sourceEnv: NodeJS.ProcessEnv): void {
    const resolved = resolveClaudeBinary({ ...sourceEnv, ...targetEnv });
    if (resolved && !targetEnv.CLAUDE_BIN) {
      targetEnv.CLAUDE_BIN = resolved;
    }
    if (sourceEnv.ANTHROPIC_AUTH_TOKEN !== undefined && targetEnv.ANTHROPIC_AUTH_TOKEN === undefined) {
      targetEnv.ANTHROPIC_AUTH_TOKEN = sourceEnv.ANTHROPIC_AUTH_TOKEN;
    }
    if (sourceEnv.CLAUDE_CONFIG_DIR !== undefined && targetEnv.CLAUDE_CONFIG_DIR === undefined) {
      targetEnv.CLAUDE_CONFIG_DIR = sourceEnv.CLAUDE_CONFIG_DIR;
    }
  },

  extractSkills(commands: unknown, workspace?: string, env?: NodeJS.ProcessEnv): AgentSkill[] {
    const merged = new Map<string, AgentSkill>();
    for (const skill of listLocalClaudeSkills(workspace, env)) {
      merged.set(skill.name, skill);
    }
    for (const skill of extractPrefixedAcpSkills(commands, { prefix: '', invocationPrefix: '/' })) {
      merged.set(skill.name, skill);
    }
    return [...merged.values()].sort((a, b) => a.name.localeCompare(b.name));
  },

  async diagnose(env: NodeJS.ProcessEnv): Promise<AgentDoctorItem> {
    const binary = resolveClaudeBinary(env);
    const command = binary ?? 'claude';
    const version = await checkBinaryVersion(command, ['--version'], env);
    const authStatus = detectClaudeAuthStatus(env);
    return {
      id: 'claude',
      displayName: 'Claude Code',
      status: version ? 'ok' : 'warn',
      installed: Boolean(version),
      binaryPath: version ? command : undefined,
      version: version ?? undefined,
      authStatus,
      detail: version
        ? `${version} (${command})`
        : 'claude CLI not found or failed to start (optional)',
    };
  },
};
