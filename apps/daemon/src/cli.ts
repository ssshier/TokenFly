import { randomBytes } from 'node:crypto';
import { unlink } from 'node:fs/promises';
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
import { currentPlatform } from '../../../packages/platform/src/index.ts';
import { AuthenticatedRelayClient } from '../../../packages/relay-client/src/client.ts';
import { EncryptedStore } from '../../../packages/storage/src/encrypted-store.ts';
import { cleanupWebRtc, mintIceServers, parseIceEnv, parseIceServers } from '../../../packages/transport/src/webrtc.ts';
import {
  getDefaultConfigPath,
  initDaemonConfigFile,
  loadOrCreateStorageKey,
  resolveDaemonConfig,
} from './config.ts';
import { renderTerminalQr, savePairingQrPng } from './qr-terminal.ts';
import { DaemonRelayBridge, loadOrCreateRoutingIdentity } from './relay-bridge.ts';
import { createDevServer } from './server.ts';

function printUsage(): void {
  const defaultConfig = getDefaultConfigPath(currentPlatform);
  const defaultDataDir = currentPlatform.getDefaultDataDir();
  console.log(`Usage:
  npm run daemon -- [options]
  npm run daemon -- init [--workspace <dir>] [--config <path>] [--force]

Options:
  --config <path>             Path to config.toml (default: ${defaultConfig})
  --workspace <dir>           Primary workspace (repeatable for extra workspaces)
  --workspaces <d1,d2>        Comma-separated extra workspaces
  --port <1-65535>            Local loopback API port (default: 8787)
  --max-sessions <1-32>       Max concurrent live sessions (default: 8)
  --data-dir <dir>            Persistent data directory (default: ${defaultDataDir})
  --ephemeral                 Run in memory only without disk persistence
  --relay <url>               Relay server URL (requires --relay-id)
  --public-relay <url>        Public relay URL advertised in pairing QR
  --relay-id <32hex>          Relay account ID
  --relay-admin-token <64hex> Relay admin token for registration / one-scan pairing
  --ice-servers <json>        Static WebRTC ICE servers JSON
  --pair                      Generate a pairing QR immediately on startup
  -h, --help                  Show this help message

Precedence: CLI flags > Environment variables > config.toml > Built-in defaults`);
}

function argument(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) {
  printUsage();
  process.exit(0);
}

if (args[0] === 'init' || args.includes('--init-config')) {
  try {
    const writtenPath = initDaemonConfigFile({
      configPath: argument('--config'),
      workspace: argument('--workspace') ?? process.cwd(),
      force: args.includes('--force'),
      platform: currentPlatform,
    });
    console.log(`Created TokenFly config: ${writtenPath}`);
    console.log(`Edit it as needed, then start with: npm run daemon`);
    process.exit(0);
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Failed to initialize config');
    process.exit(1);
  }
}

let config;
try {
  config = resolveDaemonConfig({ argv: process.argv, env: process.env, platform: currentPlatform });
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Invalid configuration');
  console.error('Run `npm run daemon -- --help` or `npm run daemon -- init` to create ~/.tokenfly/config.toml.');
  process.exit(2);
}

let store: EncryptedStore | undefined;
let masterKey: Buffer | undefined;
let storageKeySource: 'env-or-config' | 'key-file' | 'generated' | undefined;
let storageKeyPath: string | undefined;
if (config.dataDir) {
  const keyResult = loadOrCreateStorageKey(config.dataDir, config.storageKey);
  masterKey = keyResult.key;
  storageKeySource = keyResult.source;
  storageKeyPath = keyResult.keyPath;
  store = new EncryptedStore(config.dataDir, masterKey);
}

const token = randomBytes(32).toString('hex');
const manager = new SessionManager({
  workspace: config.primaryWorkspace,
  workspaces: config.extraWorkspaces,
  maxSessions: config.maxSessions,
  autoParkIdle: true,
  store,
});
const server = createDevServer(manager, token);

