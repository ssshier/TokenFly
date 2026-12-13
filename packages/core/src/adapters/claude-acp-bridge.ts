import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import readline from 'node:readline';
import { resolveClaudeBinary } from '../agent-cli.ts';
import { scanClaudeSkillDirs } from './shared.ts';

interface JsonRpcMessage {
  jsonrpc?: string;
  id?: string | number;
  method?: string;
  params?: Record<string, unknown>;
}

interface SessionState {
  sessionId: string;
  cwd: string;
  model: string;
  mode: string;
  hasPriorTurn: boolean;
}

interface ActiveTurn {
  requestId: string | number;
  sessionId: string;
  child: ChildProcessWithoutNullStreams;
  cancelled: boolean;
}

const MODEL_CHOICES = [
  { value: 'default', name: 'Default (Claude Code)' },
  { value: 'sonnet', name: 'Claude Sonnet' },
  { value: 'opus', name: 'Claude Opus' },
  { value: 'haiku', name: 'Claude Haiku' },
];

const MODE_CHOICES = [
  { value: 'default', name: 'Default', description: 'Prompt for permissions as configured' },
  { value: 'acceptEdits', name: 'Accept Edits', description: 'Auto-accept file edits' },
  { value: 'plan', name: 'Plan (Read-only)', description: 'Plan without modifying files' },
  { value: 'bypassPermissions', name: 'Bypass Permissions', description: 'Skip all permission prompts' },
];

const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const sessions = new Map<string, SessionState>();
let activeTurn: ActiveTurn | null = null;

