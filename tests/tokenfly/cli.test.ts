import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  ClientE2eeSession,
  PairingManager,
  PairingStore,
  generateX25519KeyPair,
  loadOrCreateDaemonIdentity,
} from '../../packages/crypto/src/index.ts';

const cliPath = fileURLToPath(new URL('../../apps/tokenfly/src/cli.ts', import.meta.url));
const cleanEnv = { ...process.env };
for (const key of Object.keys(cleanEnv)) {
  if (key.startsWith('TOKENFLY_')) delete cleanEnv[key];
}

function cli(...args: string[]) {
  return spawnSync(process.execPath, [cliPath, ...args], { env: cleanEnv, encoding: 'utf8' });
}

test('clients list and revoke operate on the pairing store', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'tokenfly-cli-clients-'));
  const configPath = join(directory, 'config.toml');
  const clientId = randomBytes(16).toString('hex');
  try {
    await writeFile(configPath, '');
    const store = new PairingStore({ directory });
    try {
      const { qr } = store.createInvite({
        relayUrl: 'wss://relay.example.com',
        deviceId: randomBytes(16).toString('hex'),
        daemonPublicKey: randomBytes(32),
      });
      store.consumeInviteAndAuthorizeClient({
        inviteId: qr.inviteId,
        inviteSecret: qr.inviteSecret,
        clientId,
        clientName: 'Test phone',
        clientPublicKey: randomBytes(32),
      });
    } finally {
      store.close();
    }

    const options = ['--config', configPath, '--data-dir', directory, '--json'];
    const before = cli('clients', 'list', ...options);
    assert.equal(before.status, 0, before.stderr);
    assert.equal(JSON.parse(before.stdout).clients[0].clientId, clientId);
    assert.equal(JSON.parse(before.stdout).clients[0].revokedAt, null);

    const revoke = cli('clients', 'revoke', clientId, ...options);
    assert.equal(revoke.status, 0, revoke.stderr);
    const result = JSON.parse(revoke.stdout);
    assert.equal(result.revoked, true);
    assert.equal(result.revocationEpoch, 1);

    const after = cli('clients', 'list', ...options);
    assert.equal(after.status, 0, after.stderr);
    assert.notEqual(JSON.parse(after.stdout).clients[0].revokedAt, null);
    const missing = cli('clients', 'revoke', randomBytes(16).toString('hex'), ...options);
    assert.equal(missing.status, 1);
    assert.equal(JSON.parse(missing.stdout).revoked, false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('CLI revocation blocks existing encrypted sessions in another process', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'tokenfly-cli-revoke-'));
  const configPath = join(directory, 'config.toml');
  await writeFile(configPath, '');
  const store = new PairingStore({ directory });
  const daemon = loadOrCreateDaemonIdentity({ allowEphemeral: true });
  const manager = new PairingManager({ deviceId: daemon.deviceId, keyPair: daemon.keyPair, store });
  const keys = generateX25519KeyPair();
  const clientId = randomBytes(16).toString('hex');
  try {
    const { qr } = manager.createInvite({ relayUrl: 'wss://relay.example.com' });
    const client = new ClientE2eeSession({ mode: 'pairing', qr, clientKeyPair: keys, clientId, clientName: 'Test phone' });
    const pairingSession = manager.openSession('pairing');
    const step = client.receiveFrame(pairingSession.receiveFrame(client.start()).outgoing[0]);
    let pending = pairingSession.getPendingPairing();
    for (const frame of step.outgoing) pending = pairingSession.receiveFrame(frame).pendingPairing ?? pending;
    assert.ok(pending);
    for (const frame of pending.confirm().outgoing) client.receiveFrame(frame);

    const reconnectClient = new ClientE2eeSession({
      mode: 'reconnect', deviceId: daemon.deviceId,
      pinnedDaemonPublicKey: client.getDaemonPublicKey()!, clientKeyPair: keys,
    });
    const reconnectSession = manager.openSession('reconnect');
    const reconnectStep = reconnectClient.receiveFrame(reconnectSession.receiveFrame(reconnectClient.start()).outgoing[0]);
    for (const frame of reconnectSession.receiveFrame(reconnectStep.outgoing[0]).outgoing) reconnectClient.receiveFrame(frame);
    assert.equal(reconnectClient.getPhase(), 'authorized');

    const { qr: otherQr } = manager.createInvite({ relayUrl: 'wss://relay.example.com' });
    const otherClient = new ClientE2eeSession({
      mode: 'pairing', qr: otherQr, clientKeyPair: generateX25519KeyPair(),
      clientId: randomBytes(16).toString('hex'), clientName: 'Other phone',
    });
    const otherSession = manager.openSession('pairing');
    const otherStep = otherClient.receiveFrame(otherSession.receiveFrame(otherClient.start()).outgoing[0]);
    let otherPending = otherSession.getPendingPairing();
    for (const frame of otherStep.outgoing) otherPending = otherSession.receiveFrame(frame).pendingPairing ?? otherPending;
    assert.ok(otherPending);
    for (const frame of otherPending.confirm().outgoing) otherClient.receiveFrame(frame);

    const revoke = cli('clients', 'revoke', clientId, '--config', configPath, '--data-dir', directory, '--json');
    assert.equal(revoke.status, 0, revoke.stderr);
    assert.throws(() => pairingSession.sendBusinessMessage(Buffer.from('private event')), /revoked/i);
    const request = reconnectClient.sendBusinessMessage(Buffer.from('request'));
    assert.throws(() => reconnectSession.receiveFrame(request[0]), /revoked/i);
    assert.equal(pairingSession.getPhase(), 'closed');
    assert.equal(reconnectSession.getPhase(), 'closed');
    const otherRequest = otherClient.sendBusinessMessage(Buffer.from('still authorized'));
    assert.equal(otherSession.receiveFrame(otherRequest[0]).businessMessage?.toString(), 'still authorized');
    client.close();
    reconnectClient.close();
    otherClient.close();

    // Delete active remaining client & clear revoked entries via CLI
    const listBefore = cli('clients', 'list', '--config', configPath, '--data-dir', directory, '--json');
    assert.equal(listBefore.status, 0, listBefore.stderr);
    const remaining = (JSON.parse(listBefore.stdout) as { clients: Array<{ clientId: string; revokedAt: number | null }> }).clients;
    assert.equal(remaining.length, 2);

    const cleared = cli('clients', 'clear-revoked', '--config', configPath, '--data-dir', directory, '--json');
    assert.equal(cleared.status, 0, cleared.stderr);
    assert.equal((JSON.parse(cleared.stdout) as { deletedCount: number }).deletedCount, 1);

    const activeOne = remaining.find((c) => c.revokedAt === null)!;
    const deleted = cli('clients', 'delete', activeOne.clientId, '--config', configPath, '--data-dir', directory, '--json');
    assert.equal(deleted.status, 0, deleted.stderr);
    assert.equal((JSON.parse(deleted.stdout) as { deleted: boolean }).deleted, true);

    const listAfter = cli('clients', 'list', '--config', configPath, '--data-dir', directory, '--json');
    assert.equal((JSON.parse(listAfter.stdout) as { clients: unknown[] }).clients.length, 0);
  } finally {
    manager.close();
    store.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('CLI initializes a config and starts an authenticated local API', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'tokenfly-cli-start-'));
  const configPath = join(directory, 'config.toml');
  let child: ReturnType<typeof spawn> | undefined;
  try {
    const init = cli('init', '--config', configPath, '--workspace', directory, '--json');
    assert.equal(init.status, 0, init.stderr);
    assert.equal(JSON.parse(init.stdout).initialized, true);

    child = spawn(process.execPath, [cliPath, 'start', '--config', configPath, '--ephemeral', '--port', '0', '--json-ready', '--no-interactive'], {
      env: cleanEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const processHandle = child;
    let stdout = '';
    processHandle.stderr?.resume();
    const ready = await new Promise<{ event: string; port: number; token: string; workspace: string }>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('TokenFly startup timed out')), 15_000);
      processHandle.once('error', reject);
      processHandle.once('exit', (code) => reject(new Error(`TokenFly exited before ready: ${code}`)));
      processHandle.stdout?.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf8');
        const lineEnd = stdout.indexOf('\n');
        if (lineEnd >= 0) {
          clearTimeout(timer);
          try { resolve(JSON.parse(stdout.slice(0, lineEnd))); } catch { reject(new Error('Invalid ready event')); }
        }
      });
    });
    assert.equal(ready.event, 'ready');
    assert.ok(ready.port > 0 && ready.port < 65536);
    assert.match(ready.token, /^[0-9a-f]{64}$/);
    assert.equal(ready.workspace, await realpath(directory));
    const url = `http://127.0.0.1:${ready.port}/api/info`;
    assert.equal((await fetch(url)).status, 401);
    const authorized = await fetch(url, { headers: { authorization: `Bearer ${ready.token}` } });
    assert.equal(authorized.status, 200);
    assert.equal((await authorized.json() as { workspace: string }).workspace, await realpath(directory));
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) {
      const done = new Promise<void>((resolve) => child!.once('exit', () => resolve()));
      child.kill('SIGTERM');
      const timeout = setTimeout(() => child!.kill('SIGKILL'), 3_000);
      timeout.unref();
      await done;
      clearTimeout(timeout);
    }
    await rm(directory, { recursive: true, force: true });
  }
});
