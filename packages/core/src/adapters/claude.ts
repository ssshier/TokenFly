import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveClaudeBinary } from '../agent-cli.ts';
import type { AgentSkill } from '../agent-skills.ts';
import { checkBinaryVersion, checkPackageResolvable, extractPrefixedAcpSkills, scanClaudeSkillDirs } from './shared.ts';
import type { AgentAdapter, AgentAuthStatus, AgentCommand, AgentDoctorItem } from './types.ts';

const CLAUDE_ACP_PACKAGE = '@agentclientprotocol/claude-agent-acp';
const CLAUDE_SDK_PACKAGE = '@anthropic-ai/claude-agent-sdk';
const FORWARDED_ENV_KEYS = ['ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CONFIG_DIR', 'CLAUDE_AGENT_ACP_PROTOCOL'] as const;

function resolveHomeDir(env: NodeJS.ProcessEnv): string {
  if (process.platform === 'win32') return env.USERPROFILE || env.HOME || homedir();
  return env.HOME || homedir();
}

function isMuslLibc(): boolean {
  const report = process.report?.getReport?.() as { header?: { glibcVersionRuntime?: string } } | undefined;
  return !report?.header?.glibcVersionRuntime;
}

export function resolveBundledClaudeCli(): string | undefined {
  try {
    const req = createRequire(import.meta.resolve(CLAUDE_SDK_PACKAGE));
    const ext = process.platform === 'win32' ? '.exe' : '';
    const candidates = process.platform === 'linux'
      ? isMuslLibc()
        ? [
            `${CLAUDE_SDK_PACKAGE}-linux-${process.arch}-musl/claude${ext}`,
            `${CLAUDE_SDK_PACKAGE}-linux-${process.arch}/claude${ext}`,
          ]
        : [
            `${CLAUDE_SDK_PACKAGE}-linux-${process.arch}/claude${ext}`,
            `${CLAUDE_SDK_PACKAGE}-linux-${process.arch}-musl/claude${ext}`,
          ]
      : [`${CLAUDE_SDK_PACKAGE}-${process.platform}-${process.arch}/claude${ext}`];
    for (const candidate of candidates) {
      try {
        return req.resolve(candidate);
      } catch {
        // Try next platform-specific optional dependency.
      }
    }
    return undefined;
  } catch {
    return undefined;
  }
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
    imageAttachments: true,
    skills: true,
  },

  resolveCommand(env: NodeJS.ProcessEnv): AgentCommand {
    const override = env.CLAUDE_ACP_BIN?.trim();
    if (override) return { command: override, args: [] };
    try {
      const binPath = fileURLToPath(new URL('./index.js', import.meta.resolve(CLAUDE_ACP_PACKAGE)));
      return { command: process.execPath, args: [binPath] };
    } catch {
      return { command: 'claude-agent-acp', args: [] };
    }
  },

  prepareEnvironment(targetEnv: NodeJS.ProcessEnv, sourceEnv: NodeJS.ProcessEnv): void {
    const mergedEnv = { ...sourceEnv, ...targetEnv };
    const explicit = targetEnv.CLAUDE_CODE_EXECUTABLE?.trim()
      || sourceEnv.CLAUDE_CODE_EXECUTABLE?.trim()
      || mergedEnv.CLAUDE_BIN?.trim()
      || mergedEnv.CLAUDE_PATH?.trim();
    if (explicit) {
      targetEnv.CLAUDE_CODE_EXECUTABLE = explicit;
    } else {
      delete targetEnv.CLAUDE_CODE_EXECUTABLE;
      // Packaged desktop builds exclude the platform native CLI package; fall back to system `claude` there,
      // while source/dev installs let claude-agent-acp pick its bundled SDK binary (guaranteed >= 2.1.327).
      if (!resolveBundledClaudeCli()) {
        const systemClaude = resolveClaudeBinary(mergedEnv);
        if (systemClaude) {
          targetEnv.CLAUDE_CODE_EXECUTABLE = systemClaude;
        }
      }
    }
    for (const key of FORWARDED_ENV_KEYS) {
      if (sourceEnv[key] !== undefined && targetEnv[key] === undefined) {
        targetEnv[key] = sourceEnv[key];
      }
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
    const authStatus = detectClaudeAuthStatus(env);
    const overrideAcp = env.CLAUDE_ACP_BIN?.trim();
    if (overrideAcp) {
      return {
        id: 'claude',
        displayName: 'Claude Code',
        status: 'ok',
        installed: true,
        binaryPath: overrideAcp,
        authStatus,
        detail: `using CLAUDE_ACP_BIN (${overrideAcp})`,
      };
    }

    const adapterPkg = checkPackageResolvable(CLAUDE_ACP_PACKAGE);
    if (!adapterPkg) {
      return {
        id: 'claude',
        displayName: 'Claude Code',
        status: 'warn',
        installed: false,
        authStatus,
        detail: `package ${CLAUDE_ACP_PACKAGE} not found`,
      };
    }

    const explicitCli = env.CLAUDE_CODE_EXECUTABLE?.trim() || env.CLAUDE_BIN?.trim() || env.CLAUDE_PATH?.trim();
    const bundledCli = resolveBundledClaudeCli();
    const cliCommand = explicitCli || bundledCli || resolveClaudeBinary(env);
    const version = cliCommand ? await checkBinaryVersion(cliCommand, ['--version'], env) : null;
    const cliReady = Boolean(cliCommand && version);
    const cliSource = bundledCli && !explicitCli ? 'bundled CLI' : 'claude CLI';

    return {
      id: 'claude',
      displayName: 'Claude Code',
      status: cliReady ? 'ok' : 'warn',
      installed: cliReady,
      binaryPath: cliReady ? cliCommand : adapterPkg,
      version: version ?? undefined,
      authStatus,
      detail: cliReady
        ? `bundled ${CLAUDE_ACP_PACKAGE} ready (${cliSource} ${version}: ${cliCommand})`
        : cliCommand
          ? `bundled ${CLAUDE_ACP_PACKAGE} ready, but ${cliSource} failed to start (${cliCommand})`
          : `bundled ${CLAUDE_ACP_PACKAGE} ready, but claude CLI not found (install Claude Code >= 2.1.327 or set CLAUDE_CODE_EXECUTABLE)`,
    };
  },
};
