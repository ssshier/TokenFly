import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { unlink } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { hostname, tmpdir } from 'node:os';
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
import QRCode from 'qrcode';
import {
  clearSavedRelayCredentials,
  getDefaultWorkspacePath,
  loadOrCreateStorageKey,
  loadSavedRelayCredentials,
  saveRelayCredentials,
  type ResolvedTokenFlyConfig,
} from './config.ts';
import { renderTerminalQr, savePairingQrPng } from './qr-terminal.ts';
import { DaemonRelayBridge, loadOrCreateRoutingIdentity } from './relay-bridge.ts';
import {
  createDevServer,
  type LocalControlEvent,
  type LocalRelayConnectInput,
  type LocalRelayStatus,
} from './server.ts';

export interface TokenFlyCoreHandle {
  readonly port: number;
  readonly token: string;
  readonly manager: SessionManager;
  readonly relayBridge?: DaemonRelayBridge;
  readonly pairingManager?: PairingManager;
  close(): void;
}

/**
 * Starts the TokenFly execution core (SessionManager + local control API + on-demand E2EE Relay/WebRTC bridge).
 * Relay stays disconnected by default until pairing or explicit connect, unless saved credentials exist.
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

  // Load local cryptographic identities upfront (purely local, no network) so masterKey can be wiped immediately.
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

  const daemonDeviceId = daemonIdentity.deviceId;
  const pairingStore = new PairingStore({ directory: config.dataDir });
  const pairingManager = new PairingManager({
    deviceId: daemonIdentity.deviceId,
    keyPair: daemonIdentity.keyPair,
    store: pairingStore,
  });
  daemonIdentity.keyPair.secretKey.fill(0);

  if (config.usingDefaultWorkspace || config.primaryWorkspace === getDefaultWorkspacePath(platform)) {
    mkdirSync(config.primaryWorkspace, { recursive: true, mode: 0o700 });
  }
  const token = randomBytes(32).toString('hex');
  const manager = new SessionManager({
    workspace: config.primaryWorkspace,
    workspaces: config.extraWorkspaces,
    uploadsDir: config.dataDir ? join(config.dataDir, 'uploads') : undefined,
    maxSessions: config.maxSessions,
    autoParkIdle: true,
    store,
  });

  const staticIceServers = parseIceServers(config.iceServersRaw);
  const iceEnv = parseIceEnv(config.iceEnv);
  const iceProvider = (clientId: string) => [...staticIceServers, ...mintIceServers(iceEnv, clientId)];

  let relayBridge: DaemonRelayBridge | undefined;
  let activeRelayUrl: string | undefined;
  let activePublicRelayUrl: string | undefined;
  let activeUsername: string | undefined;
  let activePassword: string | undefined;
  let activeSessionToken: string | undefined;
  let activeSessionExpiresAt = 0;
  let rl: ReadlineInterface | undefined;
  let closed = false;
  let relayGeneration = 0;
  let pendingRelayConnect: AbortController | undefined;

  const controlListeners = new Set<(event: LocalControlEvent) => void>();
  const emitControlEvent = (event: LocalControlEvent) => {
    for (const listener of controlListeners) {
      try { listener(event); } catch { /* ignore */ }
    }
  };

  const getRelayStatus = (): LocalRelayStatus => {
    const saved = loadSavedRelayCredentials(config.dataDir, config.storageKey);
    return {
      enabled: Boolean(relayBridge),
      relayUrl: activePublicRelayUrl ?? activeRelayUrl ?? saved?.url ?? config.publicRelayUrl ?? config.relayUrl,
      username: activeUsername ?? saved?.username ?? config.relayUsername,
      hasSavedCredentials: Boolean(saved),
      savedRelayUrl: saved?.url ?? config.relayUrl,
      savedUsername: saved?.username ?? config.relayUsername,
      deviceId: daemonDeviceId,
      ...(relayBridge ? relayBridge.getStatus() : { connectedClients: 0, directClients: 0, pendingCount: 0 }),
    };
  };

  const startRelayBridge = (relayClient: AuthenticatedRelayClient, publicUrl?: string) => {
    relayBridge?.close();
    relayBridge = new DaemonRelayBridge({
      manager,
      pairing: pairingManager,
      relayClient,
      publicRelayUrl: publicUrl,
      iceServers: staticIceServers,
      iceProvider,
      onPendingPairing: (pending) => {
        emitControlEvent({
          type: 'pairing.pending',
          pendingId: pending.pendingId,
          clientId: pending.clientId,
          clientName: pending.clientName,
          verificationCode: pending.verificationCode,
          expiresAt: pending.expiresAt,
        });
        log(`\n[PAIRING REQUEST] client=${pending.clientName} (${pending.clientId})`);
        log(`Verification code (SAS): ${pending.verificationCode}`);
        log(`Run: confirm ${pending.pendingId.slice(0, 8)}   or   reject ${pending.pendingId.slice(0, 8)}\n`);
      },
      onLog: (msg) => console.error(`[relay-bridge] ${msg}`),
    });
    relayBridge.start();
  };

  const connectRelay = async (input: LocalRelayConnectInput): Promise<LocalRelayStatus> => {
    pendingRelayConnect?.abort();
    const controller = new AbortController();
    pendingRelayConnect = controller;
    const generation = ++relayGeneration;
    const ensureCurrent = () => {
      if (closed || generation !== relayGeneration) throw new Error('Relay connection was cancelled');
    };
    try {
      const loginResult = await AuthenticatedRelayClient.login(input.url, input.username, input.password, { signal: controller.signal });
      ensureCurrent();
      const relayClient = new AuthenticatedRelayClient(input.url, loginResult.relayId, routingIdentity);
      await relayClient.register(loginResult.token, hostname(), {
        signal: controller.signal,
        deviceId: daemonDeviceId,
        deviceRole: 'host',
      });
      ensureCurrent();
      const publicUrl = input.publicUrl ?? config.publicRelayUrl;
      if (input.save && config.dataDir) {
        saveRelayCredentials(config.dataDir, {
          url: input.url,
          ...(publicUrl ? { publicUrl } : {}),
          username: input.username,
          password: input.password,
          relayId: loginResult.relayId,
          savedAt: Date.now(),
        }, config.storageKey);
      }

      startRelayBridge(relayClient, publicUrl);
      activeRelayUrl = input.url;
      activePublicRelayUrl = publicUrl;
      activeUsername = input.username;
      activePassword = input.password;
      activeSessionToken = loginResult.token;
      activeSessionExpiresAt = loginResult.expiresAt;

      log(`E2EE relay bridge active: url=${input.url}, user=${input.username}, device=${daemonDeviceId}`);
      emitControlEvent({ type: 'relay.updated' });
      return getRelayStatus();
    } catch (error) {
      ensureCurrent();
      throw error;
    } finally {
      if (pendingRelayConnect === controller) pendingRelayConnect = undefined;
    }
  };

  const disconnectRelay = async (options?: { clearCredentials?: boolean }): Promise<LocalRelayStatus> => {
    relayGeneration++;
    pendingRelayConnect?.abort();
    pendingRelayConnect = undefined;
    relayBridge?.close();
    relayBridge = undefined;
    activeRelayUrl = undefined;
    activePublicRelayUrl = undefined;
    activeUsername = undefined;
    activePassword = undefined;
    activeSessionToken = undefined;
    activeSessionExpiresAt = 0;
    if (options?.clearCredentials) {
      clearSavedRelayCredentials(config.dataDir);
    }
    log('E2EE relay bridge disconnected.');
    emitControlEvent({ type: 'relay.updated' });
    return getRelayStatus();
  };

  const ensureAuthToken = async (): Promise<string> => {
    if (activeSessionToken && activeSessionExpiresAt > Date.now() + 60_000) {
      return activeSessionToken;
    }
    if (activeRelayUrl && activeUsername && activePassword) {
      const refreshed = await AuthenticatedRelayClient.login(activeRelayUrl, activeUsername, activePassword);
      activeSessionToken = refreshed.token;
      activeSessionExpiresAt = refreshed.expiresAt;
      return refreshed.token;
    }
    throw new Error('Relay is not authenticated. Connect with your relay account username and password first.');
  };

  let issuingInvite = false;
  const printPairingInvite = async (): Promise<void> => {
    if (issuingInvite) return;
    if (!relayBridge) {
      console.error('Relay is not connected. Run: relay connect <url> <username> <password> [--save]');
      return;
    }
    issuingInvite = true;
    try {
      const authToken = await ensureAuthToken();
      const { qr } = await relayBridge.createOneScanPairingInvite(authToken);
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

  const server = createDevServer(manager, token, {
    allowDesktopOrigins: config.jsonReady,
    getRelayStatus,
    connectRelay,
    disconnectRelay,
    reconnectRelay: () => {
      relayBridge?.reconnectNow();
      return getRelayStatus();
    },
    createPairingInvite: async () => {
      if (!relayBridge) throw new Error('Relay is not connected');
      const authToken = await ensureAuthToken();
      const { qr } = await relayBridge.createOneScanPairingInvite(authToken);
      const uri = encodeCompactPairingQrUri(qr);
      const qrDataUrl = await QRCode.toDataURL(uri, { errorCorrectionLevel: 'M', margin: 2, width: 280 });
      return { inviteId: qr.inviteId, uri, qrDataUrl, expiresAt: qr.expiresAt };
    },
    listPendingPairings: () => (relayBridge?.listPendingPairings() ?? []).map((p) => ({
      pendingId: p.pendingId,
      clientId: p.clientId,
      clientName: p.clientName,
      verificationCode: p.verificationCode,
      expiresAt: p.expiresAt,
    })),
    acceptPendingPairing: (pendingId: string) => {
      const target = relayBridge?.listPendingPairings().find((p) => p.pendingId === pendingId || p.pendingId.startsWith(pendingId));
      if (!target) throw new Error('Pending pairing not found');
      const rec = target.accept();
      emitControlEvent({ type: 'relay.updated' });
      return { clientId: rec.clientId, clientName: rec.clientName };
    },
    rejectPendingPairing: (pendingId: string) => {
      const target = relayBridge?.listPendingPairings().find((p) => p.pendingId === pendingId || p.pendingId.startsWith(pendingId));
      if (!target) throw new Error('Pending pairing not found');
      target.reject();
      emitControlEvent({ type: 'relay.updated' });
    },
    listClients: () => pairingManager.listClients().map((c) => ({
      clientId: c.clientId,
      clientName: c.clientName,
      createdAt: c.createdAt,
      revokedAt: c.revokedAt,
    })),
    revokeClient: (clientId: string) => {
      if (relayBridge) {
        const res = relayBridge.revokeClient(clientId);
        emitControlEvent({ type: 'relay.updated' });
        return res;
      }
      const res = pairingManager.revokeClient(clientId);
      emitControlEvent({ type: 'relay.updated' });
      return { ...res, closedSessions: 0 };
    },
    deleteClient: (clientId: string) => {
      if (relayBridge) {
        const res = relayBridge.deleteClient(clientId);
        emitControlEvent({ type: 'relay.updated' });
        return res;
      }
      const res = pairingManager.deleteClient(clientId);
      emitControlEvent({ type: 'relay.updated' });
      return { ...res, closedSessions: 0 };
    },
    clearRevokedClients: () => {
      const res = relayBridge ? relayBridge.clearRevokedClients() : pairingManager.clearRevokedClients();
      emitControlEvent({ type: 'relay.updated' });
      return res;
    },
    subscribeControlEvents: (listener) => {
      controlListeners.add(listener);
      return () => { controlListeners.delete(listener); };
    },
  });

  const closeAll = () => {
    if (closed) return;
    closed = true;
    relayGeneration++;
    pendingRelayConnect?.abort();
    pendingRelayConnect = undefined;
    rl?.close();
    relayBridge?.close();
    cleanupWebRtc();
    pairingManager.close();
    pairingStore.close();
    server.close();
    manager.close();
  };

  // Prepare auto-connect, but start the local server before any network requests.
  const savedCreds = loadSavedRelayCredentials(config.dataDir, config.storageKey);
  const autoConnect: LocalRelayConnectInput | undefined = config.relayUrl && config.relayUsername && config.relayPassword
    ? { url: config.relayUrl, publicUrl: config.publicRelayUrl, username: config.relayUsername, password: config.relayPassword, save: false }
    : savedCreds
      ? { url: savedCreds.url, publicUrl: savedCreds.publicUrl ?? config.publicRelayUrl, username: savedCreds.username, password: savedCreds.password, save: false }
      : undefined;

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
    if (!relayBridge) {
      log('Relay: disconnected (on-demand). Connect when pairing via `relay connect <url> <user> <pass> [--save]`.');
    }
    log(`Local control token: ${token}`);
  }

  if (autoConnect) {
    void connectRelay(autoConnect).then(() => {
      if (config.pairOnStart) void printPairingInvite();
    }).catch((error: unknown) => {
      if (!closed && !(error instanceof Error && error.message === 'Relay connection was cancelled')) {
        console.error(`[relay] Auto-connect failed (continuing in local mode): ${error instanceof Error ? error.message : 'Unknown error'}`);
      }
    });
  } else if (config.pairOnStart) {
    void printPairingInvite();
  }

  if (!config.noInteractive && !config.jsonReady && process.stdin.isTTY) {
    const commandsHint = 'help | status | sessions | workspaces | add-workspace <dir> | relay connect <url> <user> <pass> [--save] | relay disconnect [--clear] | pair | confirm <id> | reject <id> | clients | revoke <clientId> | delete-client <clientId> | clear-revoked | quit';
    log(`Interactive commands: ${commandsHint}`);

    rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      const parts = trimmed.split(/\s+/);
      const cmd = parts[0];
      const arg = trimmed.slice(cmd.length).trim();
      try {
        if (cmd === 'help') {
          log(`Commands: ${commandsHint}`);
        } else if (cmd === 'status') {
          const summary = manager.summaries();
          log(`API=http://127.0.0.1:${boundPort} platform=${platform.id} sessions=${summary.length} workspaces=${manager.listWorkspaces().length} relay=${relayBridge ? `on (${activeUsername ?? 'connected'})` : 'off'}`);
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
        } else if (cmd === 'relay') {
          const sub = parts[1];
          if (sub === 'connect') {
            const url = parts[2];
            const username = parts[3];
            const password = parts[4];
            const save = parts.includes('--save');
            if (!url || !username || !password) {
              log('Usage: relay connect <url> <username> <password> [--save]');
              return;
            }
            void connectRelay({ url, username, password, save })
              .then(() => log(`Connected to relay ${url} as ${username}${save ? ' (credentials saved)' : ''}. Run \`pair\` to show QR.`))
              .catch((err) => console.error(`Relay connect failed: ${err instanceof Error ? err.message : 'Unknown error'}`));
          } else if (sub === 'disconnect') {
            const clearCredentials = parts.includes('--clear');
            void disconnectRelay({ clearCredentials })
              .then(() => log(`Relay disconnected${clearCredentials ? ' and saved credentials cleared' : ''}.`))
              .catch((err) => console.error(`Relay disconnect failed: ${err instanceof Error ? err.message : 'Unknown error'}`));
          } else {
            const st = getRelayStatus();
            log(`Relay: ${st.enabled ? 'connected' : 'disconnected'} url=${st.relayUrl ?? '-'} user=${st.username ?? '-'} saved=${st.hasSavedCredentials ? 'yes' : 'no'}`);
          }
        } else if (cmd === 'pair') {
          void printPairingInvite();
        } else if (cmd === 'confirm' || cmd === 'reject') {
          const target = relayBridge?.listPendingPairings().find((p) => !arg || p.pendingId.startsWith(arg) || p.verificationCode === arg);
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
          const res = relayBridge ? relayBridge.revokeClient(arg) : { ...pairingManager.revokeClient(arg), closedSessions: 0 };
          log(`Revoked=${res.revoked} epoch=${res.revocationEpoch} closed=${res.closedSessions}`);
        } else if (cmd === 'delete-client' && arg) {
          const res = relayBridge ? relayBridge.deleteClient(arg) : { ...pairingManager.deleteClient(arg), closedSessions: 0 };
          log(`Deleted=${res.deleted} epoch=${res.revocationEpoch} closed=${res.closedSessions}`);
        } else if (cmd === 'clear-revoked') {
          const res = relayBridge ? relayBridge.clearRevokedClients() : pairingManager.clearRevokedClients();
          log(`Cleared=${res.deletedCount} epoch=${res.revocationEpoch}`);
        } else if (cmd === 'quit' || cmd === 'exit') {
          closeAll();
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
    get relayBridge() { return relayBridge; },
    pairingManager,
    close: closeAll,
  };
}