let pairingStore: PairingStore | undefined;
let pairingManager: PairingManager | undefined;
let relayBridge: DaemonRelayBridge | undefined;

if (config.relayUrl && config.relayId) {
  const daemonIdentity = loadOrCreateDaemonIdentity({
    directory: config.dataDir,
    masterKey,
    allowEphemeral: !config.dataDir,
  });
  const routingIdentity = loadOrCreateRoutingIdentity({
    directory: config.dataDir,
    masterKey,
    allowEphemeral: !config.dataDir,
  });
  masterKey?.fill(0);
  masterKey = undefined;

  pairingStore = new PairingStore({ directory: config.dataDir });
  pairingManager = new PairingManager({
    deviceId: daemonIdentity.deviceId,
    keyPair: daemonIdentity.keyPair,
    store: pairingStore,
  });
  daemonIdentity.keyPair.secretKey.fill(0);

  const relayClient = new AuthenticatedRelayClient(config.relayUrl, config.relayId, routingIdentity);
  if (config.relayAdminToken) {
    await relayClient.register(config.relayAdminToken);
  }
  const staticIceServers = parseIceServers(config.iceServersRaw);
  const iceEnv = parseIceEnv(config.iceEnv);
  const iceProvider = (clientId: string) => [...staticIceServers, ...mintIceServers(iceEnv, clientId)];
  relayBridge = new DaemonRelayBridge({
    manager,
    pairing: pairingManager,
    relayClient,
    publicRelayUrl: config.publicRelayUrl,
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

  let issuingInvite = false;
  const printPairingInvite = async (): Promise<void> => {
    if (!relayBridge || issuingInvite) return;
    if (!config.relayAdminToken) {
      console.error('One-scan pairing requires relay.admin_token, TOKENFLY_RELAY_ADMIN_TOKEN, or --relay-admin-token.');
      return;
    }
    issuingInvite = true;
    try {
      const { qr } = await relayBridge.createOneScanPairingInvite(config.relayAdminToken);
      const compactUri = encodeCompactPairingQrUri(qr);
      const qrPngPath = join(config.dataDir || tmpdir(), `tokenfly-pairing-${qr.inviteId}.png`);
      await savePairingQrPng(compactUri, qrPngPath);
      const cleanup = setTimeout(() => { void unlink(qrPngPath).catch(() => {}); }, Math.max(1_000, qr.expiresAt - Date.now() + 1_000));
      cleanup.unref();
      console.log('\nScan this QR code in TokenFly to pair (expires in 5m):');
      console.log(renderTerminalQr(compactUri));
      console.log(`Clear QR image: ${qrPngPath}`);
      if (process.stdout.isTTY && !process.env.SSH_CONNECTION) {
        currentPlatform.openFileExternally(qrPngPath, () => console.error(`Open this QR image manually: ${qrPngPath}`));
      }
    } catch (error) {
      console.error(`Could not create pairing QR: ${error instanceof Error ? error.message : 'Unknown error'}`);
    } finally {
      issuingInvite = false;
    }
  };

  if (config.pairOnStart) {
    void printPairingInvite();
  }

  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', (line) => {
    const [cmd, arg] = line.trim().split(/\s+/);
    if (!cmd || !relayBridge || !pairingManager) return;
    try {
      if (cmd === 'pair') {
        void printPairingInvite();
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

server.listen(config.port, '127.0.0.1', () => {
  console.log(`TokenFly local development API: http://127.0.0.1:${config.port} (platform=${currentPlatform.id})`);
  console.log(`Config: ${config.configLoaded ? config.configPath : `${config.configPath} (not found, using defaults/flags)`}`);
  console.log(`Workspace: ${manager.workspace}`);
  if (config.dataDir) {
    console.log(`Data directory: ${config.dataDir} (encrypted snapshots enabled)`);
    if (storageKeySource === 'generated' && storageKeyPath) {
      console.log(`Generated local storage key: ${storageKeyPath}`);
    }
  } else {
    console.log('Ephemeral mode: sessions are in memory only and will be lost on restart.');
  }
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
