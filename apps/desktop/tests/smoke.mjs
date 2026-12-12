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
  await evaluate(`document.querySelector('.sidebar-settings').click()`);
  await waitFor(`Boolean(document.querySelector('.settings-modal .locale-select'))`, 'settings');
  await evaluate(`(() => { const select = document.querySelector('.locale-select'); select.value = 'en'; select.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await waitFor(`Boolean(document.querySelector('button[title="Send"]'))`, 'English locale');
  assert.ok(await evaluate(`Boolean(document.querySelector('.settings-modal .settings-import') && document.querySelector('.settings-modal .theme-select'))`));
  const settingsSelects = await evaluate(`[...document.querySelectorAll('.settings-select select')].map(select => {
    const style = getComputedStyle(select);
    const box = select.getBoundingClientRect();
    const icon = select.nextElementSibling.getBoundingClientRect();
    return {
      left: box.left, right: box.right, height: box.height,
      start: parseFloat(style.paddingLeft), top: parseFloat(style.paddingTop),
      gap: icon.left - (box.right - parseFloat(style.paddingRight) - parseFloat(style.borderRightWidth)),
      inset: box.right - icon.right,
      centered: Math.abs((box.top + box.bottom - icon.top - icon.bottom) / 2) < 1,
      clickable: document.elementFromPoint(icon.left + icon.width / 2, icon.top + icon.height / 2) === select
    };
  })`);
  assert.equal(settingsSelects.length, 2);
  for (const field of settingsSelects) {
    assert.equal(field.left, settingsSelects[0].left);
    assert.equal(field.right, settingsSelects[0].right);
    assert.ok(field.height >= 32 && field.start >= 12 && field.top >= 6, 'settings select padding');
    assert.ok(field.gap >= 10 && field.inset >= 10 && field.centered && field.clickable, 'settings chevron spacing and hit area');
  }
  await evaluate(`document.querySelector('.settings-modal .pairing-modal-header button').click()`);
  await waitFor(`document.querySelectorAll('.empty-agent-pill img.agent-glyph').length === 4 &&
    [...document.querySelectorAll('.empty-agent-pill img')].every((img) => img.naturalWidth > 0)`, 'four brand icons');
  const logos = await evaluate(`Object.fromEntries([...document.querySelectorAll('.empty-agent-pill')].map(
    (pill) => [pill.textContent, pill.querySelector('img').src]))`);
  assert.equal(new Set(Object.values(logos)).size, 4);
  await setDraft('$des');
  await waitFor(`document.querySelector('.skill-results button')?.textContent.includes('$design')`, 'Codex skills');
  await evaluate(`[...document.querySelectorAll('.empty-agent-pill')].find((pill) => pill.textContent === 'Pi Agent').click()`);
  await waitFor(`!document.querySelector('.skill-picker')`, 'dismiss stale context');
  await setDraft('$ins');
  await waitFor(`document.querySelector('.skill-results button')?.textContent.includes('/skill:inspect')`, 'Pi skills');
  await evaluate(`[...document.querySelectorAll('.empty-agent-pill')].find((pill) => pill.textContent === 'OpenCode').click()`);
  await setDraft('$comp');
  await waitFor(`document.querySelector('.skill-results button')?.textContent.includes('/compact')`, 'OpenCode commands');
  await setDraft('');
  await evaluate(`[...document.querySelectorAll('.empty-agent-pill')].find((pill) => pill.textContent === 'OMP').click()`);
  await waitFor(`document.querySelector('.composer-toolbar img.agent-glyph')?.src === ${JSON.stringify(logos.OMP)}
    && !!document.querySelector('.composer-toolbar .model-pill')`, 'OMP agent and model selector');
  const checkToolbar = async () => {
    const sizes = await evaluate(`[...document.querySelectorAll(
      '.composer-toolbar-group > .tf-pill-control, .composer-plus-btn, .send-btn'
    )].map((item) => { const { y, height } = item.getBoundingClientRect(); return [y, height]; })`);
    assert.ok(sizes.length >= 4);
    for (const [top, height] of sizes) {
      assert.equal(top, sizes[0][0]);
      assert.equal(height, 32);
    }
  };
  await checkToolbar();
  assert.match(await evaluate(`getComputedStyle(document.body).fontFamily`), /^system-ui/);
  await evaluate(`document.querySelector('.permission-trigger').click()`);
  await waitFor(`Boolean(document.querySelector('.permission-menu:popover-open'))`, 'permission popover');
  assert.equal(await evaluate(`document.querySelectorAll('.permission-choice small').length`), 4);
  assert.equal(await evaluate(`(() => {
    const menu = document.querySelector('.permission-menu').getBoundingClientRect();
    const pill = document.querySelector('.permission-trigger').getBoundingClientRect();
    return menu.top >= 0 && menu.bottom <= pill.top && Math.abs(menu.left - pill.left) < 1 && menu.right <= innerWidth;
  })()`), true, 'permission popover above the pill, inside the viewport');
  await evaluate(`document.querySelectorAll('.permission-choice')[2].click()`);
  await setDraft('blocked task');
  assert.equal(await evaluate(`document.querySelector('.send-btn').disabled`), true);
  await evaluate(`document.querySelector('textarea').dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', bubbles: true}))`);
  await delay(100);
  assert.equal(await evaluate(`document.querySelector('textarea').value`), 'blocked task');
  await evaluate(`document.querySelector('.permission-trigger').click(); document.querySelector('.permission-choice').click()`);
  await setDraft('check this');
  await evaluate(`document.querySelector('.composer-plus-btn').click()`);
  await waitFor(`Boolean(document.querySelector('.skills-button'))`, 'skills shortcut');
  await evaluate(`document.querySelector('.skills-button').click()`);
  await waitFor(`document.querySelectorAll('.skill-results [role=option]').length === 2`, 'OMP skills');
  await evaluate(`document.querySelector('.skill-results button').click()`);
  await waitFor(`document.querySelector('textarea').value === '/skill:inspect check this'`, 'skill with draft');
  await evaluate(`document.querySelector('.send-btn').click()`);
  await waitFor(`document.body.innerText.includes('/skill:inspect check this')`, 'submitted native skill');
  await waitFor(`document.body.innerText.includes('Turn completed')`, 'skill completion');
  await send('desktop smoke');
  await waitFor(`document.body.innerText.includes('你好，完成。') && (document.body.innerText.match(/Turn completed/g) || []).length >= 2`, 'agent response');
  assert.equal(await evaluate(`document.querySelector('.composer-toolbar .static-pill img')?.src`), logos.OMP);
  await checkToolbar();
  await setDraft('$sty');
  await waitFor(`document.querySelector('.skill-results button')?.textContent.includes('skill:style')`, 'live session skill search');
  await evaluate(`document.querySelector('textarea').dispatchEvent(new KeyboardEvent('keydown', {key: 'Tab', bubbles: true}))`);
  await waitFor(`document.querySelector('textarea').value === '/skill:style '`, 'skill keyboard selection');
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
  await waitFor(`(document.body.innerText.match(/Turn completed/g) || []).length >= 3`, 'Markdown completion');
  await send('steps');
  await waitFor(`Boolean(document.querySelector('.tool-group-toggle'))`, 'tool group');
  assert.equal(await evaluate(`document.querySelectorAll('.tool-group .tool-item').length`), 0, 'thinking and tool calls start collapsed');
  await evaluate(`document.querySelector('.tool-group-toggle').click()`);
  await waitFor(`document.querySelectorAll('.tool-group .tool-item').length === 2`, 'expanded thinking and tool calls');
  assert.equal(await evaluate(`document.querySelectorAll('.tool-group .tool-item.thought').length`), 1);
  await waitFor(`(document.body.innerText.match(/Turn completed/g) || []).length >= 4`, 'tool completion');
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
  await waitFor(`(document.body.innerText.match(/Turn completed/g) || []).length >= 5`, 'approval completion');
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
  console.log('Desktop smoke passed: settings, approvals menu, skills, agent logos, OMP, toolbar alignment, Markdown, theme, code copy, file links, collapsed steps, sessions, approval, drafts and core recovery.');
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
