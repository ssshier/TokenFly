import { readFileSync } from 'node:fs';
import readline from 'node:readline';

if (process.argv[2] === 'ignore-term') {
  process.on('SIGTERM', () => {});
  setInterval(() => {}, 1000);
}

const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
let promptId;
let activeText;

const modelsArg = process.argv.find((arg) => arg.startsWith('--models-file='));
const dynamicModels = modelsArg
  ? JSON.parse(readFileSync(modelsArg.slice('--models-file='.length), 'utf8'))
  : null;

const configOptions = [
  {
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue: dynamicModels?.[0]?.value ?? 'model-a',
    options: dynamicModels ?? [
      { value: 'model-a', name: 'Model A' },
      { value: 'model-b', name: 'Model B' },
    ],
  },
  {
    id: 'effort',
    name: 'Thinking Effort',
    category: 'thought_level',
    type: 'select',
    currentValue: 'medium',
    options: [
      { value: 'low', name: 'Low' },
      { value: 'medium', name: 'Medium' },
      { value: 'high', name: 'High' },
    ],
  },
  {
    id: 'mode',
    name: 'Mode',
    category: 'mode',
    type: 'select',
    currentValue: 'agent',
    options: [
      { value: 'read-only', name: 'Read-only' },
      { value: 'agent', name: 'Auto review' },
    ],
  },
];

