import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { access, mkdtemp, mkdir, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAuthenticatedDevelopmentRelay } from '../../relay/src/authenticated.ts';
import { ClientE2eeSession, generateX25519KeyPair, parsePairingQrUri } from '../../../packages/crypto/src/index.ts';
import { AuthenticatedDevelopmentRelayClient, AuthenticatedRelayClient, RelayRoutingIdentity } from '../../../packages/relay-client/src/client.ts';
import { AcpClient } from '../../../packages/acp-client/src/client.ts';

if (process.platform !== 'darwin') throw new Error('This test requires macOS.');
const desktop = fileURLToPath(new URL('../', import.meta.url));
const fixtureAgent = fileURLToPath(new URL('../../../tests/fixtures/fake-agent.mjs', import.meta.url));
const version = JSON.parse(await readFile(join(desktop, 'package.json'), 'utf8')).version;
const dmg = resolve(process.argv[2] || join(desktop, 'dist', `TokenFly-${version}-${process.arch}.dmg`));
const scratch = await realpath(await mkdtemp(join(tmpdir(), 'tokenfly-installed-test-')));
const mount = join(scratch, 'volume');
const app = join(scratch, 'Applications', 'TokenFly.app');
const workspace = join(scratch, 'workspace');
const dataDir = join(scratch, 'data');
const binDir = join(scratch, 'test-bin');
const config = join(scratch, 'config.toml');
const coreDir = join(app, 'Contents', 'Resources', 'tokenfly-core');
const electronBin = join(app, 'Contents', 'MacOS', 'TokenFly');
const adminToken = randomBytes(32).toString('hex');
const adminUser = 'package-admin@example.com';
const adminPass = 'PackageAdminPassword123!';
const relayUser = 'package-user@example.com';
const relayPass = 'PackageUserPassword123!';
const storageKey = randomBytes(32).toString('base64');
const delay = (ms) => new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
const relay = createAuthenticatedDevelopmentRelay({ adminToken, adminAccount: { username: adminUser, password: adminPass } });
let mounted = false;
let appProcess;
let consoleProcess;
let corePid;
let debugSocket;
let pairSocket;
let pairSession;
let stderr = '';

