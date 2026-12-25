import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import electron from 'electron';
import sharp from 'sharp';

const desktop = fileURLToPath(new URL('../', import.meta.url));
const fixture = fileURLToPath(new URL('./fixture-core.mjs', import.meta.url));
const scratch = await mkdtemp(join(tmpdir(), 'tokenfly-desktop-smoke-'));
const workspace = join(scratch, 'workspace');
const dataDir = join(scratch, 'data');
const config = join(scratch, 'config.toml');
await mkdir(workspace);
await mkdir(dataDir);
await sharp({ create: { width: 800, height: 480, channels: 3, background: '#3a83f7' } }).png().toFile(join(workspace, 'sample.png'));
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

const electronArgs = [desktop, `--remote-debugging-port=${port}`, `--user-data-dir=${join(scratch, 'electron')}`];
if (process.platform === 'linux' && (process.env.CI || process.env.TOKENFLY_ELECTRON_NO_SANDBOX === '1')) {
  electronArgs.push('--no-sandbox', '--disable-dev-shm-usage');
}
const child = spawn(electron, electronArgs, {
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
  await setDraft('draft before settings');
  await evaluate(`document.querySelector('.sidebar-settings').click()`);
  await waitFor(`Boolean(document.querySelector('.settings-page .locale-select'))`, 'settings');
  await evaluate(`(() => { const select = document.querySelector('.locale-select'); select.value = 'en'; select.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await waitFor(`Boolean(document.querySelector('button[title="Send"]'))`, 'English locale');
  const click = async (selector) => {
    await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
    await delay(55);
  };
  const mouse = (type, x, y) => new Promise((resolve, reject) => {
    const id = ++requestId;
    requests.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method: 'Input.dispatchMouseEvent',
      params: { type, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, x, y } }));
  });
  const selectField = async () => evaluate(`[document.querySelector('.settings-select select')].map(select => {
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
  const settingsSelects = await selectField();
  assert.equal(await evaluate(`Boolean(document.querySelector('.modal-backdrop'))`), false);
  await click('[data-tab=themeLabel]');
  settingsSelects.push(...await selectField());
  const logosByTheme = new Set();
  for (const [theme, surface, ink] of [['dark', 'rgb(24, 24, 24)', 'rgb(255, 255, 255)'], ['light', 'rgb(255, 255, 255)', 'rgb(26, 28, 31)']]) {
    await evaluate(`(() => { const select = document.querySelector('.theme-select'); select.value = '${theme}'; select.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await waitFor(`document.documentElement.dataset.theme === '${theme}' && document.querySelector('.brand-logo')?.naturalWidth`, 'theme and logo');
    assert.deepEqual(await evaluate(`[getComputedStyle(document.body).backgroundColor, getComputedStyle(document.body).color,
      getComputedStyle(document.body).getPropertyValue('--accent').trim()]`), [surface, ink, '#3a83f7']);
    logosByTheme.add(await evaluate(`document.querySelector('.brand-logo').src`));
    for (const tab of ['generalTab', 'workspaceTab', 'diagnosticsTab', 'themeLabel']) {
      await click(`[data-tab=${tab}]`);
      const colors = await evaluate(`(() => {
        const style = selector => getComputedStyle(document.querySelector(selector));
        return {
          tab: document.querySelector('.settings-page [aria-current]').dataset.tab,
          canvas: style('.settings-page').backgroundColor,
          sidebar: style('.settings-page nav').backgroundColor,
          chatSidebar: style('.sidebar').backgroundColor,
          card: style('.settings-content :is(.pairing-device-list, .pairing-status-card)').backgroundColor,
        };
      })()`);
      assert.equal(colors.tab, tab);
      assert.equal(colors.canvas, surface, theme + ' settings should match the chat canvas');
      assert.equal(colors.sidebar, colors.chatSidebar, theme + ' settings should match the chat sidebar');
      assert.equal(colors.card, theme === 'dark' ? 'rgb(33, 33, 33)' : 'rgb(247, 247, 248)');
    }
    assert.ok(await evaluate(`[...document.querySelectorAll('.settings-select select')].every(field => {
      field.focus();
      const style = getComputedStyle(field);
      return style.outlineStyle === 'none' && style.boxShadow === 'none'
        && style.borderWidth === '1px' && style.borderColor !== getComputedStyle(document.body).color;
    })`), 'pickers keep one neutral border when focused');
  }
  assert.equal(logosByTheme.size, 2);

  assert.ok(await evaluate(`!document.querySelector('.font-family-fields, .font-sizes input')
    && document.querySelectorAll('.font-sizes select').length === 2`));
  await evaluate(`(() => { const field = document.querySelectorAll('.font-size')[1]; field.value = '16'; field.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await waitFor(`getComputedStyle(document.body).getPropertyValue('--code-size') === '16px'
    && getComputedStyle(document.querySelector('textarea')).fontFamily.startsWith('system-ui')
    && JSON.parse(localStorage.getItem('tokenfly.desktop.typography')).codeSize === 16`, 'live and saved font sizes');
  await click('.reset-fonts');
  await click('[data-tab=workspaceTab]');
  assert.ok(await evaluate(`!!document.querySelector('.settings-import')`));
  await click('[data-tab=diagnosticsTab]');
  assert.ok(await evaluate(`!!document.querySelector('.diagnostics-grid')`));
  assert.equal(settingsSelects.length, 2);
  for (const field of settingsSelects) {
    assert.equal(field.left, settingsSelects[0].left);
    assert.equal(field.right, settingsSelects[0].right);
    assert.ok(field.height >= 32 && field.start >= 12 && field.top >= 6, 'settings select padding');
    assert.ok(field.gap >= 10 && field.inset >= 10 && field.centered && field.clickable, 'settings chevron spacing and hit area');
  }
  await evaluate(`document.querySelector('.settings-back').click()`);
  await waitFor(`document.querySelectorAll('.empty-agent-pill img.agent-glyph').length === 5 &&
    [...document.querySelectorAll('.empty-agent-pill img')].every((img) => img.naturalWidth > 0)`, 'five brand icons');
  if (process.platform === 'win32') {
    const checkCaption = async (leftControl) => {
      assert.ok(await evaluate(`(() => {
        const left = document.querySelector('${leftControl}').getBoundingClientRect();
        const right = document.querySelector('.topbar-right').getBoundingClientRect();
        const area = navigator.windowControlsOverlay.getTitlebarAreaRect();
        return left.x < 32 && right.right <= area.right && area.right < innerWidth;
      })()`), 'Windows header uses the left edge and clears caption buttons');
    };
    await checkCaption('.agent-filter');
    await click('.sidebar-drag-header .icon-btn');
    await checkCaption('.topbar-left .icon-btn');
    await click('.topbar-left .icon-btn');
    const { x, y } = await evaluate(`(() => {
      const arrow = document.querySelector('.composer-toolbar-right .inline-select + .pill-chevron').getBoundingClientRect();
      return { x: arrow.left + arrow.width / 2, y: arrow.top + arrow.height / 2 };
    })()`);
    await mouse('mousePressed', x, y);
    await mouse('mouseReleased', x, y);
    await waitFor(`document.querySelector('.inline-select:open')?.lastElementChild.getBoundingClientRect().height > 0`, 'Windows agent picker');
    assert.ok(await evaluate(`(() => {
      const picker = document.querySelector('.inline-select:open');
      const first = picker.firstElementChild.getBoundingClientRect();
      const last = picker.lastElementChild.getBoundingClientRect();
      return first.top > 0 && first.left >= 0 && last.right <= innerWidth && last.bottom < picker.getBoundingClientRect().top;
    })()`), 'agent choices open above the composer within the window');
    const selected = await evaluate(`document.querySelector('.inline-select:open option:checked').getBoundingClientRect().toJSON()`);
    await mouse('mousePressed', selected.left + 12, selected.top + 12);
    await mouse('mouseReleased', selected.left + 12, selected.top + 12);
    await waitFor(`!document.querySelector('.inline-select:open')`, 'Windows agent selection');
  }
  for (const theme of ['dark', 'light']) {
    await click('.topbar-right .theme-toggle');
    await waitFor(`document.documentElement.dataset.theme === '${theme}'
      && localStorage.getItem('tokenfly.desktop.theme') === '${theme}'`, 'quick theme switch');
    assert.ok(await evaluate(`(() => {
      const agent = document.querySelector('.empty-agent-pill.active');
      agent.focus();
      const style = getComputedStyle(agent);
      return style.outlineStyle === 'none' && style.borderColor !== getComputedStyle(document.body).color;
    })()`), 'selected agent has no contrasting frame');
  }
  await click('.sidebar-settings');
  await click('[data-tab=themeLabel]');
  assert.equal(await evaluate(`document.querySelector('.theme-select').value`), 'light');
  await click('.settings-back');
  const logos = await evaluate(`Object.fromEntries([...document.querySelectorAll('.empty-agent-pill')].map(
    (pill) => [pill.textContent, pill.querySelector('img').src]))`);
  assert.equal(new Set(Object.values(logos)).size, 5);
  assert.equal(await evaluate(`document.querySelector('textarea').value`), 'draft before settings');
  const composerBorder = await evaluate(`getComputedStyle(document.querySelector('.composer-card')).borderColor`);
  await evaluate(`document.querySelector('textarea').focus()`);
  assert.ok(await evaluate(`document.activeElement === document.querySelector('textarea')
    && getComputedStyle(document.querySelector('.composer-card')).borderColor === ${JSON.stringify(composerBorder)}
    && getComputedStyle(document.body).color !== ${JSON.stringify(composerBorder)}`), 'composer keeps its neutral border on focus');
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
  await click('.model-pill');
  await waitFor(`document.querySelector('.model-menu:popover-open .effort-track input')?.value === '1'`, 'initial effort');
  assert.ok(await evaluate(`(() => {
    const menu = document.querySelector('.model-menu').getBoundingClientRect();
    const pill = document.querySelector('.model-pill').getBoundingClientRect();
    return menu.top > 0 && menu.bottom <= pill.top && Math.abs(menu.right - pill.right) < 1;
  })()`));
  // Exercise Chromium's range control, including pointer capture and drag release.
  const effort = async (index) => {
    await waitFor(`Boolean(document.querySelector('.effort-track input'))`, 'effort slider');
    await new Promise((resolve, reject) => {
      const id = ++requestId;
      requests.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method: 'Page.bringToFront', params: {} }));
    });
    const { left, y, width, current, max } = await evaluate(`(() => {
      const input = document.querySelector('.effort-track input');
      const rect = input.getBoundingClientRect();
      return { left: rect.left + 14, y: rect.top + rect.height / 2, width: rect.width - 28,
        current: input.valueAsNumber, max: Number(input.max) };
    })()`);
    const startX = left + width * current / max;
    const targetX = left + width * index / max;
    await mouse('mousePressed', startX, y);
    await mouse('mouseMoved', targetX, y);
    await mouse('mouseReleased', targetX, y);
  };
  await effort(0);
  await waitFor(`document.querySelector('.model-pill').innerText.includes('Low')`, 'low effort');
  await click('.effort-reset');
  assert.ok(await evaluate(`document.querySelector('.model-pill').innerText.includes('Medium')`));
  await click('.model-name');
  await click('.model-choice:last-child');
  await effort(2);
  await waitFor(`document.querySelector('.model-pill').textContent.includes('Model BHigh')`, 'new model and effort');
  await click('.model-pill');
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
  await waitFor(`document.body.innerText.includes('Worked for ')`, 'skill completion');
  await waitFor(`document.querySelector('.model-pill')?.textContent.includes('Model BHigh') && !document.querySelector('.model-pill').disabled`, 'applied session config');
  await click('.model-pill');
  await effort(1);
  await waitFor(`document.querySelector('.model-pill').textContent.includes('Model BMedium') && !document.querySelector('.model-pill').disabled`, 'update current session effort');
  await click('.model-pill');
  await click('.agent-filter');
  assert.ok(await evaluate(`document.querySelector('.agent-filter-menu button:first-child').ariaPressed === 'true'`));
  await click('.agent-filter-menu button:nth-child(2)');
  assert.ok(await evaluate(`!document.querySelector('.session-row') && !!document.querySelector('.filter-empty')`));
  await click('.group-mode-btn:last-child');
  assert.ok(await evaluate(`!document.querySelector('.session-row') && !!document.querySelector('.filter-empty')`));
  await click('.agent-filter-menu button:last-child');
  assert.ok(await evaluate(`!!document.querySelector('.session-row') && document.querySelectorAll('.agent-filter-menu [aria-pressed=true]').length === 2`));
  await click('.group-mode-btn:first-child');
  await click('.agent-filter-menu button:first-child');
  await click('.agent-filter');
  await send('desktop smoke');
  await waitFor(`document.body.innerText.includes('你好，完成。') && document.querySelectorAll('.turn-summary').length >= 2`, 'agent response');
  assert.equal(await evaluate(`document.querySelector('.composer-toolbar .static-pill img')?.src`), logos.OMP);
  await checkToolbar();
  for (const [mode, sidebar, bubble, text] of [
    ['dark', 'rgb(30, 30, 30)', 'rgb(24, 62, 118)', 'rgb(246, 250, 254)'],
    ['light', 'rgb(251, 251, 251)', 'rgb(232, 243, 254)', 'rgb(12, 38, 74)'],
  ]) {
    assert.deepEqual(await evaluate(`(() => {
      document.documentElement.dataset.theme = '${mode}';
      const message = getComputedStyle(document.querySelector('.user-bubble'));
      return [getComputedStyle(document.querySelector('.sidebar')).backgroundColor, message.backgroundColor, message.color];
    })()`), [sidebar, bubble, text]);
  }
  await setDraft('$sty');
  await waitFor(`document.querySelector('.skill-results button')?.textContent.includes('skill:style')`, 'live session skill search');
  await evaluate(`document.querySelector('textarea').dispatchEvent(new KeyboardEvent('keydown', {key: 'Tab', bubbles: true}))`);
  await waitFor(`document.querySelector('textarea').value === '/skill:style '`, 'skill keyboard selection');
  await send('markdown');
  await waitFor(`Boolean(document.querySelector('.md-root table') && document.querySelector('.md-shiki-wrap .shiki span[style]'))`, 'GFM and highlighted Markdown');
  await waitFor(`document.querySelector('.md-root .media-tile img')?.naturalWidth === 480`, 'Markdown thumbnail');
  assert.match(await evaluate(`getComputedStyle(document.querySelector('.md-shiki-wrap code')).fontFamily`), /^ui-monospace/);
  await evaluate(`document.querySelector('.md-root .media-tile').click()`);
  await waitFor(`document.querySelector('.media-viewer img')?.naturalWidth === 800`, 'HD preview');
  await evaluate(`document.querySelector('.media-tools button:last-child').click()`);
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
  await waitFor(`document.querySelectorAll('.turn-summary').length >= 3`, 'Markdown completion');
  await send('steps');
  await waitFor(`Boolean(document.querySelector('.turn-summary .tool-group-toggle'))`, 'completed turn group');
  assert.ok(await evaluate(`document.body.innerText.includes('Fixture final answer')
    && !document.body.innerText.includes('Fixture progress') && !document.body.innerText.includes('Turn completed')`));
  assert.equal(await evaluate(`document.querySelectorAll('.tool-group .tool-item').length`), 0, 'thinking and tool calls start collapsed');
  await click('.turn-summary .tool-group-toggle');
  assert.ok(await evaluate(`document.body.innerText.includes('Fixture progress')`));
  await waitFor(`document.querySelectorAll('.tool-group .tool-item').length === 2`, 'expanded thinking and tool calls');
  assert.equal(await evaluate(`document.querySelectorAll('.tool-group .tool-item.thought').length`), 1);
  await waitFor(`document.querySelectorAll('.turn-summary').length >= 4`, 'tool completion');
  await click('.turn-summary .tool-group-toggle');
  await click('.sidebar-settings');
  for (const [lang, prefix] of [['zh', '已工作 |耗时不到 '], ['ja', '作業時間 '], ['ko', '작업 시간 '], ['en', 'Worked for ']]) {
    await evaluate(`(() => {
      const field = document.querySelector('.locale-select');
      field.value = '${lang}';
      field.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await waitFor(`/^(${prefix})/.test(document.querySelector('.turn-summary')?.textContent)`, 'localized duration ' + lang);
  }
  await click('.settings-back');
  await send('approval');
  await waitFor(`document.body.innerText.includes('Tool approval required')`, 'tool approval');
  await waitFor(`document.querySelector('.turn-activity')?.innerText === 'Needs approval'`, 'approval status');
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
  await waitFor(`document.querySelectorAll('.turn-summary').length >= 5`, 'approval completion');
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
    const png = Uint8Array.from(atob('${(await readFile(join(workspace, 'sample.png'))).toString('base64')}'), ch => ch.charCodeAt(0));
    files.items.add(new File([png], 'sample.png', { type: 'image/png' }));
    input.files = files.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await waitFor(`Boolean(document.querySelector('.attachment-chip'))`, 'attachment to send');
  await send('submitted message');
  await setDraft('new draft while sending');
  await waitFor(`document.body.innerText.includes('submitted message') && !document.querySelector('.attachment-chip')`, 'accepted send');
  // Thumbnails load only in view, including when an inspector narrows the chat column.
  await evaluate(`document.querySelector('.timeline-user .media-tile').scrollIntoView({ block: 'center' })`);
  await waitFor(`document.querySelector('.timeline-user .media-tile img')?.naturalWidth === 480`, 'user image');
  assert.ok(await evaluate(`(() => {
    const image = document.querySelector('.timeline-user .media-tile');
    const bubble = image.closest('.timeline-user').querySelector('.user-bubble');
    const tile = image.getBoundingClientRect();
    const text = bubble.getBoundingClientRect();
    return bubble.textContent === 'submitted message' && tile.bottom <= text.top
      && Math.abs(tile.right - text.right) < 1 && text.width < tile.width
      && Math.abs(tile.height - tile.width * 0.6) < 1;
  })()`), 'image and text should be separate, right-aligned and sized to content');
  assert.equal(await evaluate(`document.querySelector('textarea').value`), 'new draft while sending');
  await setDraft('');
  await delay(500);

  await send('thinking');
  await waitFor(`document.querySelector('.turn-activity')?.innerText === 'Thinking'`, 'thought status');
  await click('.send-btn');
  await waitFor(`!document.querySelector('.turn-activity') && document.body.innerText.includes('Task cancelled')`, 'cancel thinking');
  await send('wait');
  await waitFor(`document.querySelector('.send-btn')?.title === 'Stop task'`, 'running task');
  await waitFor(`document.querySelector('.turn-activity')?.innerText === 'Working'`, 'generic activity without thought events');
  assert.equal(await evaluate(`document.querySelectorAll('.send-btn').length`), 1);
  await click('.send-btn');
  await waitFor(`document.querySelector('.send-btn')?.title === 'Send'`, 'cancelled task');

  const pid = Number(await readFile(join(dataDir, 'fixture.pid'), 'utf8'));
  assert.ok(Number.isInteger(pid) && pid > 0);
  process.kill(pid, 'SIGKILL');
  await waitFor(`Boolean(document.querySelector('.tf-connection-pill.reconnecting, .tf-connection-pill.connecting'))`, 'disconnected status');
  await waitFor(`Boolean(document.querySelector('.tf-connection-pill.online'))`, 'core reconnection');
  const newPid = Number(await readFile(join(dataDir, 'fixture.pid'), 'utf8'));
  assert.notEqual(newPid, pid);
  await waitFor(`document.body.innerText.includes('desktop smoke') && document.body.innerText.includes('你好，完成。')`, 'restored conversation');
  // Exercise the same registration path that the native directory picker uses.
  const outside = join(scratch, '.另一个 project', 'workspace');
  await mkdir(outside, { recursive: true });
  await writeFile(join(outside, 'outside.txt'), 'outside the original root');
  const canonical = await realpath(outside);
  const original = await realpath(workspace);
  const submitFolder = async (directory) => {
    await evaluate(`(() => {
      const field = document.querySelector('.workspace-menu input');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, ${JSON.stringify(directory)});
      field.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await click('.workspace-menu form button');
  };
  await setDraft('work in other directory');
  await click('.workspace-trigger');
  await waitFor(`Boolean(document.querySelector('.workspace-menu:popover-open .workspace-browse'))`, 'workspace picker');
  await submitFolder(join(outside, 'outside.txt'));
  await waitFor(`!!document.querySelector('.workspace-menu [role=alert]')`, 'reject non-directory');
  assert.ok(await evaluate(`document.querySelector('.tf-context-pill').title.endsWith(${JSON.stringify(original)})`));
  await submitFolder(outside);
  await waitFor(`document.querySelector('.tf-context-pill').title.endsWith(${JSON.stringify(canonical)})
    && !document.querySelector('.workspace-menu:popover-open') && !document.querySelector('.composer-toolbar .static-pill')
    && document.querySelector('.inspector')?.innerText.includes('outside.txt')`, 'switch root and reset inspector');
  assert.equal(await evaluate(`document.querySelector('textarea').value`), 'work in other directory');
  await click('.workspace-trigger');
  assert.equal(await evaluate(`document.querySelectorAll('.workspace-choices button').length`), 2);
  await click('.workspace-choices button:first-child');
  await waitFor(`document.querySelector('.inspector')?.innerText.includes('smoke.txt')`, 'switch back to original folder');
  await click('.workspace-trigger');
  await click('.workspace-choices button:last-child');
  await waitFor(`!!document.querySelector('.model-pill') && document.querySelector('.tf-context-pill').title.endsWith(${JSON.stringify(canonical)})`, 'select saved workspace');
  await click('.send-btn');
  await waitFor(`document.body.innerText.includes('Worked for ') && document.querySelector('.tf-context-pill').title.endsWith(${JSON.stringify(canonical)})`, 'session in new directory');
  const inlineAgentSrc = await evaluate(`document.querySelector('.composer-toolbar .static-pill img')?.src`);
  if (inlineAgentSrc) {
    assert.equal(inlineAgentSrc, logos.OMP);
  } else {
    await click('.composer-plus-btn');
    await waitFor(`document.querySelector('.composer-menu-config-row img.agent-glyph')?.src === ${JSON.stringify(logos.OMP)}`, 'OMP icon in collapsed composer menu');
    await click('.composer-plus-btn');
  }
  await evaluate(`[...document.querySelectorAll('.session-row')].find(row => row.textContent.includes('skill:inspect')).click()`);
  await waitFor(`document.querySelector('.tf-context-pill').title.endsWith(${JSON.stringify(original)}) && document.body.innerText.includes('desktop smoke')`, 'original session retained its own workspace');
  console.log('Desktop smoke passed: arbitrary workspace selection, settings page, system fonts, quick theme switching, model and effort, agent filter, stop, approvals menu, skills, agent logos, OMP, toolbar alignment, Markdown, theme, code copy, file links, collapsed steps, sessions, approval, drafts and core recovery.');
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
