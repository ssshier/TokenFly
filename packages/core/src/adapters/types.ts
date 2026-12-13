import type { AgentKind } from '../../../protocol/src/agents.ts';
import type { AgentSkill } from '../agent-skills.ts';

export interface AgentCommand {
  command: string;
  args: string[];
}

export interface AgentCapabilities {
  resume: boolean;
  nativeHistoryImport: boolean;
  imageAttachments: boolean;
  skills: boolean;
}

export type AgentAuthStatus = 'authenticated' | 'unauthenticated' | 'unknown';

export interface AgentDoctorItem {
  id: AgentKind;
  displayName: string;
  status: 'ok' | 'warn' | 'fail';
  installed: boolean;
  binaryPath?: string;
  version?: string;
  authStatus: AgentAuthStatus;
  detail: string;
}

export interface AgentAdapter {
  readonly id: AgentKind;
  readonly displayName: string;
  readonly capabilities: AgentCapabilities;

  /** Resolves the ACP executable and arguments for this agent. */
  resolveCommand(env: NodeJS.ProcessEnv, workspace?: string): AgentCommand;

  /** Optional hook to inject adapter-specific env vars into the sanitized agent environment. */
  prepareEnvironment?(targetEnv: NodeJS.ProcessEnv, sourceEnv: NodeJS.ProcessEnv): void;

  /** Extracts normalized skills from ACP available_commands_update and optional workspace dirs. */
  extractSkills(commands: unknown, workspace?: string, env?: NodeJS.ProcessEnv): AgentSkill[];

  /** Checks binary/package availability, version, and local auth status. */
  diagnose(env: NodeJS.ProcessEnv): Promise<AgentDoctorItem>;
}
