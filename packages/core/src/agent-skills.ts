import type { AcpClient } from '../../acp-client/src/client.ts';
import type { AgentKind } from '../../protocol/src/agents.ts';

export interface AgentSkill {
  name: string;
  invocation: string;
  description: string;
}

// OpenCode advertises built-ins and skills together, without a type discriminator.
export function agentSkills(agent: AgentKind, commands: unknown): AgentSkill[] {
  const skills = new Map<string, AgentSkill>();
  if (!Array.isArray(commands)) return [];
  const prefix = agent === 'codex' ? '$' : agent === 'opencode' ? '' : 'skill:';
  for (const command of commands) {
    if (typeof command?.name !== 'string') continue;
    const raw = command.name.replace(/^\//, '');
    if (!raw.startsWith(prefix)) continue;
    const name = raw.slice(prefix.length);
    if (!name || name.length > 160 || /[\s\p{C}]/u.test(name) || skills.has(name)) continue;
    const description = typeof command.description === 'string'
      ? command.description.replace(/\s+/g, ' ').trim().slice(0, 500) : '';
    skills.set(name, { name, invocation: agent === 'codex' ? raw : '/' + raw, description });
    if (skills.size >= 512) break;
  }
  return [...skills.values()].sort((a, b) => a.name.localeCompare(b.name));
}

// Each ACP process owns one session. Notifications can arrive before session/new
// resolves, or shortly after it. Never persist command metadata in the timeline.
export class SkillCatalog {
  private notify!: () => void;
  private readonly ready = new Promise<void>((resolve) => { this.notify = resolve; });
  private sessionId?: string;
  private skills: AgentSkill[] = [];

  constructor(client: AcpClient, agent: AgentKind) {
    client.once('closed', this.notify);
    client.on('update', ({ sessionId, update }) => {
      if (update?.sessionUpdate !== 'available_commands_update' || typeof sessionId !== 'string') return;
      this.sessionId = sessionId;
      this.skills = agentSkills(agent, update.availableCommands);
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
