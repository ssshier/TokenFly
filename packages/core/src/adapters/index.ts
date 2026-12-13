import { AGENT_IDS, type AgentKind } from '../../../protocol/src/agents.ts';
import { claudeAdapter } from './claude.ts';
import { codexAdapter } from './codex.ts';
import { ompAdapter } from './omp.ts';
import { opencodeAdapter } from './opencode.ts';
import { piAdapter } from './pi.ts';
import type { AgentAdapter } from './types.ts';

export type {
  AgentAdapter,
  AgentAuthStatus,
  AgentCapabilities,
  AgentCommand,
  AgentDoctorItem,
} from './types.ts';

export const AGENT_ADAPTERS: Readonly<Record<AgentKind, AgentAdapter>> = {
  codex: codexAdapter,
  claude: claudeAdapter,
  opencode: opencodeAdapter,
  pi: piAdapter,
  omp: ompAdapter,
};

export function getAgentAdapter(agent: AgentKind): AgentAdapter {
  return AGENT_ADAPTERS[agent];
}

export function listAgentAdapters(): readonly AgentAdapter[] {
  return AGENT_IDS.map((id) => AGENT_ADAPTERS[id]);
}
