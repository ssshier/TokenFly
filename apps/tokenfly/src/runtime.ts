import { randomBytes } from 'node:crypto';
import { unlink } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface, type Interface as ReadlineInterface } from 'node:readline';
import { SessionManager } from '../../../packages/core/src/sessions.ts';
import {
  PairingManager,
  PairingStore,
  encodeCompactPairingQrUri,
  loadOrCreateDaemonIdentity,
} from '../../../packages/crypto/src/index.ts';
import { currentPlatform, type PlatformAdapter } from '../../../packages/platform/src/index.ts';
import { AuthenticatedRelayClient } from '../../../packages/relay-client/src/client.ts';
import { EncryptedStore } from '../../../packages/storage/src/encrypted-store.ts';
import { cleanupWebRtc, mintIceServers, parseIceEnv, parseIceServers } from '../../../packages/transport/src/webrtc.ts';
import { loadOrCreateStorageKey, type ResolvedTokenFlyConfig } from './config.ts';
import { renderTerminalQr, savePairingQrPng } from './qr-terminal.ts';
import { DaemonRelayBridge, loadOrCreateRoutingIdentity } from './relay-bridge.ts';
import { createDevServer } from './server.ts';

export interface TokenFlyCoreHandle {
  readonly port: number;
  readonly token: string;
  readonly manager: SessionManager;
  readonly relayBridge?: DaemonRelayBridge;
  readonly pairingManager?: PairingManager;
  close(): void;
}

/**
 * Starts the TokenFly execution core (SessionManager + local control API + optional E2EE Relay/WebRTC bridge).
 * Designed to run both as a standalone CLI and as a managed sidecar core for Tauri v2 desktop apps.
 */