function send(payload: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...payload })}\n`);
}

function sendUpdate(sessionId: string, update: Record<string, unknown>): void {
  send({
    method: 'session/update',
    params: { sessionId, update },
  });
}

function buildConfigOptions(session: SessionState) {
  return [
    {
      id: 'model',
      name: 'Model',
      category: 'model',
      type: 'select',
      currentValue: session.model,
      options: MODEL_CHOICES,
    },
    {
      id: 'mode',
      name: 'Mode',
      category: 'mode',
      type: 'select',
      currentValue: session.mode,
      options: MODE_CHOICES,
    },
  ];
}

function resolveClaudeConfigDir(): string {
  if (process.env.CLAUDE_CONFIG_DIR?.trim()) return process.env.CLAUDE_CONFIG_DIR.trim();
  const home = process.platform === 'win32'
    ? (process.env.USERPROFILE || process.env.HOME || homedir())
    : (process.env.HOME || homedir());
  return join(home, '.claude');
}

function emitAvailableCommands(sessionId: string, cwd: string): void {
  const configDir = resolveClaudeConfigDir();
  const skills = scanClaudeSkillDirs([
    join(configDir, 'commands'),
    join(configDir, 'skills'),
    join(cwd, '.claude', 'commands'),
    join(cwd, '.claude', 'skills'),
  ]);
  sendUpdate(sessionId, {
    sessionUpdate: 'available_commands_update',
    availableCommands: skills.map((skill) => ({
      name: skill.name,
      description: skill.description,
    })),
  });
}

function asObj(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function extractTextFromMessageContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const item of content) {
    const obj = asObj(item);
    if (obj?.type === 'text' && typeof obj.text === 'string') {
      parts.push(obj.text);
    }
  }
  return parts.join('\n').trim();
}

function normalizeDirPath(dir: string): string {
  try {
    return realpathSync(dir);
  } catch {
    return resolve(dir);
  }
}

function listNativeClaudeSessions(filterCwd?: string): Array<{
  sessionId: string;
  cwd: string;
  title: string;
  updatedAt: string;
}> {
  const projectsDir = join(resolveClaudeConfigDir(), 'projects');
  if (!existsSync(projectsDir)) return [];
  const normalizedFilter = filterCwd ? normalizeDirPath(filterCwd) : undefined;
  const results: Array<{ sessionId: string; cwd: string; title: string; updatedAt: string; mtimeMs: number }> = [];

  let projectDirs;
  try {
    projectDirs = readdirSync(projectsDir, { withFileTypes: true });
  } catch {
    return [];
  }

  for (const dirEntry of projectDirs) {
    if (!dirEntry.isDirectory()) continue;
    const projectPath = join(projectsDir, dirEntry.name);
    let files;
    try {
      files = readdirSync(projectPath, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const fileEntry of files) {
      if (!fileEntry.isFile() || !fileEntry.name.endsWith('.jsonl')) continue;
      const filePath = join(projectPath, fileEntry.name);
      let st;
      try {
        st = statSync(filePath);
        if (st.size === 0 || st.size > 32 * 1024 * 1024) continue;
      } catch {
        continue;
      }
      const fallbackId = fileEntry.name.slice(0, -6);
      let sessionId = fallbackId;
      let cwd = '';
      let title = '';
      try {
        const raw = readFileSync(filePath, 'utf8');
        const lines = raw.split(/\r?\n/);
        for (let i = 0; i < Math.min(lines.length, 80); i += 1) {
          const line = lines[i].trim();
          if (!line) continue;
          let entry: Record<string, unknown> | undefined;
          try { entry = asObj(JSON.parse(line)); } catch { continue; }
          if (!entry) continue;
          if (typeof entry.sessionId === 'string' && entry.sessionId) sessionId = entry.sessionId;
          if (!cwd && typeof entry.cwd === 'string' && entry.cwd.trim()) cwd = entry.cwd.trim();
          if (!title && entry.type === 'user') {
            const msg = asObj(entry.message);
            const text = extractTextFromMessageContent(msg?.content ?? entry.content);
            if (text) title = text.replace(/\s+/g, ' ').slice(0, 80);
          }
          if (cwd && title) break;
        }
      } catch {
        continue;
      }
      if (!cwd) continue;
      if (normalizedFilter && normalizeDirPath(cwd) !== normalizedFilter) continue;
      results.push({
        sessionId,
        cwd,
        title: title || 'Claude Code Session',
        updatedAt: new Date(st.mtimeMs).toISOString(),
        mtimeMs: st.mtimeMs,
      });
    }
  }

  results.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return results.slice(0, 100).map(({ mtimeMs: _mtime, ...rest }) => rest);
}

function findClaudeSessionFile(sessionId: string): string | undefined {
  if (!SESSION_ID_RE.test(sessionId)) return undefined;
  const projectsDir = join(resolveClaudeConfigDir(), 'projects');
  if (!existsSync(projectsDir)) return undefined;
  let projectDirs;
  try {
    projectDirs = readdirSync(projectsDir, { withFileTypes: true });
  } catch {
    return undefined;
  }
  const targetFile = `${sessionId}.jsonl`;
  for (const dirEntry of projectDirs) {
    if (!dirEntry.isDirectory()) continue;
    const candidate = join(projectsDir, dirEntry.name, targetFile);
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

function replayClaudeSessionFile(sessionId: string, filePath: string): void {
  let raw: string;
  try {
    raw = readFileSync(filePath, 'utf8');
  } catch {
    return;
  }
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let entry: Record<string, unknown> | undefined;
    try { entry = asObj(JSON.parse(trimmed)); } catch { continue; }
    if (!entry) continue;
    const msg = asObj(entry.message);
    if (entry.type === 'user') {
      const text = extractTextFromMessageContent(msg?.content ?? entry.content);
      if (text) {
        sendUpdate(sessionId, {
          sessionUpdate: 'user_message_chunk',
          content: { type: 'text', text },
        });
      }
    } else if (entry.type === 'assistant') {
      const content = msg?.content ?? entry.content;
      if (typeof content === 'string' && content) {
        sendUpdate(sessionId, {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: content },
        });
      } else if (Array.isArray(content)) {
        for (const item of content) {
          const block = asObj(item);
          if (!block) continue;
          if (block.type === 'text' && typeof block.text === 'string' && block.text) {
            sendUpdate(sessionId, {
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text: block.text },
            });
          } else if (block.type === 'thinking' && typeof block.thinking === 'string' && block.thinking) {
            sendUpdate(sessionId, {
              sessionUpdate: 'agent_thought_chunk',
              content: { type: 'text', text: block.thinking },
            });
          } else if (block.type === 'tool_use' && typeof block.name === 'string') {
            sendUpdate(sessionId, {
              sessionUpdate: 'tool_call',
              toolCallId: typeof block.id === 'string' ? block.id : randomUUID(),
              title: block.name,
              status: 'completed',
            });
          }
        }
      }
    }
  }
}

function formatPromptInput(promptBlocks: unknown): string {
  if (!Array.isArray(promptBlocks)) return '';
  const parts: string[] = [];
  for (const block of promptBlocks) {
    const obj = asObj(block);
    if (obj?.type === 'text' && typeof obj.text === 'string' && obj.text.trim()) {
      parts.push(obj.text);
    }
  }
  return parts.join('\n\n');
}

function isAuthErrorMessage(text: string): boolean {
  return /not logged in|please run.*login|authentication required|invalid api key|unauthorized|anthropic_api_key/i.test(text);
}

function handlePrompt(requestId: string | number, params: Record<string, unknown>): void {
  const sessionId = typeof params.sessionId === 'string' ? params.sessionId : '';
  const session = sessions.get(sessionId);
  if (!session) {
    send({ id: requestId, error: { code: -32602, message: 'Unknown sessionId' } });
    return;
  }
  if (activeTurn) {
    send({ id: requestId, error: { code: -32000, message: 'Another turn is already running' } });
    return;
  }

  const promptText = formatPromptInput(params.prompt);
  const claudeBin = resolveClaudeBinary(process.env) ?? 'claude';
  const args = [
    '-p',
    '--output-format', 'stream-json',
    '--verbose',
    '--include-partial-messages',
  ];
  if (session.hasPriorTurn) {
    args.push('--resume', session.sessionId);
  } else {
    args.push('--session-id', session.sessionId);
  }
  if (session.model && session.model !== 'default') {
    args.push('--model', session.model);
  }
  if (session.mode && session.mode !== 'default') {
    args.push('--permission-mode', session.mode);
  }

  let child: ChildProcessWithoutNullStreams;
  try {
    child = spawn(claudeBin, args, {
      cwd: session.cwd,
      env: process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: process.platform === 'win32' && !claudeBin.toLowerCase().endsWith('.exe'),
      windowsHide: process.platform === 'win32',
    });
  } catch (error) {
    send({
      id: requestId,
      error: {
        code: -32000,
        message: error instanceof Error ? error.message : 'Failed to spawn claude CLI',
      },
    });
    return;
  }

  const turn: ActiveTurn = { requestId, sessionId, child, cancelled: false };
  activeTurn = turn;

  let settled = false;
  let streamedDeltaText = false;
  let streamedDeltaThinking = false;
  let emittedAnyAssistantText = false;
  let sawResultEvent = false;
  let resultIsError = false;
  let resultErrorText = '';
  const stderrChunks: string[] = [];

  const finishSuccess = (stopReason: string) => {
    if (settled) return;
    settled = true;
    if (activeTurn === turn) activeTurn = null;
    send({ id: requestId, result: { stopReason } });
  };

  const finishError = (code: number, message: string) => {
    if (settled) return;
    settled = true;
    if (activeTurn === turn) activeTurn = null;
    send({ id: requestId, error: { code, message } });
  };

  const outRl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  outRl.on('line', (rawLine) => {
    const line = rawLine.trim();
    if (!line || !line.startsWith('{')) return;
    let event: Record<string, unknown> | undefined;
    try { event = asObj(JSON.parse(line)); } catch { return; }
    if (!event) return;

    if (event.type === 'system' && event.subtype === 'init') {
      if (typeof event.session_id === 'string' && event.session_id) {
        session.hasPriorTurn = true;
      }
      return;
    }

    if (event.type === 'stream_event') {
      const inner = asObj(event.event);
      if (inner?.type === 'content_block_delta') {
        const delta = asObj(inner.delta);
        if (delta?.type === 'text_delta' && typeof delta.text === 'string' && delta.text) {
          streamedDeltaText = true;
          emittedAnyAssistantText = true;
          sendUpdate(sessionId, {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: delta.text },
          });
        } else if (delta?.type === 'thinking_delta' && typeof delta.thinking === 'string' && delta.thinking) {
          streamedDeltaThinking = true;
          sendUpdate(sessionId, {
            sessionUpdate: 'agent_thought_chunk',
            content: { type: 'text', text: delta.thinking },
          });
        }
      }
      return;
    }

    if (event.type === 'assistant') {
      const message = asObj(event.message);
      const content = message?.content;
      if (Array.isArray(content)) {
        for (const item of content) {
          const block = asObj(item);
          if (!block) continue;
          if (block.type === 'text' && typeof block.text === 'string' && block.text && !streamedDeltaText) {
            emittedAnyAssistantText = true;
            sendUpdate(sessionId, {
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text: block.text },
            });
          } else if (block.type === 'thinking' && typeof block.thinking === 'string' && block.thinking && !streamedDeltaThinking) {
            sendUpdate(sessionId, {
              sessionUpdate: 'agent_thought_chunk',
              content: { type: 'text', text: block.thinking },
            });
          } else if (block.type === 'tool_use' && typeof block.name === 'string') {
            sendUpdate(sessionId, {
              sessionUpdate: 'tool_call',
              toolCallId: typeof block.id === 'string' ? block.id : randomUUID(),
              title: block.name,
              status: 'running',
            });
          }
        }
      }
      // Reset per-assistant-message delta flags for subsequent tool-loop turns.
      streamedDeltaText = false;
      streamedDeltaThinking = false;
      return;
    }

    if (event.type === 'result') {
      sawResultEvent = true;
      session.hasPriorTurn = true;
      resultIsError = event.is_error === true;
      if (typeof event.result === 'string' && event.result) {
        resultErrorText = event.result;
        if (!resultIsError && !emittedAnyAssistantText && event.result.trim()) {
          emittedAnyAssistantText = true;
          sendUpdate(sessionId, {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: event.result },
          });
        }
      }
    }
  });

  child.stderr.on('data', (chunk: Buffer | string) => {
    const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    stderrChunks.push(text);
    if (stderrChunks.length > 32) stderrChunks.shift();
  });

  child.once('error', (error) => {
    outRl.close();
    if (turn.cancelled) {
      finishSuccess('cancelled');
      return;
    }
    finishError(-32000, error.message);
  });

  child.once('close', (code) => {
    outRl.close();
    if (turn.cancelled) {
      finishSuccess('cancelled');
      return;
    }
    const stderrText = stderrChunks.join('').trim();
    const combinedErr = [resultErrorText, stderrText].filter(Boolean).join('\n');
    if ((resultIsError || (code !== 0 && code !== null)) && isAuthErrorMessage(combinedErr)) {
      finishError(-32000, 'Authentication required');
      return;
    }
    if (sawResultEvent) {
      finishSuccess(resultIsError ? 'error' : 'end_turn');
      return;
    }
    if (code === 0) {
      session.hasPriorTurn = true;
      finishSuccess('end_turn');
      return;
    }
    finishError(-32000, stderrText || `claude exited with code ${code}`);
  });

  child.stdin.end(promptText, 'utf8');
}

const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on('line', (rawLine) => {
  const line = rawLine.trim();
  if (!line) return;
  let message: JsonRpcMessage;
  try {
    message = JSON.parse(line) as JsonRpcMessage;
  } catch {
    return;
  }
  const id = message.id;
  const method = message.method;
  const params = message.params ?? {};

  if (method === 'initialize' && id !== undefined) {
    send({
      id,
      result: {
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: true,
          promptCapabilities: { image: false },
          sessionCapabilities: { list: {} },
        },
        authMethods: [],
      },
    });
    return;
  }

  if (method === 'session/new' && id !== undefined) {
    const cwd = typeof params.cwd === 'string' && params.cwd.trim() ? params.cwd.trim() : process.cwd();
    const sessionId = randomUUID();
    const session: SessionState = {
      sessionId,
      cwd,
      model: 'default',
      mode: 'default',
      hasPriorTurn: false,
    };
    sessions.set(sessionId, session);
    send({
      id,
      result: {
        sessionId,
        configOptions: buildConfigOptions(session),
      },
    });
    setTimeout(() => emitAvailableCommands(sessionId, cwd), 10);
    return;
  }

  if (method === 'session/list' && id !== undefined) {
    const cwd = typeof params.cwd === 'string' && params.cwd.trim() ? params.cwd.trim() : undefined;
    send({
      id,
      result: {
        sessions: listNativeClaudeSessions(cwd),
      },
    });
    return;
  }

  if (method === 'session/load' && id !== undefined) {
    const sessionId = typeof params.sessionId === 'string' ? params.sessionId.trim() : '';
    const cwd = typeof params.cwd === 'string' && params.cwd.trim() ? params.cwd.trim() : process.cwd();
    if (!SESSION_ID_RE.test(sessionId)) {
      send({ id, error: { code: -32602, message: 'Invalid sessionId' } });
      return;
    }
    const session: SessionState = {
      sessionId,
      cwd,
      model: 'default',
      mode: 'default',
      hasPriorTurn: true,
    };
    sessions.set(sessionId, session);
    const filePath = findClaudeSessionFile(sessionId);
    if (filePath) {
      replayClaudeSessionFile(sessionId, filePath);
    }
    send({
      id,
      result: {
        configOptions: buildConfigOptions(session),
      },
    });
    setTimeout(() => emitAvailableCommands(sessionId, cwd), 10);
    return;
  }

  if (method === 'session/set_config_option' && id !== undefined) {
    const sessionId = typeof params.sessionId === 'string' ? params.sessionId : '';
    const configId = typeof params.configId === 'string' ? params.configId : '';
    const value = typeof params.value === 'string' ? params.value : '';
    const session = sessions.get(sessionId);
    if (!session) {
      send({ id, error: { code: -32602, message: 'Unknown sessionId' } });
      return;
    }
    if (configId === 'model' && MODEL_CHOICES.some((c) => c.value === value)) {
      session.model = value;
      send({ id, result: { configOptions: buildConfigOptions(session) } });
      return;
    }
    if (configId === 'mode' && MODE_CHOICES.some((c) => c.value === value)) {
      session.mode = value;
      send({ id, result: { configOptions: buildConfigOptions(session) } });
      return;
    }
    send({ id, error: { code: -32602, message: 'Invalid config option' } });
    return;
  }

  if (method === 'session/set_model' && id !== undefined) {
    const session = sessions.get(typeof params.sessionId === 'string' ? params.sessionId : '');
    const modelId = typeof params.modelId === 'string' ? params.modelId : '';
    if (!session || !MODEL_CHOICES.some((c) => c.value === modelId)) {
      send({ id, error: { code: -32602, message: 'Invalid model' } });
      return;
    }
    session.model = modelId;
    send({ id, result: {} });
    return;
  }

  if (method === 'session/set_mode' && id !== undefined) {
    const session = sessions.get(typeof params.sessionId === 'string' ? params.sessionId : '');
    const modeId = typeof params.modeId === 'string' ? params.modeId : '';
    if (!session || !MODE_CHOICES.some((c) => c.value === modeId)) {
      send({ id, error: { code: -32602, message: 'Invalid mode' } });
      return;
    }
    session.mode = modeId;
    send({ id, result: {} });
    return;
  }

  if (method === 'session/prompt' && id !== undefined) {
    handlePrompt(id, params);
    return;
  }

  if (method === 'session/cancel') {
    const sessionId = typeof params.sessionId === 'string' ? params.sessionId : '';
    if (activeTurn && (!sessionId || activeTurn.sessionId === sessionId)) {
      activeTurn.cancelled = true;
      try { activeTurn.child.kill('SIGTERM'); } catch { /* ignore */ }
    }
    return;
  }

  if (id !== undefined) {
    send({ id, error: { code: -32601, message: `Method not found: ${method ?? 'unknown'}` } });
  }
});

input.on('close', () => {
  if (activeTurn) {
    activeTurn.cancelled = true;
    try { activeTurn.child.kill('SIGTERM'); } catch { /* ignore */ }
  }
  process.exit(0);
});