input.on('line', (line) => {
  const message = JSON.parse(line);
  if (message.method === 'initialize') {
    const mode = process.argv[2];
    const caps = mode === 'support-load' || mode === 'replay-file'
      ? { loadSession: true }
      : mode === 'support-list'
        ? { loadSession: true, sessionCapabilities: { list: {} } }
        : {};
    send({ id: message.id, result: { protocolVersion: 1, agentCapabilities: caps, authMethods: [] } });
  } else if (message.method === 'session/new') {
    if (process.argv[2] === 'die-on-new') process.exit(1);
    else send({ id: message.id, result: { sessionId: 'fixture-session', configOptions } });
    if (process.argv[2] === 'skills') {
      setTimeout(() => send({
        method: 'session/update',
        params: { sessionId: 'fixture-session', update: {
          sessionUpdate: 'available_commands_update',
          availableCommands: [
            { name: 'skill:inspect', description: 'Inspect the selected module' },
            { name: 'skill:style', description: 'Review visual details' },
            { name: '$design', description: 'Create a design' },
            { name: 'compact', description: 'Compact history' },
          ],
        } },
      }), 35);
    }
  } else if (message.method === 'session/set_config_option') {
    const { configId, value } = message.params ?? {};
    if (configId === 'model' && process.argv[2]?.startsWith('legacy-model')) {
      send({ id: message.id, error: { code: process.argv[2] === 'legacy-model-invalid' ? -32602 : -32601, message: 'Unsupported method' } });
      return;
    }
    const target = configOptions.find((item) => item.id === configId);
    if (target && target.options.some((opt) => opt.value === value)) {
      target.currentValue = value;
      send({ id: message.id, result: { configOptions } });
    } else {
      send({ id: message.id, error: { code: -32602, message: 'Invalid config option' } });
    }
  } else if (message.method === 'session/set_model') {
    const model = configOptions.find((item) => item.id === 'model');
    if (model.options.some((option) => option.value === message.params?.modelId)) {
      model.currentValue = message.params.modelId;
      send({ id: message.id, result: {} });
    } else {
      send({ id: message.id, error: { code: -32602, message: 'Invalid model' } });
    }
  } else if (message.method === 'session/prompt') {
    promptId = message.id;
    activeText = message.params.prompt[0].text;
    if (activeText === 'die') {
      process.exit(1);
    } else if (activeText === 'auth') {
      send({ id: promptId, error: { code: -32000, message: 'Authentication required' } });
    } else if (activeText === 'media-echo') {
      const content = message.params.prompt.find(block => block.type === 'image');
      if (content) send({ method: 'session/update', params: { sessionId: 'fixture-session', update: { sessionUpdate: 'agent_message_chunk', content } } });
      send({ id: promptId, result: { stopReason: 'end_turn' } });
    } else if (activeText === 'markdown') {
      const text = '![sample](sample.png)\n\n# Fixture heading\n\n| Name | Value |\n| --- | --- |\n| example | 42 |\n\n`src/file.ts`\n\n```ts\nconst answer = 42;\n```';
      send({ method: 'session/update', params: { sessionId: 'fixture-session', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } });
      send({ id: promptId, result: { stopReason: 'end_turn' } });
    } else if (activeText === 'steps' || activeText === 'thinking') {
      send({ method: 'session/update', params: { sessionId: 'fixture-session', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Fixture progress' } } } });
      send({ method: 'session/update', params: { sessionId: 'fixture-session', update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Fixture thought' } } } });
      if (activeText === 'thinking') return;
      send({ method: 'session/update', params: { sessionId: 'fixture-session', update: { sessionUpdate: 'tool_call', toolCallId: 'fixture-tool', title: 'Fixture tool', kind: 'read', status: 'completed' } } });
      send({ method: 'session/update', params: { sessionId: 'fixture-session', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Fixture final answer' } } } });
      send({ id: promptId, result: { stopReason: 'end_turn' } });
    } else if (activeText === 'approval') {
      send({ method: 'session/update', params: { sessionId: 'fixture-session', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '正在检查' } } } });
      send({ id: 'permission-1', method: 'session/request_permission', params: { sessionId: 'fixture-session', toolCall: { toolCallId: 'tool-1', title: '读取文件', kind: 'read' }, options: [{ optionId: 'allow', name: '仅本次允许', kind: 'allow_once' }, { optionId: 'deny', name: '拒绝', kind: 'reject_once' }] } });
    } else if (activeText === 'wait') {
      send({ method: 'session/update', params: { sessionId: 'fixture-session', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '进行中' } } } });
    } else if (activeText === 'large') {
      for (let i = 0; i < 2; i++) {
        send({ method: 'session/update', params: { sessionId: 'fixture-session', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'x'.repeat(700_000) } } } });
      }
      send({ id: promptId, result: { stopReason: 'end_turn' } });
    } else {
      const text = activeText === '之前的问题' ? '之前的回答'
        : activeText === 'envcheck' ? (process.env.TOKENFLY_DATA_KEY ?? 'not-forwarded')
        : activeText === 'provider-env' ? JSON.stringify({ anthropic: process.env.ANTHROPIC_API_KEY, openaiBase: process.env.OPENAI_BASE_URL, awsRegion: process.env.AWS_REGION, privateToken: process.env.TOKENFLY_RELAY_ADMIN_TOKEN ?? null })
          : activeText === 'modelcheck' ? configOptions[0].currentValue : '你好，完成。';
      const frame = Buffer.from(`${JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'fixture-session', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } })}\n`);
      const split = frame.indexOf(Buffer.from('你')) + 1;
      if (split > 0) { process.stdout.write(frame.subarray(0, split)); process.stdout.write(frame.subarray(split)); }
      else process.stdout.write(frame);
      send({ id: promptId, result: { stopReason: 'end_turn' } });
    }
  } else if (message.method === 'session/list') {
    const cwd = message.params?.cwd ?? process.cwd();
    const now = Date.now();
    send({
      id: message.id,
      result: {
        sessions: [
          {
            sessionId: 'native-recent-1',
            cwd,
            title: '2天前活跃任务',
            updatedAt: new Date(now - 2 * 24 * 60 * 60 * 1000).toISOString(),
          },
          {
            sessionId: 'native-stale-45d',
            cwd,
            title: '45天前陈旧任务',
            updatedAt: new Date(now - 45 * 24 * 60 * 60 * 1000).toISOString(),
          },
          {
            sessionId: 'native-outside-ws',
            cwd: '/tmp/unregistered-workspace-outside-tokenfly',
            title: '未注册目录任务',
            updatedAt: new Date(now - 60 * 60 * 1000).toISOString(),
          },
          {
            sessionId: 'native-undated',
            cwd,
            title: '无时间任务',
          },
        ],
      },
    });
  } else if (message.method === 'session/load') {
    const targetSessionId = message.params?.sessionId ?? 'fixture-session';
    if (process.argv[2] === 'replay-file' && process.argv[3]) {
      const updates = JSON.parse(readFileSync(process.argv[3], 'utf8'));
      for (const update of updates) {
        send({ method: 'session/update', params: { sessionId: targetSessionId, update } });
      }
    } else {
      send({ method: 'session/update', params: { sessionId: targetSessionId, update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: '之前的问题' } } } });
      send({ method: 'session/update', params: { sessionId: targetSessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '之前的回答' } } } });
    }
    send({ id: message.id, result: { configOptions } });
  } else if (message.method === 'session/cancel') {
    if (process.argv[2] !== 'ignore-term') send({ id: promptId, result: { stopReason: 'cancelled' } });
  } else if (message.id === 'permission-1' && message.result) {
    if (message.result.outcome.outcome === 'selected') {
      send({ method: 'session/update', params: { sessionId: 'fixture-session', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '，已处理。' } } } });
      send({ id: promptId, result: { stopReason: 'end_turn' } });
    }
  }
});
