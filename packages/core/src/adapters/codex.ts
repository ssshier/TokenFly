import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveSystemCodexBinary } from '../agent-cli.ts';
import type { AgentSkill } from '../agent-skills.ts';
import { checkPackageResolvable, extractPrefixedAcpSkills } from './shared.ts';
import type { AgentAdapter, AgentAuthStatus, AgentCommand, AgentDoctorItem } from './types.ts';

function hasBundledCodexPackage(): boolean {
  try {
    import.meta.resolve('@openai/codex/bin/codex.js');
    return true;
  } catch {
    return false;
  }
}

function detectCodexAuthStatus(env: NodeJS.ProcessEnv): AgentAuthStatus {
  if (env.OPENAI_API_KEY?.trim() || env.CODEX_API_KEY?.trim()) return 'authenticated';
  const home = env.CODEX_HOME?.trim() || join(env.HOME || env.USERPROFILE || homedir(), '.codex');
  if (existsSync(join(home, 'auth.json'))) return 'authenticated';
  return 'unauthenticated';
}

export const codexAdapter: AgentAdapter = {
  id: 'codex',
  displayName: 'Codex CLI',
  capabilities: {
    resume: true,
    nativeHistoryImport: true,
    imageAttachments: true,
    skills: true,
  },

  resolveCommand(env: NodeJS.ProcessEnv): AgentCommand {
    const override = env.CODEX_ACP_BIN?.trim();
    if (override) return { command: override, args: [] };
    try {
      return {
        command: process.execPath,
        args: [fileURLToPath(import.meta.resolve('@agentclientprotocol/codex-acp'))],
      };
    } catch {
      return { command: 'codex-acp', args: [] };
    }
  },

  prepareEnvironment(targetEnv: NodeJS.ProcessEnv): void {
    if (!targetEnv.CODEX_PATH) {
      const systemCodex = resolveSystemCodexBinary(targetEnv);
      if (systemCodex) {
        targetEnv.CODEX_PATH = systemCodex;
      } else if (!hasBundledCodexPackage()) {
        targetEnv.CODEX_PATH = process.platform === 'win32' ? 'codex.exe' : 'codex';
      }
    }
  },

  extractSkills(commands: unknown): AgentSkill[] {
    return extractPrefixedAcpSkills(commands, { prefix: '$', invocationPrefix: '' });
  },

  async diagnose(env: NodeJS.ProcessEnv): Promise<AgentDoctorItem> {
    const adapterPkg = checkPackageResolvable('@agentclientprotocol/codex-acp');
    const systemCodex = resolveSystemCodexBinary(env);
    const authStatus = detectCodexAuthStatus(env);
    const installed = Boolean(adapterPkg);
    return {
      id: 'codex',
      displayName: 'Codex CLI',
      status: installed ? 'ok' : 'warn',
      installed,
      binaryPath: systemCodex ?? adapterPkg ?? undefined,
      authStatus,
      detail: installed
        ? `bundled @agentclientprotocol/codex-acp ready${systemCodex ? ` (codex CLI: ${systemCodex})` : ''}`
        : 'package not found',
    };
  },
};
