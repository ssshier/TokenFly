import type { AcpClient } from '../../acp-client/src/client.ts';
import type { AgentKind } from '../../protocol/src/agents.ts';
import { getAgentAdapter } from './adapters/index.ts';

export interface AgentSkill {
  name: string;
  invocation: string;
  description: string;
}

export function agentSkills(
  agent: AgentKind,
  commands: unknown,
  workspace?: string,
  env?: NodeJS.ProcessEnv,
): AgentSkill[] {
  return getAgentAdapter(agent).extractSkills(commands, workspace, env);
}

// Each ACP process owns one session. Notifications can arrive before session/new
// resolves, or shortly after it. Never persist command metadata in the timeline.
export class SkillCatalog {
  private notify!: () => void;
  private readonly ready = new Promise<void>((resolve) => { this.notify = resolve; });
  private sessionId?: string;
  private skills: AgentSkill[] = [];

  constructor(client: AcpClient, agent: AgentKind, workspace?: string, env?: NodeJS.ProcessEnv) {
    client.once('closed', this.notify);
    client.on('update', ({ sessionId, update }) => {
      if (update?.sessionUpdate !== 'available_commands_update' || typeof sessionId !== 'string') return;
      this.sessionId = sessionId;
      this.skills = agentSkills(agent, update.availableCommands, workspace, env);
      this.notify();
    });
  }

  async list(sessionId: string): Promise<AgentSkill[]> {
    if (this.sessionId === undefined) {
      let timeout: NodeJS.Timeout | undefined;
      try {
        await Promise.race([this.ready, new Promise<void>((resolve) => { timeout = setTimeout(resolve, 1200); })]);
      } finally {
        clearTimeout(timeout);
      }
    }
    return this.sessionId === sessionId ? structuredClone(this.skills) : [];
  }
}
