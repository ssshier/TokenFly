import { resolveExternalAgentCommand } from '../agent-cli.ts';
import type { AgentSkill } from '../agent-skills.ts';
import { checkBinaryVersion, extractPrefixedAcpSkills } from './shared.ts';
import type { AgentAdapter, AgentCommand, AgentDoctorItem } from './types.ts';

export const ompAdapter: AgentAdapter = {
  id: 'omp',
  displayName: 'OMP',
  capabilities: {
    resume: true,
    nativeHistoryImport: true,
    imageAttachments: true,
    skills: true,
  },

  resolveCommand(env: NodeJS.ProcessEnv): AgentCommand {
    return resolveExternalAgentCommand('omp', env);
  },

  extractSkills(commands: unknown): AgentSkill[] {
    return extractPrefixedAcpSkills(commands, { prefix: 'skill:', invocationPrefix: '/' });
  },

  async diagnose(env: NodeJS.ProcessEnv): Promise<AgentDoctorItem> {
    const { command } = resolveExternalAgentCommand('omp', env);
    const version = await checkBinaryVersion(command, ['--version'], env);
    return {
      id: 'omp',
      displayName: 'OMP',
      status: version ? 'ok' : 'warn',
      installed: Boolean(version),
      binaryPath: version ? command : undefined,
      version: version ?? undefined,
      authStatus: 'unknown',
      detail: version
        ? `${version} (${command})`
        : 'omp CLI not found or failed to start (optional)',
    };
  },
};
