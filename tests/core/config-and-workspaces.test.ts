import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { RemoteRpcDispatcher } from '../../apps/tokenfly/src/relay-bridge.ts';
import { SessionManager } from '../../packages/core/src/sessions.ts';
import { parseRemoteRequest } from '../../packages/protocol/src/remote-rpc.ts';

test('supports registered multi-workspace selection and runtime model/thinking config options', async (t) => {
  const wsA = realpathSync(mkdtempSync(join(tmpdir(), 'tokenfly-wsa-')));
  const wsB = realpathSync(mkdtempSync(join(tmpdir(), 'tokenfly-wsb-')));
  const uploadsRoot = realpathSync(mkdtempSync(join(tmpdir(), 'tokenfly-uploads-')));
  const unregistered = realpathSync(mkdtempSync(join(tmpdir(), 'tokenfly-unreg-')));
  writeFileSync(join(wsA, 'a.txt'), 'from A');
  writeFileSync(join(wsB, 'b.txt'), 'from B');
  const fixture = fileURLToPath(new URL('../fixtures/fake-agent.mjs', import.meta.url));
  const manager = new SessionManager({
    workspace: wsA,
    workspaces: [wsB],
    uploadsDir: uploadsRoot,
    maxSessions: 3,
    commands: {
      codex: { command: process.execPath, args: [fixture] },
      pi: { command: process.execPath, args: [fixture] },
      omp: { command: process.execPath, args: [fixture] },
    },
  });
  t.after(() => {
    manager.close();
    rmSync(wsA, { recursive: true, force: true });
    rmSync(wsB, { recursive: true, force: true });
    rmSync(uploadsRoot, { recursive: true, force: true });
    rmSync(unregistered, { recursive: true, force: true });
  });

  const dispatcher = new RemoteRpcDispatcher(manager, 'a'.repeat(32));

  const call = async (method: string, params: Record<string, unknown> = {}) => {
    const raw = Buffer.from(JSON.stringify({ kind: 'request', requestId: 'req_01', method, params }), 'utf8');
    const req = parseRemoteRequest(raw);
    return dispatcher.dispatch(req);
  };

  const hello = await call('system.hello');
  assert.equal(hello.ok, true);
  assert.deepEqual((hello.result as { workspaces: string[] }).workspaces, [wsA, wsB]);
  assert.ok((hello.result as { agents: string[] }).agents.includes('pi'));

  const piOptions = await call('agents.options', { agent: 'pi', workspace: wsA });
  assert.equal(piOptions.ok, true);
  const pi = await call('sessions.create', { agent: 'pi', operationId: 'op_create_pi_01', workspace: wsA });
  assert.equal(pi.ok, true);
  assert.equal((pi.result as { session: { agent: string } }).session.agent, 'pi');

  assert.ok((hello.result as { agents: string[] }).agents.includes('omp'));
  assert.equal((await call('agents.options', { agent: 'omp', workspace: wsA })).ok, true);
  const omp = await call('sessions.create', { agent: 'omp', operationId: 'op_create_omp_01', workspace: wsA });
  assert.equal(omp.ok, true);
  assert.equal((omp.result as { session: { agent: string } }).session.agent, 'omp');

  const probed = await call('agents.options', { agent: 'codex', workspace: wsB });
  assert.equal(probed.ok, true);
  const options = (probed.result as { options: Array<{ id: string; currentValue: string }> }).options;
  assert.equal(options.find((o) => o.id === 'model')?.currentValue, 'model-a');
  assert.equal(options.find((o) => o.id === 'effort')?.currentValue, 'medium');

  // Unregistered workspace is rejected.
  const rejected = await call('sessions.create', {
    agent: 'codex',
    operationId: 'op_create_unreg_1',
    workspace: unregistered,
  });
  assert.equal(rejected.ok, false);
  assert.match(rejected.error?.message ?? '', /not registered/i);

  // Create session in wsB with initial model & thinking overrides.
  const created = await call('sessions.create', {
    agent: 'codex',
    operationId: 'op_create_wsb_1',
    workspace: wsB,
    config: { model: 'model-b', effort: 'high' },
  });
  assert.equal(created.ok, true);
  const session = (created.result as { session: { id: string; workspace: string; configOptions: Array<{ id: string; currentValue: string }> } }).session;
  assert.equal(session.workspace, wsB);
  assert.equal(session.configOptions.find((o) => o.id === 'model')?.currentValue, 'model-b');
  assert.equal(session.configOptions.find((o) => o.id === 'effort')?.currentValue, 'high');

  // Switch thinking effort mid-session.
  const updated = await call('sessions.setConfig', {
    sessionId: session.id,
    configId: 'effort',
    value: 'low',
  });
  assert.equal(updated.ok, true);
  const updatedSession = (updated.result as { session: { configOptions: Array<{ id: string; currentValue: string }> } }).session;
  assert.equal(updatedSession.configOptions.find((o) => o.id === 'effort')?.currentValue, 'low');

  // Browse files scoped to wsB vs unregistered.
  const fileB = await call('workspace.file', { workspace: wsB, path: 'b.txt' });
  assert.equal(fileB.ok, true);
  assert.equal((fileB.result as { content: string }).content, 'from B');
  const fileDenied = await call('workspace.file', { workspace: unregistered, path: 'x.txt' });
  assert.equal(fileDenied.ok, false);

  // Switch session permission modes: read_only blocks turns.prompt, auto_approve restores execution.
  assert.equal((updated.result as { session: { permissionMode: string } }).session.permissionMode, 'default');
  const readOnlyRes = await call('sessions.setPermission', { sessionId: session.id, mode: 'read_only' });
  assert.equal(readOnlyRes.ok, true);
  assert.equal((readOnlyRes.result as { session: { permissionMode: string } }).session.permissionMode, 'read_only');

  const blockedPrompt = await call('turns.prompt', {
    sessionId: session.id,
    operationId: 'op_readonly_blocked_1',
    text: 'should be rejected in read_only mode',
  });
  assert.equal(blockedPrompt.ok, false);
  assert.match(blockedPrompt.error?.message ?? '', /只读/);

  const autoRes = await call('sessions.setPermission', { sessionId: session.id, mode: 'auto_approve' });
  assert.equal(autoRes.ok, true);
  assert.equal((autoRes.result as { session: { permissionMode: string } }).session.permissionMode, 'auto_approve');

  const allowedPrompt = await call('turns.prompt', {
    sessionId: session.id,
    operationId: 'op_auto_allowed_1',
    text: 'now allowed',
  });
  assert.equal(allowedPrompt.ok, true);

  // Wait for turn to finish so next prompt with attachments can proceed cleanly.
  for (let i = 0; i < 40; i += 1) {
    const snap = await call('sessions.get', { sessionId: session.id });
    if ((snap.result as { session: { status: string } }).session.status === 'idle') break;
    await new Promise((r) => setTimeout(r, 25));
  }

  // Stage phone attachments (image + file) into uploadsDir/<sessionId> without polluting wsB.
  const pngBytes = Buffer.from('fake-png-binary');
  const docBytes = Buffer.from('hello from android upload');
  const attPrompt = await call('turns.prompt', {
    sessionId: session.id,
    operationId: 'op_attach_01',
    text: '请看这些附件',
    attachments: [
      { name: 'screen.png', mimeType: 'image/png', dataBase64: pngBytes.toString('base64') },
      { name: '../secret/note.txt', mimeType: 'text/plain', dataBase64: docBytes.toString('base64') },
    ],
  });
  assert.equal(attPrompt.ok, true);
  assert.equal(existsSync(join(wsB, '.tokenfly-uploads')), false);
  const sessionUploadsDir = join(uploadsRoot, session.id);
  assert.equal(existsSync(sessionUploadsDir), true);
  const uploadedFiles = readdirSync(sessionUploadsDir);
  assert.equal(uploadedFiles.length, 2);
  const pngUploaded = uploadedFiles.find((name) => name.endsWith('screen.png'));
  const txtUploaded = uploadedFiles.find((name) => name.endsWith('note.txt'));
  assert.ok(pngUploaded);
  assert.ok(txtUploaded);
  assert.deepEqual(readFileSync(join(sessionUploadsDir, pngUploaded)), pngBytes);
  assert.deepEqual(readFileSync(join(sessionUploadsDir, txtUploaded)), docBytes);

  const afterAttSnap = await call('sessions.get', { sessionId: session.id });
  const timeline = (afterAttSnap.result as { session: { timeline: Array<{ kind: string; text: string }> } }).session.timeline;
  const userAttMsg = [...timeline].reverse().find((m) => m.kind === 'user');
  assert.ok(userAttMsg);
  assert.match(userAttMsg.text, /请看这些附件/);
  assert.match(userAttMsg.text, /\[附件: screen\.png, note\.txt\]/);
});

