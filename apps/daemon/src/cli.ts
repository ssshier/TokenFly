import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { SessionManager } from '../../../packages/core/src/sessions.ts';
import {
  PairingManager,
  PairingStore,
  encodeCompactPairingQrUri,
  loadOrCreateDaemonIdentity,
} from '../../../packages/crypto/src/index.ts';
import { AuthenticatedRelayClient } from '../../../packages/relay-client/src/client.ts';
import { EncryptedStore, parseStorageKey } from '../../../packages/storage/src/encrypted-store.ts';
import { DaemonRelayBridge, loadOrCreateRoutingIdentity } from './relay-bridge.ts';
import { renderTerminalQr, savePairingQrPng } from './qr-terminal.ts';
import { createDevServer } from './server.ts';
import { cleanupWebRtc, mintIceServers, parseIceEnv, parseIceServers } from '../../../packages/transport/src/webrtc.ts';

function argument(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function argumentsList(name: string): string[] {
  const results: string[] = [];
  for (let i = 0; i < process.argv.length - 1; i++) {
    if (process.argv[i] === name) results.push(process.argv[i + 1]);
  }
  return results;
}

const primaryWorkspace = argument('--workspace');
const extraWorkspaces = [
  ...argumentsList('--workspace').slice(1),
  ...(argument('--workspaces')?.split(',').map((s) => s.trim()).filter(Boolean) ?? []),
];
const dataDir = argument('--data-dir');
const port = Number(argument('--port') ?? '8787');
const maxSessionsArg = argument('--max-sessions');
const maxSessions = maxSessionsArg ? Number(maxSessionsArg) : 8;
const relayUrl = argument('--relay');
const publicRelayUrl = argument('--public-relay');
const relayId = argument('--relay-id');
const relayAdminToken = argument('--relay-admin-token') ?? process.env.TOKENFLY_RELAY_ADMIN_TOKEN;
const iceServersRaw = argument('--ice-servers') ?? process.env.TOKENFLY_ICE_SERVERS;

if (!primaryWorkspace || !Number.isInteger(port) || port < 1 || port > 65535 || !Number.isInteger(maxSessions) || maxSessions < 1 || maxSessions > 32) {
  console.error(
    'Usage: npm run daemon -- --workspace /absolute/path [--workspaces /p1,/p2] [--port 8787] [--max-sessions 8] [--data-dir /absolute/path] [--relay http://127.0.0.1:8789 --relay-id <32hex> [--relay-admin-token <64hex>]]',
  );
  process.exit(2);
}
if ((relayUrl && !relayId) || (!relayUrl && relayId)) {
  console.error('--relay and --relay-id must be provided together');
  process.exit(2);
}

let store: EncryptedStore | undefined;
let masterKey: Buffer | undefined;
if (dataDir) {
  masterKey = parseStorageKey(process.env.TOKENFLY_STORAGE_KEY ?? '');
  store = new EncryptedStore(dataDir, masterKey);
}

const token = randomBytes(32).toString('hex');
const manager = new SessionManager({ workspace: primaryWorkspace, workspaces: extraWorkspaces, maxSessions, autoParkIdle: true, store });
const server = createDevServer(manager, token);

let pairingStore: PairingStore | undefined;
let pairingManager: PairingManager | undefined;
let relayBridge: DaemonRelayBridge | undefined;

if (relayUrl && relayId) {
  const daemonIdentity = loadOrCreateDaemonIdentity({
    directory: dataDir,
    masterKey,
    allowEphemeral: !dataDir,
  });
  const routingIdentity = loadOrCreateRoutingIdentity({
    directory: dataDir,
    masterKey,
    allowEphemeral: !dataDir,
  });
  masterKey?.fill(0);
  masterKey = undefined;

  pairingStore = new PairingStore({ directory: dataDir });
  pairingManager = new PairingManager({
    deviceId: daemonIdentity.deviceId,
    keyPair: daemonIdentity.keyPair,
    store: pairingStore,
  });
  daemonIdentity.keyPair.secretKey.fill(0);

  const relayClient = new AuthenticatedRelayClient(relayUrl, relayId, routingIdentity);
  if (relayAdminToken) {
    await relayClient.register(relayAdminToken);
  }
  const staticIceServers = parseIceServers(iceServersRaw);
  const iceEnv = parseIceEnv(process.env);
  const iceProvider = (clientId: string) => [...staticIceServers, ...mintIceServers(iceEnv, clientId)];
  relayBridge = new DaemonRelayBridge({
    manager,
    pairing: pairingManager,
    relayClient,
    publicRelayUrl,
    iceServers: staticIceServers,
    iceProvider,
    onPendingPairing: (pending) => {
      console.log(`\n[PAIRING REQUEST] client=${pending.clientName} (${pending.clientId})`);
      console.log(`Verification code (SAS): ${pending.verificationCode}`);
      console.log(`Run: confirm ${pending.pendingId.slice(0, 8)}   or   reject ${pending.pendingId.slice(0, 8)}\n`);
    },
    onLog: (msg) => console.error(`[relay-bridge] ${msg}`),
  });
  relayBridge.start();

  console.log(`E2EE relay bridge active: device=${daemonIdentity.deviceId}, storage=${daemonIdentity.storageMode}`);
  const configuredCount = staticIceServers.length + iceEnv.stunUrls.length + (iceEnv.turnUrls.length > 0 ? 1 : 0);
  console.log(`WebRTC ICE servers configured: ${configuredCount} (LAN host candidates always enabled; dynamic TURN via TOKENFLY_TURN_SECRET=${iceEnv.turnSecret ? 'enabled' : 'disabled'})`);
  console.log(`Relay endpointId=${routingIdentity.endpointId}`);
  console.log('Commands: pair | confirm <id-prefix> | reject <id-prefix> | clients | revoke <clientId> | workspaces | add-workspace <dir>');

  const qrPngPath = join(dataDir || tmpdir(), 'tokenfly-pairing-qr.png');
  const printPairingInvite = (): void => {
    if (!relayBridge) return;
    const { qr, uri } = relayBridge.createPairingInvite();
    const compactUri = encodeCompactPairingQrUri(qr);
    console.log('\nScan this QR code in TokenFly (expires in 5m):');
    console.log(renderTerminalQr(compactUri));
    void savePairingQrPng(compactUri, qrPngPath)
      .then(() => console.log(`QR image (for clear monitor/album scan): ${qrPngPath}`))
      .catch(() => {});
    console.log(`Pairing URI (expires in 5m): ${uri}`);
    console.log(`Daemon fingerprint: ${qr.daemonKeyFp}\n`);
  };

  if (process.argv.includes('--pair')) {
    printPairingInvite();
  }

  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', (line) => {
    const [cmd, arg] = line.trim().split(/\s+/);
    if (!cmd || !relayBridge || !pairingManager) return;
    try {
      if (cmd === 'pair') {
        printPairingInvite();
      } else if (cmd === 'confirm' || cmd === 'reject') {
        const target = relayBridge.listPendingPairings().find((p) => !arg || p.pendingId.startsWith(arg) || p.verificationCode === arg);
        if (!target) { console.log('No matching pending pairing'); return; }
        if (cmd === 'confirm') {
          const rec = target.accept();
          console.log(`Authorized client ${rec.clientName} (${rec.clientId})`);
        } else {
          target.reject();
          console.log(`Rejected pairing ${target.pendingId}`);
        }
      } else if (cmd === 'clients') {
        for (const c of pairingManager.listClients()) {
          console.log(`${c.clientId}  ${c.clientName}  ${c.revokedAt ? 'REVOKED' : 'ACTIVE'}`);
        }
      } else if (cmd === 'revoke' && arg) {
        const res = relayBridge.revokeClient(arg);
        console.log(`Revoked=${res.revoked} epoch=${res.revocationEpoch} closed=${res.closedSessions}`);
      } else if (cmd === 'workspaces') {
        for (const ws of manager.listWorkspaces()) console.log(`Workspace: ${ws}`);
      } else if (cmd === 'add-workspace' && arg) {
        const added = manager.registerWorkspace(arg);
        console.log(`Registered workspace: ${added}`);
      }
    } catch (error) {
      console.error(error instanceof Error ? error.message : 'Command failed');
    }
  });
} else {
  masterKey?.fill(0);
  masterKey = undefined;
}

server.on('error', (error) => {
  console.error(`Local development server could not start: ${error.message}`);
  relayBridge?.close();
  cleanupWebRtc();
  pairingManager?.close();
  pairingStore?.close();
  manager.close();
  process.exitCode = 1;
});

server.listen(port, '127.0.0.1', () => {
  console.log(`TokenFly local development API: http://127.0.0.1:${port}`);
  console.log(`Workspace: ${manager.workspace}`);
  console.log(dataDir ? 'Encrypted local snapshots enabled.' : 'Sessions are in memory only; they will be lost on restart.');
  console.log(`One-process development token: ${token}`);
  console.log('Use only with an Android emulator or adb reverse. Do not expose this port publicly.');
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    relayBridge?.close();
    cleanupWebRtc();
    pairingManager?.close();
    pairingStore?.close();
    server.close();
    manager.close();
  });
}
