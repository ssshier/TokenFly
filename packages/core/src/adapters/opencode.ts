import { resolveExternalAgentCommand } from '../agent-cli.ts';
import type { AgentSkill } from '../agent-skills.ts';
import { checkBinaryVersion, extractPrefixedAcpSkills } from './shared.ts';
import type { AgentAdapter, AgentCommand, AgentDoctorItem } from './types.ts';

export const opencodeAdapter: AgentAdapter = {
  id: 'opencode',
  displayName: 'OpenCode',
  capabilities: {
    resume: true,
    nativeHistoryImport: true,
    imageAttachments: true,
    skills: true,
  },

  resolveCommand(env: NodeJS.ProcessEnv): AgentCommand {
    return resolveExternalAgentCommand('opencode', env);
  },

  // OpenCode advertises built-ins and skills together without a type discriminator.
  extractSkills(commands: unknown): AgentSkill[] {
    return extractPrefixedAcpSkills(commands, { prefix: '', invocationPrefix: '/' });
  },

  async diagnose(env: NodeJS.ProcessEnv): Promise<AgentDoctorItem> {
    const { command } = resolveExternalAgentCommand('opencode', env);
    const version = await checkBinaryVersion(command, ['--version'], env);
    return {
      id: 'opencode',
      displayName: 'OpenCode',
      status: version ? 'ok' : 'warn',
      installed: Boolean(version),
      binaryPath: version ? command : undefined,
      version: version ?? undefined,
      authStatus: 'unknown',
      detail: version
        ? `${version} (${command})`
        : 'opencode CLI not found or failed to start (optional)',
    };
  },
};