export async function startTokenFlyCore(
  config: ResolvedTokenFlyConfig,
  platform: PlatformAdapter = currentPlatform,
): Promise<TokenFlyCoreHandle> {
  const log = (message: string) => {
    if (config.jsonReady) console.error(message);
    else console.log(message);
  };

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
  let rl: ReadlineInterface | undefined;
  let closed = false;

  const closeAll = () => {
    if (closed) return;
    closed = true;
    rl?.close();
    relayBridge?.close();
    cleanupWebRtc();
    pairingManager?.close();
    pairingStore?.close();
    server.close();
    manager.close();
  };

  let printPairingInvite: (() => Promise<void>) | undefined;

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
        log(`\n[PAIRING REQUEST] client=${pending.clientName} (${pending.clientId})`);
        log(`Verification code (SAS): ${pending.verificationCode}`);
        log(`Run: confirm ${pending.pendingId.slice(0, 8)}   or   reject ${pending.pendingId.slice(0, 8)}\n`);
      },
      onLog: (msg) => console.error(`[relay-bridge] ${msg}`),
    });
    relayBridge.start();

    log(`E2EE relay bridge active: device=${daemonIdentity.deviceId}, storage=${daemonIdentity.storageMode}`);
    const configuredCount = staticIceServers.length + iceEnv.stunUrls.length + (iceEnv.turnUrls.length > 0 ? 1 : 0);
    log(`WebRTC ICE servers configured: ${configuredCount} (LAN host candidates always enabled; dynamic TURN via TOKENFLY_TURN_SECRET=${iceEnv.turnSecret ? 'enabled' : 'disabled'})`);
    log(`Relay endpointId=${routingIdentity.endpointId}`);

    let issuingInvite = false;
    printPairingInvite = async (): Promise<void> => {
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
        log('\nScan this QR code in TokenFly to pair (expires in 5m):');
        log(renderTerminalQr(compactUri));
        log(`Clear QR image: ${qrPngPath}`);
        if (process.stdout.isTTY && !process.env.SSH_CONNECTION && !config.jsonReady) {
          platform.openFileExternally(qrPngPath, () => console.error(`Open this QR image manually: ${qrPngPath}`));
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
  } else {
    masterKey?.fill(0);
    masterKey = undefined;
  }

  const boundPort = await new Promise<number>((resolvePort, rejectPort) => {
    const onError = (error: Error) => {
      closeAll();
      rejectPort(error);
    };
    server.once('error', onError);
    server.listen(config.port, '127.0.0.1', () => {
      server.off('error', onError);
      const addr = server.address() as AddressInfo | null;
      resolvePort(addr?.port ?? config.port);
    });
  });

  server.on('error', (error) => {
    console.error(`Local server error: ${error.message}`);
    closeAll();
    process.exitCode = 1;
  });

  if (config.jsonReady) {
    // Single-line machine-readable handshake for desktop hosts (e.g. Tauri v2).
    console.log(JSON.stringify({
      event: 'ready',
      port: boundPort,
      token,
      platform: platform.id,
      workspace: manager.workspace,
      workspaces: manager.listWorkspaces(),
      dataDir: config.dataDir ?? null,
      relayEnabled: Boolean(relayBridge),
    }));
  } else {
    log(`TokenFly core listening: http://127.0.0.1:${boundPort} (platform=${platform.id})`);
    log(`Config: ${config.configLoaded ? config.configPath : `${config.configPath} (not found, using defaults/flags)`}`);
    log(`Workspace: ${manager.workspace}`);
    if (config.dataDir) {
      log(`Data directory: ${config.dataDir} (encrypted snapshots enabled)`);
      if (storageKeySource === 'generated' && storageKeyPath) {
        log(`Generated local storage key: ${storageKeyPath}`);
      }
    } else {
      log('Ephemeral mode: sessions are in memory only and will be lost on restart.');
    }
    log(`Local control token: ${token}`);
  }

  if (!config.noInteractive && !config.jsonReady && process.stdin.isTTY) {
    const commandsHint = relayBridge
      ? 'help | status | sessions | workspaces | add-workspace <dir> | pair | confirm <id> | reject <id> | clients | revoke <clientId> | quit'
      : 'help | status | sessions | workspaces | add-workspace <dir> | quit';
    log(`Interactive commands: ${commandsHint}`);

    rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      const firstSpace = trimmed.indexOf(' ');
      const cmd = firstSpace >= 0 ? trimmed.slice(0, firstSpace) : trimmed;
      const arg = firstSpace >= 0 ? trimmed.slice(firstSpace + 1).trim() : '';
      try {
        if (cmd === 'help') {
          log(`Commands: ${commandsHint}`);
        } else if (cmd === 'status') {
          const summary = manager.summaries();
          log(`API=http://127.0.0.1:${boundPort} platform=${platform.id} sessions=${summary.length} workspaces=${manager.listWorkspaces().length} relay=${relayBridge ? 'on' : 'off'}`);
        } else if (cmd === 'sessions') {
          const list = manager.summaries();
          if (list.length === 0) { log('No sessions'); return; }
          for (const s of list) {
            log(`${s.id.slice(0, 8)}  [${s.agent}]  ${s.status}  ${s.title}  (${s.workspace})`);
          }
        } else if (cmd === 'workspaces') {
          for (const ws of manager.listWorkspaces()) log(`Workspace: ${ws}`);
        } else if (cmd === 'add-workspace' && arg) {
          const added = manager.registerWorkspace(arg);
          log(`Registered workspace: ${added}`);
        } else if (cmd === 'quit' || cmd === 'exit') {
          closeAll();
        } else if (relayBridge && pairingManager) {
          if (cmd === 'pair' && printPairingInvite) {
            void printPairingInvite();
          } else if (cmd === 'confirm' || cmd === 'reject') {
            const target = relayBridge.listPendingPairings().find((p) => !arg || p.pendingId.startsWith(arg) || p.verificationCode === arg);
            if (!target) { log('No matching pending pairing'); return; }
            if (cmd === 'confirm') {
              const rec = target.accept();
              log(`Authorized client ${rec.clientName} (${rec.clientId})`);
            } else {
              target.reject();
              log(`Rejected pairing ${target.pendingId}`);
            }
          } else if (cmd === 'clients') {
            const clients = pairingManager.listClients();
            if (clients.length === 0) { log('No paired clients'); return; }
            for (const c of clients) {
              log(`${c.clientId}  ${c.clientName}  ${c.revokedAt ? 'REVOKED' : 'ACTIVE'}`);
            }
          } else if (cmd === 'revoke' && arg) {
            const res = relayBridge.revokeClient(arg);
            log(`Revoked=${res.revoked} epoch=${res.revocationEpoch} closed=${res.closedSessions}`);
          } else {
            log(`Unknown command "${cmd}". Type "help" for available commands.`);
          }
        } else {
          log(`Unknown command "${cmd}". Type "help" for available commands.`);
        }
      } catch (error) {
        console.error(error instanceof Error ? error.message : 'Command failed');
      }
    });
  }

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, closeAll);
  }

  return {
    port: boundPort,
    token,
    manager,
    relayBridge,
    pairingManager,
    close: closeAll,
  };
}
