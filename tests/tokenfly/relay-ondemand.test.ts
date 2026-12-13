import assert from 'node:assert/strict';
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createAuthenticatedDevelopmentRelay } from '../../apps/relay/src/authenticated.ts';
import { loadSavedRelayCredentials } from '../../apps/tokenfly/src/config.ts';
import { parsePairingQrUri } from '../../packages/crypto/src/index.ts';
import { AuthenticatedRelayClient, RelayRoutingIdentity } from '../../packages/relay-client/src/client.ts';

const cli = fileURLToPath(new URL('../../apps/tokenfly/src/cli.ts', import.meta.url));
const execFileAsync = promisify(execFile);
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const cleanEnv = { ...process.env };
for (const key of Object.keys(cleanEnv)) if (key.startsWith('TOKENFLY_')) delete cleanEnv[key];

async function startCore(workspace: string, configPath: string, dataDir: string, extra: string[] = [], env: NodeJS.ProcessEnv = cleanEnv) {
  const child = spawn(process.execPath, [cli, 'start', '--config', configPath, '--data-dir', dataDir, '--workspace', workspace, '--port', '0', '--json-ready', '--no-interactive', ...extra], {
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (data: Buffer) => { stderr = (stderr + data.toString()).slice(-4000); });
  const lines = createInterface({ input: child.stdout });
  const ready = await new Promise<{ port: number; token: string }>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Core startup timed out: ${stderr}`)), 3_000);
    child.once('error', reject);
    child.once('exit', (code) => reject(new Error(`Core exited before ready (${code}): ${stderr}`)));
    lines.on('line', (line) => {
      try {
        const value = JSON.parse(line) as { event?: string; port: number; token: string };
        if (value.event === 'ready') { clearTimeout(timer); resolve(value); }
      } catch { /* Ignore unrelated output. */ }
    });
  }).catch((error: unknown) => {
    child.kill('SIGTERM');
    throw error;
  });
  const request = async (path: string, method = 'GET', body?: unknown) => {
    const response = await fetch(`http://127.0.0.1:${ready.port}${path}`, {
      method,
      headers: { authorization: `Bearer ${ready.token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, data: await response.json() as Record<string, any> };
  };
  return { child, request };
}

async function stopCore(child: ChildProcessWithoutNullStreams) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  child.kill('SIGTERM');
  await exited;
}

test('relay account login, one-scan enrollment ownership, saved credentials and CLI logout', async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), 'tokenfly-relay-account-'));
  const configPath = join(workspace, 'config.toml');
  const dataDir = join(workspace, 'data');
  await writeFile(configPath, '');
  const adminUser = 'test-admin@example.com';
  const adminPass = 'AdminFixturePassword123!';
  const aliceEmail = 'alice@example.com';
  const alicePass = 'AliceFixturePassword123!';
  const bobEmail = 'bob@example.com';
  const bobPass = 'BobFixturePassword123!';
  const relay = createAuthenticatedDevelopmentRelay({ adminToken: randomBytes(32).toString('hex'), adminAccount: { username: adminUser, password: adminPass } });
  relay.server.listen(0, '127.0.0.1');
  await once(relay.server, 'listening');
  const url = `http://127.0.0.1:${(relay.server.address() as AddressInfo).port}`;
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  t.after(async () => {
    if (core) await stopCore(core.child);
    await relay.close();
    await rm(workspace, { recursive: true, force: true });
  });

  const admin = await AuthenticatedRelayClient.login(url, adminUser, adminPass);
  for (const [username, password] of [[aliceEmail, alicePass], [bobEmail, bobPass]]) {
    const result = await fetch(`${url}/api/v1/admin/accounts`, {
      method: 'POST', headers: { authorization: `Bearer ${admin.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ username, password, role: 'user' }),
    });
    assert.equal(result.status, 201);
  }
  const alice = await AuthenticatedRelayClient.login(url, aliceEmail, alicePass);
  const bob = await AuthenticatedRelayClient.login(url, bobEmail, bobPass);
  core = await startCore(workspace, configPath, dataDir);
  assert.equal((await core.request('/api/relay/status')).data.enabled, false);
  const invalid = await core.request('/api/relay/connect', 'POST', { url, username: aliceEmail, password: 'wrong', save: true });
  assert.equal(invalid.status, 400);
  assert.equal((await core.request('/api/relay/status')).data.enabled, false);

  const connected = await core.request('/api/relay/connect', 'POST', { url, username: aliceEmail, password: alicePass, save: true });
  assert.equal(connected.status, 200);
  assert.equal(connected.data.enabled, true);
  assert.equal(JSON.stringify(connected.data).includes(alicePass), false);
  const credentialPath = join(dataDir, 'relay-credentials.enc');
  await assert.rejects(() => stat(join(dataDir, 'relay-credentials.json')), { code: 'ENOENT' });
  assert.equal((await stat(credentialPath)).mode & 0o777, 0o600);
  const rawEncrypted = await readFile(credentialPath, 'utf8');
  assert.equal(rawEncrypted.includes(alicePass), false);
  assert.equal(rawEncrypted.includes(aliceEmail), false);
  assert.equal(loadSavedRelayCredentials(dataDir)?.username, aliceEmail);
  await chmod(credentialPath, 0o644);
  assert.equal((await core.request('/api/relay/connect', 'POST', { url, username: aliceEmail, password: alicePass, save: true })).status, 200);
  assert.equal((await stat(credentialPath)).mode & 0o777, 0o600);

  const invite = await core.request('/api/pairing/invite', 'POST', {});
  assert.equal(invite.status, 200);
  const qr = parsePairingQrUri(invite.data.uri as string);
  assert.ok(qr.enrollmentToken);
  const phone = RelayRoutingIdentity.temporary();
  const phoneDeviceId = 'a'.repeat(32);
  await new AuthenticatedRelayClient(url, relay.relayId, phone).register(qr.enrollmentToken, 'Phone fixture', { deviceId: phoneDeviceId, deviceRole: 'client' });
  const aliceDevices = await (await fetch(`${url}/api/v1/account/endpoints`, { headers: { authorization: `Bearer ${alice.token}` } })).json() as {
    items: Array<{ id: string; label?: string; deviceId?: string; deviceRole?: string }>;
  };
  const phoneDevice = aliceDevices.items.find((item) => item.id === phone.endpointId);
  assert.equal(phoneDevice?.deviceId, phoneDeviceId);
  assert.equal(phoneDevice?.deviceRole, 'client');
  assert.equal(phoneDevice?.label, 'Phone fixture');
  const hostDevice = aliceDevices.items.find((item) => item.id !== phone.endpointId);
  assert.ok(hostDevice?.label);
  assert.match(hostDevice.deviceId ?? '', /^[0-9a-f]{32}$/);
  assert.equal(hostDevice.deviceRole, 'host');
  const revoke = (token: string) => fetch(`${url}/v1/endpoints/${phone.endpointId}/revoke`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: '{}' });
  assert.equal((await revoke(bob.token)).status, 403);
  assert.equal((await revoke(alice.token)).status, 200);

  assert.equal((await core.request('/api/relay/disconnect', 'POST', { clearCredentials: false })).data.enabled, false);
  assert.equal((await stat(credentialPath)).mode & 0o777, 0o600);
  await stopCore(core.child);
  core = await startCore(workspace, configPath, dataDir);
  let status = await core.request('/api/relay/status');
  for (let i = 0; i < 50 && !status.data.enabled; i++) { await delay(50); status = await core.request('/api/relay/status'); }
  assert.equal(status.data.enabled, true, 'saved credentials should reconnect after startup');
  assert.equal((await core.request('/api/relay/disconnect', 'POST', { clearCredentials: true })).data.hasSavedCredentials, false);
  await assert.rejects(() => stat(credentialPath), { code: 'ENOENT' });

  await stopCore(core.child);
  core = undefined;
  const options = ['--config', configPath, '--data-dir', dataDir, '--json'];
  const run = (...args: string[]) => execFileAsync(process.execPath, [cli, 'relay', ...args, ...options], { env: cleanEnv });
  assert.equal(JSON.parse((await run('status')).stdout).saved, false);
  const login = await run('login', url, '--username', aliceEmail, '--password', alicePass);
  assert.equal(login.stdout.includes(alicePass), false);
  assert.equal(JSON.parse((await run('status')).stdout).saved, true);
  assert.equal(JSON.parse((await run('logout')).stdout).cleared, true);
  assert.equal(JSON.parse((await run('status')).stdout).saved, false);
});

test('a slow auto-connect does not block local startup and a disconnect cancels it', async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), 'tokenfly-relay-slow-'));
  const configPath = join(workspace, 'config.toml');
  await writeFile(configPath, '');
  let held: ServerResponse | undefined;
  let registrationRequests = 0;
  const relay = createServer((request, response) => {
    if (request.url === '/api/v1/auth/login') held = response;
    else { registrationRequests++; response.writeHead(500).end(); }
  });
  relay.listen(0, '127.0.0.1');
  await once(relay, 'listening');
  const url = `http://127.0.0.1:${(relay.address() as AddressInfo).port}`;
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  t.after(async () => {
    held?.destroy();
    if (core) await stopCore(core.child);
    await new Promise<void>((resolve) => relay.close(() => resolve()));
    await rm(workspace, { recursive: true, force: true });
  });
  core = await startCore(workspace, configPath, join(workspace, 'data'), ['--relay', url, '--relay-username', 'alice', '--relay-password', 'fixture-password']);
  for (let i = 0; i < 50 && !held; i++) await delay(20);
  assert.ok(held, 'auto-connect should start in the background');
  assert.equal((await core.request('/api/relay/status')).data.enabled, false);
  const disconnected = once(held, 'close');
  assert.equal((await core.request('/api/relay/disconnect', 'POST', { clearCredentials: true })).data.enabled, false);
  await Promise.race([disconnected, delay(1_000).then(() => { throw new Error('Pending login was not aborted'); })]);
  assert.equal(registrationRequests, 0);
  assert.equal((await core.request('/api/relay/status')).data.enabled, false);
});

test('a relay URL and legacy admin token alone do not initiate a connection', async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), 'tokenfly-relay-offline-'));
  const configPath = join(workspace, 'config.toml');
  await writeFile(configPath, `[relay]\nadmin_token = "${'b'.repeat(64)}"\n`);
  let requests = 0;
  const relay = createServer((_request, response) => { requests++; response.writeHead(500).end(); });
  relay.listen(0, '127.0.0.1');
  await once(relay, 'listening');
  const url = `http://127.0.0.1:${(relay.address() as AddressInfo).port}`;
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  t.after(async () => {
    if (core) await stopCore(core.child);
    await new Promise<void>((resolve) => relay.close(() => resolve()));
    await rm(workspace, { recursive: true, force: true });
  });
  core = await startCore(workspace, configPath, join(workspace, 'data'), [
    '--relay', url, '--relay-id', 'a'.repeat(32), '--relay-admin-token', 'c'.repeat(64),
  ], { ...cleanEnv, TOKENFLY_RELAY_ADMIN_TOKEN: 'd'.repeat(64) });
  await delay(200);
  assert.equal(requests, 0);
  assert.equal((await core.request('/api/relay/status')).data.enabled, false);
});