test('probeAgentOptions expires cache and ignores stale live sessions; resume refreshes configOptions', async (t) => {
  const ws = realpathSync(mkdtempSync(join(tmpdir(), 'tokenfly-models-ws-')));
  const uploadsRoot = realpathSync(mkdtempSync(join(tmpdir(), 'tokenfly-models-uploads-')));
  const modelsFile = join(ws, 'models.json');
  const writeModels = (models: Array<{ value: string; name: string }>) => {
    writeFileSync(modelsFile, JSON.stringify(models), 'utf8');
  };
  writeModels([
    { value: 'magpie/imwork/gpt-6.1-terra', name: 'GPT-6.1 Terra' },
    { value: 'magpie/imwork/gpt-6.2-astra', name: 'GPT-6.2 Astra' },
  ]);

  let currentTime = 1_700_000_000_000;
  const fixture = fileURLToPath(new URL('../fixtures/fake-agent.mjs', import.meta.url));
  const manager = new SessionManager({
    workspace: ws,
    uploadsDir: uploadsRoot,
    maxSessions: 3,
    now: () => currentTime,
    commands: {
      opencode: { command: process.execPath, args: [fixture, 'support-load', `--models-file=${modelsFile}`] },
    },
  });
  t.after(() => {
    manager.close();
    rmSync(ws, { recursive: true, force: true });
    rmSync(uploadsRoot, { recursive: true, force: true });
  });

  // 1. Create a live session while only 6.1 and 6.2 exist.
  const oldSession = await manager.create('opencode', 'op_old_models_01', { workspace: ws });
  const initialModels = oldSession.configOptions?.find((o) => o.id === 'model')?.options.map((o) => o.value) ?? [];
  assert.deepEqual(initialModels, ['magpie/imwork/gpt-6.1-terra', 'magpie/imwork/gpt-6.2-astra']);

  // 2. Update external model catalog to include 6.3 while oldSession stays live.
  writeModels([
    { value: 'magpie/imwork/gpt-6.1-terra', name: 'GPT-6.1 Terra' },
    { value: 'magpie/imwork/gpt-6.2-astra', name: 'GPT-6.2 Astra' },
    { value: 'magpie/imwork/gpt-6.3-astra', name: 'GPT-6.3 Astra' },
  ]);

  // Within TTL, cached options are returned.
  const cachedOpts = await manager.probeAgentOptions('opencode', ws, false);
  assert.deepEqual(
    cachedOpts.find((o) => o.id === 'model')?.options.map((o) => o.value),
    ['magpie/imwork/gpt-6.1-terra', 'magpie/imwork/gpt-6.2-astra'],
  );

  // Force refresh bypasses both cache and the older live session.
  const forcedOpts = await manager.probeAgentOptions('opencode', ws, true);
  assert.deepEqual(
    forcedOpts.find((o) => o.id === 'model')?.options.map((o) => o.value),
    ['magpie/imwork/gpt-6.1-terra', 'magpie/imwork/gpt-6.2-astra', 'magpie/imwork/gpt-6.3-astra'],
  );

  // Update models again and advance clock past 60s TTL; normal probe should auto-refresh despite oldSession still being live.
  writeModels([
    { value: 'magpie/imwork/gpt-6.1-terra', name: 'GPT-6.1 Terra' },
    { value: 'magpie/imwork/gpt-6.2-astra', name: 'GPT-6.2 Astra' },
    { value: 'magpie/imwork/gpt-6.3-astra', name: 'GPT-6.3 Astra' },
    { value: 'magpie/imwork/gpt-6.4-nova', name: 'GPT-6.4 Nova' },
  ]);
  currentTime += 61_000;
  const expiredOpts = await manager.probeAgentOptions('opencode', ws, false);
  assert.deepEqual(
    expiredOpts.find((o) => o.id === 'model')?.options.map((o) => o.value),
    ['magpie/imwork/gpt-6.1-terra', 'magpie/imwork/gpt-6.2-astra', 'magpie/imwork/gpt-6.3-astra', 'magpie/imwork/gpt-6.4-nova'],
  );

  // 3. Close and resume oldSession: session/load should refresh its configOptions with the latest models.
  manager.closeSession(oldSession.id);
  const resumed = await manager.resume(oldSession.id);
  assert.deepEqual(
    resumed.configOptions?.find((o) => o.id === 'model')?.options.map((o) => o.value),
    ['magpie/imwork/gpt-6.1-terra', 'magpie/imwork/gpt-6.2-astra', 'magpie/imwork/gpt-6.3-astra', 'magpie/imwork/gpt-6.4-nova'],
  );
});
