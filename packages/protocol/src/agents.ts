export const AGENT_IDS = ['codex', 'claude', 'opencode', 'pi', 'omp'] as const;
export type AgentKind = typeof AGENT_IDS[number];

export function isAgentKind(value: unknown): value is AgentKind {
  return typeof value === 'string' && (AGENT_IDS as readonly string[]).includes(value);
}
