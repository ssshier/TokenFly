import { fileURLToPath } from 'node:url';
import type { AgentSkill } from '../agent-skills.ts';
import { checkPackageResolvable, extractPrefixedAcpSkills } from './shared.ts';
import type { AgentAdapter, AgentCommand, AgentDoctorItem } from './types.ts';

export const piAdapter: AgentAdapter = {
  id: 'pi',
  displayName: 'Pi Agent',
  capabilities: {
    resume: true,
    nativeHistoryImport: true,
    imageAttachments: true,
    skills: true,
  },

  resolveCommand(env: NodeJS.ProcessEnv): AgentCommand {
    try {
      const binPath = fileURLToPath(new URL('./bin.js', import.meta.resolve('@openma/pi-acp')));
      const pkgDir = env.PI_ACP_PI_PACKAGE_DIR ?? fileURLToPath(new URL('../', import.meta.resolve('@earendil-works/pi-coding-agent')));
      return { command: process.execPath, args: [binPath, '--pi-package-dir', pkgDir] };
    } catch {
      return { command: 'openma-pi-acp', args: [] };
    }
  },

  extractSkills(commands: unknown): AgentSkill[] {
    return extractPrefixedAcpSkills(commands, { prefix: 'skill:', invocationPrefix: '/' });
  },

  async diagnose(): Promise<AgentDoctorItem> {
    const piBin = checkPackageResolvable('@openma/pi-acp');
    return {
      id: 'pi',
      displayName: 'Pi Agent',
      status: piBin ? 'ok' : 'warn',
      installed: Boolean(piBin),
      binaryPath: piBin ?? undefined,
      authStatus: 'unknown',
      detail: piBin ? 'bundled @openma/pi-acp ready' : 'package not found',
    };
  },
};
