import { enrichAgentPath } from '../agent-cli.ts';
import { getAgentAdapter } from '../adapters/index.ts';
import { currentPlatform, type PlatformAdapter } from '../../../platform/src/index.ts';
import { AGENT_IDS, type AgentKind } from '../../../protocol/src/agents.ts';

const ALLOWED_ENV_RE = /^(PATH|HOME|USER|LOGNAME|SHELL|LANG|LC_.+|TMPDIR|TEMP|TMP|TERM|SYSTEMROOT|USERPROFILE|XDG_.+|CODEX_.+|CLAUDE_.+|OPENAI_API_KEY|OPENAI_BASE_URL|OPENAI_ORG_ID|OPENAI_PROJECT|ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|ANTHROPIC_BASE_URL|GEMINI_API_KEY|GOOGLE_GENERATIVE_AI_API_KEY|OPENROUTER_API_KEY|DEEPSEEK_API_KEY|GROQ_API_KEY|XAI_API_KEY|MISTRAL_API_KEY|COHERE_API_KEY|OLLAMA_.+|AZURE_.+|AWS_.+|VERTEX_.+|OPENCODE_.+|PI_.+|OMP_.+|HTTP_PROXY|HTTPS_PROXY|ALL_PROXY|NO_PROXY|NODE_EXTRA_CA_CERTS|SSL_CERT_FILE|SSL_CERT_DIR|ELECTRON_RUN_AS_NODE)$/i;

export function agentEnvironment(
  source: NodeJS.ProcessEnv,
  agent?: AgentKind,
  platform: PlatformAdapter = currentPlatform,
): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = {};
  const platformKeys = new Set(platform.getExtraAgentEnvKeys().map((key) => key.toUpperCase()));
  for (const [key, value] of Object.entries(source)) {
    if (value !== undefined && !key.startsWith('TOKENFLY_') && (ALLOWED_ENV_RE.test(key) || platformKeys.has(key.toUpperCase()))) {
      result[key] = value;
    }
  }
  const enrichedPath = enrichAgentPath(source);
  if (enrichedPath !== undefined) result.PATH = enrichedPath;
  if (agent) {
    getAgentAdapter(agent).prepareEnvironment?.(result, source);
  } else {
    for (const id of AGENT_IDS) {
      getAgentAdapter(id).prepareEnvironment?.(result, source);
    }
  }
  // Additional provider variables are opt-in and are never sent to the Android client.
  for (const key of (source.TOKENFLY_FORWARD_ENV ?? '').split(',').map((value) => value.trim())) {
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) && !key.startsWith('TOKENFLY_') && source[key] !== undefined) {
      result[key] = source[key];
    }
  }
  return result;
}