try {
  await access(dmg);
  await mkdir(mount);
  await mkdir(workspace);
  await mkdir(dataDir);
  await mkdir(binDir);
  await mkdir(dirname(app));
  await writeFile(join(workspace, 'smoke.txt'), 'installed app workspace');

  execFileSync('/usr/bin/hdiutil', ['attach', '-nobrowse', '-readonly', '-quiet', '-mountpoint', mount, dmg]);
  mounted = true;
  execFileSync('/usr/bin/ditto', [join(mount, 'TokenFly.app'), app]);
  execFileSync('/usr/bin/hdiutil', ['detach', '-quiet', mount]);
  mounted = false;
  console.log('Mounted DMG and installed the app into an isolated directory.');

  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(TOKENFLY_|CODEX_|OPENCODE_|PI_|OPENAI_|ANTHROPIC_|GEMINI_|GOOGLE_GENERATIVE_AI_|OPENROUTER_|DEEPSEEK_|GROQ_|XAI_|MISTRAL_|COHERE_|OLLAMA_|AZURE_|AWS_|VERTEX_|NODE_OPTIONS$|ELECTRON_RUN_AS_NODE$)/i.test(key)) delete env[key];
  }
  env.PATH = [binDir, '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':');
  for (const directory of env.PATH.split(':')) {
    try { await access(join(directory, 'node')); throw new Error(`Unexpected node executable in test PATH: ${directory}`); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  env.TOKENFLY_CONFIG = config;
  env.TOKENFLY_DATA_DIR = dataDir;
  env.TOKENFLY_STORAGE_KEY = storageKey;
  await writeFile(join(binDir, 'opencode'), `#!/bin/sh\nexec env ELECTRON_RUN_AS_NODE=1 ${JSON.stringify(electronBin)} ${JSON.stringify(fixtureAgent)} "$@"\n`, { mode: 0o755 });
  await writeFile(join(binDir, 'codex'), '#!/bin/sh\nprintf invoked > "$CODEX_PROBE_MARKER"\nexit 19\n', { mode: 0o755 });
  const runAsNodeEnv = { ...env, ELECTRON_RUN_AS_NODE: '1' };

  const nodeVersion = execFileSync(electronBin, ['--version'], { cwd: scratch, env: runAsNodeEnv, encoding: 'utf8' }).trim();
  assert.ok(Number(nodeVersion.slice(1).split('.')[0]) >= 24, `Expected Electron built-in Node >= 24, got ${nodeVersion}`);
  await assert.rejects(access(join(coreDir, 'bin', 'node')), 'standalone bin/node should not be bundled');
  await assert.rejects(access(join(coreDir, 'node_modules', '@openai', 'codex')), 'bundled @openai/codex should be excluded');
  await assert.rejects(access(join(coreDir, 'node_modules', '@anthropic-ai', `claude-agent-sdk-darwin-${process.arch}`)), 'bundled Claude Code native binary should be excluded');
  const moduleRoot = await realpath(join(coreDir, 'node_modules'));
  const checkLinks = async (directory) => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await checkLinks(path);
      else if (entry.isSymbolicLink()) {
        const target = await realpath(path);
        assert.ok(target.startsWith(`${moduleRoot}${sep}`), `Dependency link escapes the installed package: ${path}`);
      }
    }
  };
  await checkLinks(moduleRoot);
  for (const path of ['docs/codemode.md', 'docs/providers.md', 'examples', 'README.md', 'CHANGELOG.md']) {
    await access(join(coreDir, 'node_modules', '@earendil-works', 'pi-coding-agent', path));
  }
  await access(join(coreDir, 'node_modules', 'yaml', 'dist', 'doc', 'directives.js'));
  const coreProbe = `
    import { fileURLToPath } from 'node:url';
    import { existsSync } from 'node:fs';
    for (const name of ['ws', 'qrcode', 'sharp', '@agentclientprotocol/sdk', '@agentclientprotocol/claude-agent-acp', '@agentclientprotocol/codex-acp', '@anthropic-ai/claude-agent-sdk', '@noble/ciphers/chacha.js', '@openma/pi-acp', '@earendil-works/pi-coding-agent', 'node-datachannel']) {
      if (!fileURLToPath(import.meta.resolve(name)).startsWith(process.cwd() + '/node_modules/')) throw new Error(name + ' resolved outside the bundle');
    }
    if (!existsSync(fileURLToPath(new URL('./index.js', import.meta.resolve('@agentclientprotocol/claude-agent-acp'))))) throw new Error('Claude ACP executable missing');
    if (!existsSync(fileURLToPath(new URL('./bin.js', import.meta.resolve('@openma/pi-acp'))))) throw new Error('Pi ACP executable missing');
    const { default: sharp } = await import('sharp');
    const preview = await sharp({ create: { width: 16, height: 8, channels: 3, background: '#3a83f7' } }).webp().toBuffer();
    if ((await sharp(preview).metadata()).format !== 'webp') throw new Error('WebP previews unavailable');
    const rtc = await import('node-datachannel');
    const peer = new rtc.default.PeerConnection('packaged-test', { iceServers: [] });
    peer.close(); rtc.default.cleanup();
  `;
  execFileSync(electronBin, ['--input-type=module', '-e', coreProbe], { cwd: coreDir, env: runAsNodeEnv });
  const piVersion = execFileSync(electronBin, [join(coreDir, 'node_modules', '@openma', 'pi-acp', 'dist', 'bin.js'), '--version'], { cwd: scratch, env: runAsNodeEnv, encoding: 'utf8' });
  assert.match(piVersion, /pi-acp/);
  const piHome = join(scratch, 'pi-agent');
  await mkdir(piHome);
  const piClient = new AcpClient({
    command: electronBin,
    args: [join(coreDir, 'node_modules', '@openma', 'pi-acp', 'dist', 'bin.js'), '--pi-package-dir', join(coreDir, 'node_modules', '@earendil-works', 'pi-coding-agent')],
    cwd: workspace,
    env: { ...runAsNodeEnv, HOME: scratch, PI_CODING_AGENT_DIR: piHome, PI_SKIP_VERSION_CHECK: '1', ANTHROPIC_API_KEY: 'tokenfly-fixture-key' },
  });
  try {
    const initialized = await piClient.initialize();
    assert.equal(initialized.protocolVersion, 1);
    const piSession = await piClient.request('session/new', { cwd: workspace, mcpServers: [] }, 20_000);
    assert.ok(piSession.sessionId, 'packaged Pi must create an ACP session');
  } finally {
    piClient.close();
  }
  const codexProbe = `
    import { existsSync } from 'node:fs';
    import { SessionManager } from './packages/core/src/sessions.ts';
    const manager = new SessionManager({ workspace: process.env.TEST_WORKSPACE, env: process.env });
    try {
      try { await manager.probeAgentOptions('codex', process.env.TEST_WORKSPACE, true); } catch { /* The fixture intentionally exits. */ }
      if (!existsSync(process.env.CODEX_PROBE_MARKER)) throw new Error('The system Codex fixture was not invoked');
    } finally { manager.close(); }
  `;
  execFileSync(electronBin, ['--input-type=module', '-e', codexProbe], {
    cwd: coreDir,
    env: { ...runAsNodeEnv, HOME: scratch, TEST_WORKSPACE: workspace, CODEX_PROBE_MARKER: join(scratch, 'codex-probe') },
  });
  console.log(`Electron built-in Node ${nodeVersion}, native WebRTC, Pi and system Codex discovery work without bundled Node or Codex.`);

  relay.server.listen(0, '127.0.0.1');
  await once(relay.server, 'listening');
  const relayUrl = `http://127.0.0.1:${relay.server.address().port}`;
  const admin = await AuthenticatedRelayClient.login(relayUrl, adminUser, adminPass);
  const createdAccount = await fetch(`${relayUrl}/api/v1/admin/accounts`, {
    method: 'POST', headers: { authorization: `Bearer ${admin.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ username: relayUser, password: relayPass, role: 'user' }),
  });
  assert.equal(createdAccount.status, 201);
  await writeFile(config, `workspace = ${JSON.stringify(workspace)}\n`, { mode: 0o600 });

  const reservePort = () => new Promise((resolvePort, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolvePort(port));
    });
  });
  const launchAndConnect = async (launchEnv, userDataDir) => {
    const port = await reservePort();
    const proc = spawn(join(app, 'Contents', 'MacOS', 'TokenFly'), [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${userDataDir}`,
    ], { cwd: scratch, env: launchEnv, stdio: ['ignore', 'ignore', 'pipe'] });
    proc.stderr.on('data', (buffer) => { stderr = (stderr + String(buffer)).slice(-4000); });
    let pageTarget;
    for (let attempt = 0; attempt < 160 && !pageTarget; attempt++) {
      try {
        const response = await fetch(`http://127.0.0.1:${port}/json/list`);
        pageTarget = (await response.json()).find((item) => item.type === 'page');
      } catch { /* The app is starting. */ }
      if (proc.exitCode !== null) throw new Error(`Installed app exited during startup: ${stderr}`);
      if (!pageTarget) await delay(250);
    }
    assert.ok(pageTarget, `Installed app did not open a window: ${stderr}`);
    const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
    await new Promise((resolveOpen, reject) => {
      ws.addEventListener('open', resolveOpen, { once: true });
      ws.addEventListener('error', reject, { once: true });
    });
    let reqId = 0;
    const reqPending = new Map();
    ws.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data));
      const request = reqPending.get(message.id);
      if (!request) return;
      reqPending.delete(message.id);
      if (message.error) request.reject(new Error(message.error.message));
      else request.resolve(message.result);
    });
    const evalExpr = async (expression) => {
      const result = await new Promise((resolveEval, reject) => {
        const id = ++reqId;
        reqPending.set(id, { resolve: resolveEval, reject });
        ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } }));
      });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
      return result.result.value;
    };
    const waitExpr = async (expression, label) => {
      const deadline = Date.now() + 20_000;
      while (Date.now() < deadline) {
        if (await evalExpr(expression)) return;
        await delay(100);
      }
      throw new Error(`Timed out waiting for ${label}: ${await evalExpr('document.body.innerText')}\n${stderr}`);
    };
    return { proc, ws, evaluate: evalExpr, waitFor: waitExpr };
  };

  let evaluate;
  let waitFor;
  ({ proc: appProcess, ws: debugSocket, evaluate, waitFor } = await launchAndConnect(env, join(scratch, 'electron')));
  const click = async (text) => {
    const found = await evaluate(`(() => { const button = [...document.querySelectorAll('button')].find((item) => item.textContent.trim() === ${JSON.stringify(text)}); if (!button) return false; button.click(); return true; })()`);
    assert.ok(found, `Button not found: ${text}`);
  };

  await waitFor(`document.querySelector('.tf-context-pill')?.textContent?.includes('workspace')`, 'installed core startup');
  await evaluate(`document.querySelector('.sidebar-settings').click()`);
  await waitFor(`Boolean(document.querySelector('.settings-page .locale-select'))`, 'settings');
  await evaluate(`(() => { const select = document.querySelector('.locale-select'); select.value = 'en'; select.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await waitFor(`Boolean(document.querySelector('button[title="Send"]'))`, 'English locale');
  await evaluate(`document.querySelector('.settings-back').click()`);
  let connection = await evaluate('window.tokenflyDesktop.getCoreConnection()');
  assert.equal(connection.workspace, workspace);
  const pidForPort = (port) => {
    const pid = Number(execFileSync('/usr/sbin/lsof', ['-ti', `TCP:${port}`, '-sTCP:LISTEN'], { encoding: 'utf8' }).trim());
    assert.ok(Number.isInteger(pid) && pid > 0);
    const command = execFileSync('/bin/ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' });
    assert.ok(command.includes(electronBin), 'core must run using Electron built-in Node runtime');
    return pid;
  };
  corePid = pidForPort(connection.port);

  await evaluate(`document.querySelector('button[title="Code Review"]').click()`);
  await click('Files');
  await waitFor(`[...document.querySelectorAll('.inspector button')].some((item) => item.textContent.trim() === 'smoke.txt')`, 'workspace file');
  await click('smoke.txt');
  await waitFor(`document.querySelector('.inspector pre')?.textContent.includes('installed app workspace')`, 'file preview');
  await evaluate(`(() => {
    const select = [...document.querySelectorAll('select')].find((item) => [...item.options].some((option) => option.value === 'opencode'));
    select.value = 'opencode'; select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await evaluate(`(() => {
    const input = document.querySelector('textarea');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, 'packaged session');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await delay(100);
  await evaluate(`document.querySelector('button[title="Send"]').click()`);
  await waitFor(`document.body.innerText.includes('packaged session') && document.body.innerText.includes('你好，完成。')`, 'session and fake agent response');
  console.log('Installed app started its bundled core, browsed files and ran an isolated agent session.');

  await evaluate(`document.querySelector('.pairing-shortcut').click()`);
  await waitFor(`Boolean(document.querySelector('.relay-login-form'))`, 'disconnected relay form');
  await evaluate(`(() => {
    const inputs = document.querySelectorAll('.relay-login-form input.relay-input');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    [${JSON.stringify(relayUrl)}, ${JSON.stringify(relayUser)}, ${JSON.stringify(relayPass)}].forEach((value, index) => {
      setter.call(inputs[index], value); inputs[index].dispatchEvent(new Event('input', { bubbles: true }));
    });
    const remember = document.querySelector('.relay-login-form input[type=checkbox]');
    if (!remember.checked) remember.click();
  })()`);
  await click('Connect & Generate QR');
  await waitFor(`Boolean(document.querySelector('.modal-card img[alt="Pairing QR"]'))`, 'pairing QR');
  assert.equal((await stat(join(dataDir, 'relay-credentials.enc'))).mode & 0o777, 0o600);
  const api = async (path, options = {}) => {
    const response = await fetch(`http://127.0.0.1:${connection.port}${path}`, {
      ...options,
      headers: { Authorization: `Bearer ${connection.token}`, ...(options.body ? { 'Content-Type': 'application/json' } : {}) },
    });
    assert.ok(response.ok, `Local API ${path}: HTTP ${response.status}`);
    return response.json();
  };
  const invite = await api('/api/pairing/invite', { method: 'POST', body: '{}' });
  const qr = parsePairingQrUri(invite.uri);
  assert.ok(qr.enrollmentToken);
  const routing = RelayRoutingIdentity.temporary();
  const client = new AuthenticatedDevelopmentRelayClient(relayUrl, relay.relayId, routing);
  await client.register(qr.enrollmentToken);
  pairSession = new ClientE2eeSession({ mode: 'pairing', qr, clientKeyPair: generateX25519KeyPair(), clientId: randomBytes(16).toString('hex'), clientName: 'Packaged app test', routingEndpointId: routing.endpointId });
  pairSocket = await client.connect(qr.roomId, 'b');
  const requestId = randomUUID();
  const remoteResult = await new Promise((resolveResult, reject) => {
    let peerOnline = false;
    let started = false;
    let requested = false;
    const timer = setTimeout(() => reject(new Error(
      `Timed out during encrypted pairing or session sync (peerOnline=${peerOnline}, started=${started}, requested=${requested}, phase=${pairSession.getPhase()}, socket=${pairSocket.readyState})\n${stderr}`,
    )), 10_000);
    const start = () => { if (!started && peerOnline && pairSocket.readyState === 1) { started = true; pairSocket.send(pairSession.start(), { binary: true }); } };
    pairSocket.on('open', start);
    pairSocket.on('error', (error) => { clearTimeout(timer); reject(error); });
    pairSocket.on('message', (data, isBinary) => {
      try {
        if (!isBinary) {
          const message = JSON.parse(String(data));
          if (message.type === 'peer-online') { peerOnline = true; start(); }
          if (message.type === 'peer-unavailable') throw new Error('Pairing peer unavailable');
          return;
        }
        const result = pairSession.receiveFrame(Buffer.isBuffer(data) ? data : Buffer.from(data));
        for (const frame of result.outgoing) pairSocket.send(frame, { binary: true });
        if (result.authorized && !requested) {
          requested = true;
          const request = Buffer.from(JSON.stringify({ kind: 'request', requestId, method: 'sessions.list', params: {} }));
          for (const frame of pairSession.sendBusinessMessage(request)) pairSocket.send(frame, { binary: true });
        }
        if (result.businessMessage) {
          const message = JSON.parse(result.businessMessage.toString('utf8'));
          if (message.requestId === requestId) { clearTimeout(timer); resolveResult(message); }
        }
      } catch (error) { clearTimeout(timer); reject(error); }
    });
  });
  assert.equal(remoteResult.ok, true);
  assert.ok(remoteResult.result.sessions.some((session) => session.title.includes('packaged session')));
  assert.ok((await api('/api/clients')).clients.some((item) => item.clientName === 'Packaged app test'));
  const user = await AuthenticatedRelayClient.login(relayUrl, relayUser, relayPass);
  const owned = await (await fetch(`${relayUrl}/api/v1/account/endpoints`, { headers: { authorization: `Bearer ${user.token}` } })).json();
  assert.ok(owned.items.some((item) => item.id === routing.endpointId));
  pairSocket.close();
  pairSocket = undefined;
  pairSession.close();
  pairSession = undefined;
  console.log('Installed app generated a QR code and completed automatic encrypted pairing and session sync.');

  await evaluate(`document.querySelector('.modal-backdrop').click()`);
  await delay(500);
  process.kill(corePid, 'SIGKILL');
  corePid = undefined;
  await waitFor(`Boolean(document.querySelector('.tf-connection-pill.reconnecting, .tf-connection-pill.connecting'))`, 'disconnected status');
  await waitFor(`Boolean(document.querySelector('.tf-connection-pill.online'))`, 'core restart');
  connection = await evaluate('window.tokenflyDesktop.getCoreConnection()');
  corePid = pidForPort(connection.port);
  await waitFor(`document.body.innerText.includes('packaged session') && document.body.innerText.includes('你好，完成。')`, 'restored session');
  let status = await api('/api/relay/status');
  for (let i = 0; i < 100 && !status.enabled; i++) { await delay(50); status = await api('/api/relay/status'); }
  assert.equal(status.enabled, true, 'saved account should reconnect after core restart');
  console.log('Installed app restarted the bundled core and restored the saved conversation.');

  // Open the relay console in a dedicated Electron window via ELECTRON_RENDERER_URL
  // so mainWindow's external will-navigate guard stays enforced for the desktop UI.
  debugSocket.close();
  debugSocket = undefined;
  ({ proc: consoleProcess, ws: debugSocket, evaluate, waitFor } = await launchAndConnect(
    { ...env, ELECTRON_RENDERER_URL: relayUrl },
    join(scratch, 'electron-console'),
  ));
  await waitFor(`document.readyState === 'complete' && Boolean(document.querySelector('#login-form'))`, 'relay console');
  await evaluate(`(() => {
    document.querySelector('#login-username').value = ${JSON.stringify(adminUser)};
    document.querySelector('#login-password').value = ${JSON.stringify(adminPass)};
    document.querySelector('#login-form').requestSubmit();
  })()`);
  await waitFor(`!document.querySelector('#console-view').classList.contains('hidden') && Number(document.querySelector('#kpi-accounts').textContent) >= 2`, 'relay console login and statistics');
  assert.equal(await evaluate(`document.querySelector('#relay-id-text').textContent`), relay.relayId);
  await evaluate(`document.querySelector('[data-tab="ice-config"]').click()`);
  await evaluate(`(() => {
    document.querySelector('#ice-stun-urls').value = ${JSON.stringify('stun:one.example.test:3478\nstun:two.example.test:3478')};
    document.querySelector('#ice-default-stun').checked = false;
    const mode = document.querySelector('#ice-turn-mode');
    mode.value = 'coturn_hmac'; mode.dispatchEvent(new Event('change', { bubbles: true }));
    document.querySelector('#ice-turn-urls').value = 'turn:turn.example.test:3478?transport=udp';
    document.querySelector('#ice-turn-secret').value = 'fixture-coturn-secret';
    document.querySelector('#ice-config-form').requestSubmit();
  })()`);
  await waitFor(`document.querySelector('#toast').textContent.includes('ICE / TURN 配置已保存')`, 'ICE configuration save');
  const iceConfig = await (await fetch(`${relayUrl}/api/v1/admin/ice-config`, { headers: { authorization: `Bearer ${admin.token}` } })).json();
  assert.deepEqual(iceConfig.config.stunUrls, ['stun:one.example.test:3478', 'stun:two.example.test:3478']);
  assert.equal(iceConfig.config.enableDefaultStun, false);
  assert.equal(iceConfig.config.turn.mode, 'coturn_hmac');
  assert.equal(iceConfig.config.turn.hasSharedSecret, true);
  assert.ok(!JSON.stringify(iceConfig).includes('fixture-coturn-secret'));
  const verifyConsoleTheme = async () => {
    const dark = await evaluate(`document.documentElement.dataset.theme === 'dark'`);
    const icon = dark ? '/favicon.svg?theme=dark' : '/favicon.svg';
    await waitFor(`document.querySelector('.brand-mark img').getAttribute('src') === '${icon}' && document.querySelector('.brand-mark img').naturalWidth > 0`, 'theme icon');
    assert.equal(await evaluate(`getComputedStyle(document.body).backgroundColor`), dark ? 'rgb(24, 24, 24)' : 'rgb(255, 255, 255)');
    assert.equal(await evaluate(`getComputedStyle(document.body).getPropertyValue('--accent').trim()`), '#3a83f7');
    const svg = await (await fetch(relayUrl + icon)).text();
    assert.ok(svg.includes(dark ? '#ad7bf9' : '#924ff7'));
  };
  await verifyConsoleTheme();
  const initialTheme = await evaluate(`document.documentElement.dataset.theme`);
  await evaluate(`document.querySelector('#theme-toggle').click()`);
  assert.notEqual(await evaluate(`document.documentElement.dataset.theme`), initialTheme);
  await verifyConsoleTheme();
  await evaluate(`Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text) => { window.__copiedFixture = text; } } })`);
  await evaluate(`document.querySelector('#copy-url-btn').click()`);
  await waitFor(`window.__copiedFixture === ${JSON.stringify(relayUrl)}`, 'relay URL copy');
  await evaluate(`document.querySelector('[data-tab="accounts"]').click()`);
  await waitFor(`document.querySelector('#accounts-body').innerText.includes(${JSON.stringify(relayUser)})`, 'account list');
  await evaluate(`(() => { const input = document.querySelector('#account-search'); input.value = ${JSON.stringify(relayUser)}; input.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  assert.equal(await evaluate(`document.querySelector('#accounts-body').innerText.includes(${JSON.stringify(adminUser)})`), false);
  await evaluate(`(() => {
    const input = document.querySelector('#account-search'); input.value = ''; input.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('#new-username').value = 'ui-fixture@example.com';
    document.querySelector('#gen-password-btn').click();
  })()`);
  assert.ok(await evaluate(`document.querySelector('#new-password').value.length >= 12`));
  await evaluate(`document.querySelector('#create-account-form').requestSubmit()`);
  await waitFor(`document.querySelector('#created-account-banner').innerText.includes('ui-fixture')`, 'console account creation');
  await evaluate(`document.querySelector('#created-account-banner button').click()`);
  await waitFor(`window.__copiedFixture.includes('ui-fixture') && window.__copiedFixture.includes('Password:')`, 'copy account connection details');
  await waitFor(`document.querySelector('#accounts-body').innerText.includes('ui-fixture')`, 'new account list');
  await evaluate(`(() => { const row = [...document.querySelectorAll('#accounts-body tr')].find((item) => item.innerText.includes('ui-fixture')); [...row.querySelectorAll('button')].find((button) => button.textContent === '重置密码').click(); })()`);
  await waitFor(`!document.querySelector('#reset-modal').classList.contains('hidden') && document.querySelector('#reset-password-input').value.length >= 12`, 'reset password dialog');
  const resetPassword = await evaluate(`document.querySelector('#reset-password-input').value`);
  await evaluate(`document.querySelector('#reset-password-form').requestSubmit()`);
  await waitFor(`document.querySelector('#reset-modal').classList.contains('hidden')`, 'reset account password');
  assert.equal((await AuthenticatedRelayClient.login(relayUrl, 'ui-fixture@example.com', resetPassword)).account.username, 'ui-fixture@example.com');
  await evaluate(`document.querySelector('[data-tab="all-devices"]').click()`);
  await evaluate(`(() => { const input = document.querySelector('#all-device-search'); input.value = ${JSON.stringify(relayUser)}; input.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await waitFor(`document.querySelector('#all-endpoints-body').innerText.includes(${JSON.stringify(relayUser)})`, 'device search');
  await evaluate(`document.querySelector('[data-tab="security"]').click()`);
  await evaluate(`(() => {
    document.querySelector('#cur-password').value = ${JSON.stringify(adminPass)};
    document.querySelector('#next-password').value = 'ChangedAdminPassword123!';
    document.querySelector('#confirm-password').value = 'ChangedAdminPassword123!';
    document.querySelector('#change-password-form').requestSubmit();
  })()`);
  await waitFor(`!document.querySelector('#login-view').classList.contains('hidden')`, 'self-service password change');
  console.log('Relay console login, theme, copying, metrics, account and device search, account creation and password changes passed.');
} finally {
  pairSocket?.close();
  pairSession?.close();
  debugSocket?.close();
  if (corePid) { try { process.kill(corePid, 'SIGTERM'); } catch { /* already stopped */ } }
  if (consoleProcess && consoleProcess.exitCode === null) consoleProcess.kill();
  if (appProcess && appProcess.exitCode === null) appProcess.kill();
  await delay(500);
  if (mounted) { try { execFileSync('/usr/bin/hdiutil', ['detach', '-quiet', mount]); } catch { /* report through hdiutil */ } }
  await relay.close();
  await rm(scratch, { recursive: true, force: true });
}
