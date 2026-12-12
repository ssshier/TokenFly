import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import electron from 'electron';

const desktop = fileURLToPath(new URL('../', import.meta.url));
const fixture = fileURLToPath(new URL('./fixture-core.mjs', import.meta.url));
const scratch = await mkdtemp(join(tmpdir(), 'tokenfly-desktop-smoke-'));
const workspace = join(scratch, 'workspace');
const dataDir = join(scratch, 'data');
const config = join(scratch, 'config.toml');
await mkdir(workspace);
await mkdir(dataDir);
await mkdir(join(workspace, 'src'));
await writeFile(join(workspace, 'smoke.txt'), 'desktop fixture');
await writeFile(join(workspace, 'src', 'file.ts'), 'export const answer = 42;');
await writeFile(config, `workspace = ${JSON.stringify(workspace)}\n`, { mode: 0o600 });

const port = await new Promise((resolve, reject) => {
  const server = net.createServer();
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => {
    const address = server.address();
    server.close(() => resolve(address.port));
  });
});

const child = spawn(electron, [desktop, `--remote-debugging-port=${port}`, `--user-data-dir=${join(scratch, 'electron')}`], {
  env: {
    ...process.env,
    TOKENFLY_CONFIG: config,
    TOKENFLY_CORE_ENTRY: fixture,
    TOKENFLY_DATA_DIR: dataDir,
    TOKENFLY_STORAGE_KEY: randomBytes(32).toString('base64'),
    TOKENFLY_TEST_WORKSPACE: workspace,
  },
  stdio: ['ignore', 'ignore', 'pipe'],
});
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let stderr = '';
child.stderr.on('data', (buffer) => { stderr = (stderr + String(buffer)).slice(-4000); });
let socket;

try {
  let target;
  for (let attempts = 0; attempts < 120 && !target; attempts++) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`);
      target = (await response.json()).find((item) => item.type === 'page');
    } catch { /* Electron is still starting */ }
    if (child.exitCode !== null) throw new Error(`Electron exited before starting: ${stderr}`);
    if (!target) await delay(250);
  }
  assert.ok(target, `Desktop renderer did not start: ${stderr}`);
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });

  let requestId = 0;
  const requests = new Map();
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(String(event.data));
    const request = requests.get(message.id);
    if (!request) return;
    requests.delete(message.id);
    if (message.error) request.reject(new Error(message.error.message));
    else request.resolve(message.result);
  });
  const evaluate = async (expression) => {
    const result = await new Promise((resolve, reject) => {
      const id = ++requestId;
      requests.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } }));
    });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
    return result.result.value;
  };
  const waitFor = async (expression, description) => {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      if (await evaluate(expression)) return;
      await delay(100);
    }
    throw new Error(`Timed out waiting for ${description}: ${await evaluate('document.body.innerText')}`);
  };
  const setDraft = async (text) => {
    await evaluate(`(() => {
      const input = document.querySelector('textarea');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, ${JSON.stringify(text)});
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await delay(50);
  };
  const send = async (text) => {
    await setDraft(text);
    await evaluate(`document.querySelector('button[title="Send"]').click()`);
  };

  await waitFor(`document.querySelector('.tf-context-pill')?.textContent?.includes('workspace')`, 'core startup');
  await evaluate(`(() => { const select = document.querySelector('.locale-select'); select.value = 'en'; select.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await waitFor(`Boolean(document.querySelector('button[title="Send"]'))`, 'English locale');
  await send('desktop smoke');
  await waitFor(`document.body.innerText.includes('你好，完成。') && document.body.innerText.includes('Turn completed')`, 'agent response');
  await send('markdown');
  await waitFor(`Boolean(document.querySelector('.md-root table') && document.querySelector('.md-shiki-wrap .shiki span[style]'))`, 'GFM and highlighted Markdown');
  const themeColors = await evaluate(`(() => {
    const token = document.querySelector('.md-shiki-wrap .shiki span[style]');
    const previous = document.documentElement.dataset.theme;
    document.documentElement.dataset.theme = 'light'; const light = getComputedStyle(token).color;
    document.documentElement.dataset.theme = 'dark'; const dark = getComputedStyle(token).color;
    document.documentElement.dataset.theme = previous; return { light, dark };
  })()`);
  assert.notEqual(themeColors.light, themeColors.dark, 'Shiki tokens should use both theme colors');
  await evaluate(`Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text) => { window.__copiedFixture = text; } } })`);
  await evaluate(`document.querySelector('.md-copy-btn').click()`);
  await waitFor(`window.__copiedFixture === 'const answer = 42;'`, 'code copy');
  await evaluate(`[...document.querySelectorAll('.md-file-link')].find((item) => item.textContent === 'src/file.ts').click()`);
  await waitFor(`document.querySelector('.inspector pre')?.textContent.includes('export const answer = 42;')`, 'Markdown file link');
  await waitFor(`(document.body.innerText.match(/Turn completed/g) || []).length >= 2`, 'Markdown completion');
  await send('steps');
  await waitFor(`Boolean(document.querySelector('.tool-group-toggle'))`, 'tool group');
  assert.equal(await evaluate(`document.querySelectorAll('.tool-group .tool-item').length`), 0, 'thinking and tool calls start collapsed');
  await evaluate(`document.querySelector('.tool-group-toggle').click()`);
  await waitFor(`document.querySelectorAll('.tool-group .tool-item').length === 2`, 'expanded thinking and tool calls');
  assert.equal(await evaluate(`document.querySelectorAll('.tool-group .tool-item.thought').length`), 1);
  await waitFor(`(document.body.innerText.match(/Turn completed/g) || []).length >= 3`, 'tool completion');
  await send('approval');
  await waitFor(`document.body.innerText.includes('Tool approval required')`, 'tool approval');
  await evaluate(`(() => {
    const input = document.querySelector('input[type=file]');
    const files = new DataTransfer();
    files.items.add(new File(['fixture'], 'fixture.txt', { type: 'text/plain' }));
    input.files = files.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await waitFor(`Boolean(document.querySelector('.attachment-chip'))`, 'attachment');
  await send('keep this draft');
  await waitFor(`document.body.innerText.includes('Session is not ready to receive a message')`, 'rejected send');
  assert.equal(await evaluate(`document.querySelector('textarea').value`), 'keep this draft');
  assert.equal(await evaluate(`document.querySelector('.attachment-chip')?.innerText.includes('fixture.txt')`), true);
  await evaluate(`document.querySelector('.attachment-chip button').click()`);
  await setDraft('');
  await evaluate(`[...document.querySelectorAll('button')].find((button) => button.textContent.trim() === '仅本次允许').click()`);
  await waitFor(`document.body.innerText.includes('已处理')`, 'approval response');
  await waitFor(`(document.body.innerText.match(/Turn completed/g) || []).length >= 4`, 'approval completion');
  await evaluate(`(() => {
    const originalFetch = window.fetch;
    window.fetch = async (...args) => {
      if (String(args[0]).includes('/prompt')) {
        window.fetch = originalFetch;
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      return originalFetch(...args);
    };
    const input = document.querySelector('input[type=file]');
    const files = new DataTransfer();
    files.items.add(new File(['fixture'], 'sent.txt', { type: 'text/plain' }));
    input.files = files.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await waitFor(`Boolean(document.querySelector('.attachment-chip'))`, 'attachment to send');
  await send('submitted message');
  await setDraft('new draft while sending');
  await waitFor(`document.body.innerText.includes('submitted message') && !document.querySelector('.attachment-chip')`, 'accepted send');
  assert.equal(await evaluate(`document.querySelector('textarea').value`), 'new draft while sending');
  await setDraft('');
  await delay(500);

  const pid = Number(await readFile(join(dataDir, 'fixture.pid'), 'utf8'));
  assert.ok(Number.isInteger(pid) && pid > 0);
  process.kill(pid, 'SIGKILL');
  await waitFor(`Boolean(document.querySelector('.tf-connection-pill.connecting'))`, 'disconnected status');
  await waitFor(`Boolean(document.querySelector('.tf-connection-pill.online'))`, 'core reconnection');
  const newPid = Number(await readFile(join(dataDir, 'fixture.pid'), 'utf8'));
  assert.notEqual(newPid, pid);
  await waitFor(`document.body.innerText.includes('desktop smoke') && document.body.innerText.includes('你好，完成。')`, 'restored conversation');
  console.log('Desktop smoke passed: Markdown, theme, code copy, file links, collapsed steps, sessions, approval, drafts and core recovery.');
} finally {
  socket?.close();
  try {
    const pid = Number(await readFile(join(dataDir, 'fixture.pid'), 'utf8'));
    if (Number.isInteger(pid) && pid > 0) process.kill(pid, 'SIGTERM');
  } catch { /* already stopped */ }
  if (child.exitCode === null) child.kill();
  await delay(500);
  await rm(scratch, { recursive: true, force: true });
}
