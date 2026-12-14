import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import type { AgentKind, PermissionMode, PromptAttachment, SessionManager } from '../../../packages/core/src/sessions.ts';
import { AGENT_IDS } from '../../../packages/protocol/src/agents.ts';
import { TOKENFLY_VERSION } from '../../../packages/protocol/src/version.ts';
import {
  PairingConfirmationError,
  PairingManager,
  encodePairingQrUri,
  type DaemonE2eeSession,
  type PairedClientRecord,
  type PairingQrPayload,
  type PendingPairing,
} from '../../../packages/crypto/src/index.ts';
import {
  HOST_PROTOCOL_CAPABILITIES,
  RemoteRpcProtocolError,
  negotiateProtocolHello,
  parseRemoteRequest,
  type RemoteRpcEvent,
  type RemoteRpcRequest,
  type RemoteRpcResponse,
} from '../../../packages/protocol/src/remote-rpc.ts';
import {
  RelayRoutingIdentity,
  type AuthenticatedRelayClient,
} from '../../../packages/relay-client/src/client.ts';
import { browseHostDirectories, WorkspaceBrowser } from '../../../packages/workspace/src/browser.ts';
import { DEFAULT_PUBLIC_STUN_URLS, WebRtcAcceptor, withoutTurnServers, type WebRtcIceServer } from '../../../packages/transport/src/webrtc.ts';

const MAX_CLIENT_BUFFER_BYTES = 4 * 1024 * 1024;
const DEFAULT_RECONNECT_BASE_MS = 1_000;
const MAX_RECONNECT_MS = 30_000;
const DEFAULT_HEARTBEAT_INTERVAL_MS = 25_000;
const DEFAULT_HEARTBEAT_TIMEOUT_MS = 20_000;
const WAKE_WATCH_INTERVAL_MS = 5_000;
const WAKE_JUMP_THRESHOLD_MS = 15_000;
// TURN credentials can expire after 60 seconds; leave time for negotiation and clock granularity.
const RELAY_ICE_CACHE_TTL_MS = 20_000;

export interface HostPendingPairing {
  pendingId: string;
  clientId: string;
  clientName: string;
  clientPublicKey: string;
  verificationCode: string;
  expiresAt: number;
  accept(): PairedClientRecord;
  reject(reason?: string): void;
}

export interface DaemonRelayBridgeOptions {
  manager: SessionManager;
  pairing: PairingManager;
  relayClient: AuthenticatedRelayClient;
  publicRelayUrl?: string;
  onPendingPairing?: (pending: HostPendingPairing) => void;
  onLog?: (message: string) => void;
  reconnectBaseMs?: number;
  heartbeatIntervalMs?: number;
  heartbeatTimeoutMs?: number;
  multiplex?: boolean;
  iceServers?: WebRtcIceServer[];
  iceProvider?: (clientId: string) => WebRtcIceServer[];
}

/** Loads or creates a persistent P-256 routing identity wrapped by the Daemon master key. */
export function loadOrCreateRoutingIdentity(options: {
  directory?: string;
  masterKey?: Uint8Array;
  allowEphemeral?: boolean;
}): RelayRoutingIdentity {
  if (options.masterKey !== undefined) {
    if (options.masterKey.byteLength !== 32) throw new Error('Master key must be 32 bytes');
    if (!options.directory) throw new Error('A data directory is required for encrypted routing identity');
    mkdirSync(options.directory, { recursive: true, mode: 0o700 });
    const filePath = join(options.directory, 'routing-identity.json');
    if (existsSync(filePath)) {
      const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as { endpointId: string; wrappedPkcs8Hex: string };
      const blob = Buffer.from(parsed.wrappedPkcs8Hex, 'hex');
      if (blob.length <= 28) throw new Error('Invalid wrapped routing identity');
      const decipher = createDecipheriv('aes-256-gcm', options.masterKey, blob.subarray(0, 12));
      decipher.setAAD(Buffer.from(`tokenfly-routing-identity-v1:${parsed.endpointId}`, 'utf8'));
      decipher.setAuthTag(blob.subarray(12, 28));
      const der = Buffer.concat([decipher.update(blob.subarray(28)), decipher.final()]);
      try {
        return RelayRoutingIdentity.fromPkcs8Der(parsed.endpointId, der);
      } finally {
        der.fill(0);
      }
    }
    const created = RelayRoutingIdentity.temporary();
    const der = created.exportPkcs8Der();
    try {
      const nonce = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', options.masterKey, nonce);
      cipher.setAAD(Buffer.from(`tokenfly-routing-identity-v1:${created.endpointId}`, 'utf8'));
      const encrypted = Buffer.concat([cipher.update(der), cipher.final()]);
      const wrapped = Buffer.concat([nonce, cipher.getAuthTag(), encrypted]);
      const fd = openSync(filePath, 'w', 0o600);
      try {
        writeFileSync(fd, JSON.stringify({ version: 1, endpointId: created.endpointId, wrappedPkcs8Hex: wrapped.toString('hex') }, null, 2), 'utf8');
      } finally {
        closeSync(fd);
      }
      return created;
    } finally {
      der.fill(0);
    }
  }
  if (options.allowEphemeral) return RelayRoutingIdentity.temporary();
  throw new Error('Secure storage or ephemeral mode is required for routing identity');
}

export class RemoteRpcDispatcher {
  private readonly manager: SessionManager;
  private readonly browsers = new Map<string, WorkspaceBrowser>();
  private readonly deviceId: string;

  constructor(manager: SessionManager, deviceId: string) {
    this.manager = manager;
    this.deviceId = deviceId;
  }

  private browser(requestedWorkspace?: unknown): WorkspaceBrowser {
    const resolved = this.manager.resolveWorkspace(typeof requestedWorkspace === 'string' ? requestedWorkspace : undefined);
    let instance = this.browsers.get(resolved);
    if (!instance) {
      instance = new WorkspaceBrowser(resolved);
      this.browsers.set(resolved, instance);
    }
    return instance;
  }

  async dispatch(request: RemoteRpcRequest, owner = 'remote'): Promise<RemoteRpcResponse> {
    try {
      const result = await this.execute(request, owner);
      return { kind: 'response', requestId: request.requestId, ok: true, result };
    } catch (error) {
      if (error instanceof RemoteRpcProtocolError) {
        return {
          kind: 'response',
          requestId: request.requestId,
          ok: false,
          error: {
            code: error.code,
            message: error.message.slice(0, 300),
            ...(error.details ? { details: error.details } : {}),
          },
        };
      }
      const message = error instanceof Error ? error.message.slice(0, 300) : 'Request failed';
      const code = message === 'Session not found' ? 'NOT_FOUND' : 'BAD_REQUEST';
      return { kind: 'response', requestId: request.requestId, ok: false, error: { code, message } };
    }
  }

  private async execute(request: RemoteRpcRequest, owner: string): Promise<unknown> {
    const p = request.params;
    switch (request.method) {
      case 'system.hello':
        return negotiateProtocolHello(p, {
          daemonVersion: TOKENFLY_VERSION,
          deviceId: this.deviceId,
          deviceName: hostname(),
          workspace: this.manager.workspace,
          workspaces: this.manager.listWorkspaces(),
          agents: AGENT_IDS,
          capabilities: HOST_PROTOCOL_CAPABILITIES,
        });
      case 'transport.webrtcConfig':
      case 'transport.webrtcOffer':
      case 'transport.webrtcCandidate':
        throw new Error('WebRTC signaling is only available through the authenticated relay');
      case 'agents.options':
        return {
          options: await this.manager.probeAgentOptions(
            p.agent as AgentKind,
            typeof p.workspace === 'string' ? p.workspace : undefined,
            p.refresh === true,
          ),
        };
      case 'workspaces.list':
        return { workspaces: this.manager.listWorkspaces() };
      case 'workspaces.browse':
        return await browseHostDirectories({
          path: typeof p.path === 'string' ? p.path : undefined,
          includeHidden: p.includeHidden === true,
          defaultWorkspace: this.manager.workspace,
          registeredWorkspaces: this.manager.listWorkspaces(),
        });
      case 'workspaces.register': {
        const workspace = this.manager.registerWorkspace(String(p.path));
        return { workspace, workspaces: this.manager.listWorkspaces() };
      }
      case 'workspaces.remove':
        return { workspaces: this.manager.removeWorkspace(String(p.path)) };
      case 'sessions.list':
        return this.manager.getSyncList(typeof p.sinceDeletedAt === 'number' ? p.sinceDeletedAt : 0);
      case 'sessions.get':
        return { session: this.manager.get(String(p.sessionId)) };
      case 'sessions.sync':
        return this.manager.syncSession(String(p.sessionId), {
          knownEpoch: typeof p.knownEpoch === 'number' ? p.knownEpoch : undefined,
          afterRevision: typeof p.afterRevision === 'number' ? p.afterRevision : undefined,
          pageSize: typeof p.pageSize === 'number' ? p.pageSize : undefined,
        });
      case 'sessions.historyPage':
        return this.manager.getHistoryPage(
          String(p.sessionId),
          Number(p.projectionEpoch),
          Number(p.beforeSequence),
          typeof p.limit === 'number' ? p.limit : undefined,
        );
      case 'sessions.discoverNative':
        return await this.manager.discoverNativeSessions({
          agent: typeof p.agent === 'string' ? p.agent as AgentKind : undefined,
          workspace: typeof p.workspace === 'string' ? p.workspace : undefined,
          refresh: p.refresh === true,
        });
      case 'sessions.importNative':
        return {
          session: await this.manager.importNativeSession({
            agent: p.agent as AgentKind,
            agentSessionId: String(p.agentSessionId),
            workspace: String(p.workspace),
            title: typeof p.title === 'string' ? p.title : undefined,
            updatedAt: typeof p.updatedAt === 'number' ? p.updatedAt : undefined,
          }),
        };
      case 'sessions.importAllNative':
        return await this.manager.importAllNative({
          agent: typeof p.agent === 'string' ? p.agent as AgentKind : undefined,
          workspace: typeof p.workspace === 'string' ? p.workspace : undefined,
          refresh: p.refresh === true,
        });
      case 'sessions.delete':
        this.manager.deleteSession(String(p.sessionId));
        return { deleted: true };
      case 'sessions.create':
        return {
          session: await this.manager.create(p.agent as AgentKind, String(p.operationId), {
            workspace: typeof p.workspace === 'string' ? p.workspace : undefined,
            config: p.config as Record<string, string> | undefined,
            permissionMode: typeof p.permissionMode === 'string' ? p.permissionMode as PermissionMode : undefined,
          }),
        };
      case 'sessions.setConfig':
        return {
          session: await this.manager.setConfigOption(String(p.sessionId), String(p.configId), String(p.value)),
        };
      case 'sessions.setPermission':
        return {
          session: this.manager.setPermissionMode(String(p.sessionId), p.mode as PermissionMode),
        };
      case 'sessions.resume':
        return { session: await this.manager.resume(String(p.sessionId)) };
      case 'sessions.close':
        this.manager.closeSession(String(p.sessionId));
        return { accepted: true };
      case 'turns.prompt':
        return this.manager.prompt(
          String(p.sessionId),
          String(p.operationId),
          String(p.text),
          Array.isArray(p.attachments) ? p.attachments as PromptAttachment[] : [],
          owner,
        );
      case 'turns.cancel':
        this.manager.cancel(String(p.sessionId));
        return { accepted: true };
      case 'turns.forceStop':
        this.manager.forceStop(String(p.sessionId));
        return { accepted: true };
      case 'approvals.respond':
        this.manager.approve(String(p.sessionId), String(p.approvalId), String(p.optionId));
        return { accepted: true };
      case 'workspace.fileStat':
      case 'workspace.readBytes':
      case 'workspace.thumbnail':
      case 'session.attachment':
      case 'workspace.upload.open':
      case 'workspace.upload.chunk':
      case 'workspace.upload.commit':
      case 'workspace.upload.abort':
        return this.manager.media(request.method, p, owner);
      case 'workspace.files':
        return { entries: await this.browser(p.workspace).list(typeof p.path === 'string' ? p.path : '') };
      case 'workspace.file':
        return await this.browser(p.workspace).read(String(p.path));
      case 'workspace.diff':
        return await this.browser(p.workspace).diff();
    }
  }
}

type RoomEntry = {
  roomId: string;
  mode: 'pairing' | 'reconnect';
  socket: WebSocket | null;
  session: DaemonE2eeSession | null;
  reconnectTimer: NodeJS.Timeout | null;
  muxRejoinTimer: NodeJS.Timeout | null;
  heartbeatTimer: NodeJS.Timeout | null;
  pongTimer: NodeJS.Timeout | null;
  awaitingPong: boolean;
  retryAttempt: number;
  closed: boolean;
  inviteId?: string;
  autoApprove?: boolean;
  expiryTimer?: NodeJS.Timeout;
  direct?: DirectEntry;
};

type DirectEntry = {
  peer: WebRtcAcceptor | null;
  session: DaemonE2eeSession;
  expectedClientId: string;
};

/**
 * Connects Daemon to the authenticated relay, terminates Noise_XX_25519_ChaChaPoly_SHA256
 * tunnels, gates business RPC until pairing/reconnect authorization passes, and pushes updates.
 */
export class DaemonRelayBridge {
  private readonly manager: SessionManager;
  private readonly pairing: PairingManager;
  private readonly relayClient: AuthenticatedRelayClient;
  private readonly publicRelayUrl: string;
  private readonly dispatcher: RemoteRpcDispatcher;
  private readonly onPendingPairing?: (pending: HostPendingPairing) => void;
  private readonly onLog?: (message: string) => void;
  private readonly reconnectBaseMs: number;
  private readonly heartbeatIntervalMs: number;
  private readonly heartbeatTimeoutMs: number;
  private readonly iceServers: WebRtcIceServer[];
  private readonly iceProvider?: (clientId: string) => WebRtcIceServer[];
  private readonly rooms = new Map<string, RoomEntry>();
  private readonly pendingApprovals = new Map<string, HostPendingPairing>();
  private readonly unsubscribeManager: () => void;
  private useMultiplex: boolean;
  private muxSocket: WebSocket | null = null;
  private muxHeartbeatTimer: NodeJS.Timeout | null = null;
  private muxPongTimer: NodeJS.Timeout | null = null;
  private muxReconnectTimer: NodeJS.Timeout | null = null;
  private wakeWatchTimer: NodeJS.Timeout | null = null;
  private lastWakeTickMs = Date.now();
  private muxAwaitingPong = false;
  private muxRetryAttempt = 0;
  private relayIceCache: { servers: WebRtcIceServer[]; expiresAt: number } | null = null;
  private closed = false;

  constructor(options: DaemonRelayBridgeOptions) {
    this.manager = options.manager;
    this.pairing = options.pairing;
    this.relayClient = options.relayClient;
    this.publicRelayUrl = options.publicRelayUrl ?? options.relayClient.wsBaseUrl;
    this.dispatcher = new RemoteRpcDispatcher(options.manager, options.pairing.deviceId);
    this.onPendingPairing = options.onPendingPairing;
    this.onLog = options.onLog;
    this.reconnectBaseMs = options.reconnectBaseMs ?? DEFAULT_RECONNECT_BASE_MS;
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
    this.heartbeatTimeoutMs = options.heartbeatTimeoutMs ?? DEFAULT_HEARTBEAT_TIMEOUT_MS;
    this.useMultiplex = (options.multiplex ?? true) && typeof options.relayClient.connectMultiplex === 'function';
    this.iceServers = options.iceServers ?? [];
    this.iceProvider = options.iceProvider;

    this.unsubscribeManager = this.manager.subscribe((event) => {
      const notification: RemoteRpcEvent = {
        kind: 'event',
        eventId: randomUUID(),
        sessionId: event.sessionId,
        revision: event.revision,
        type: 'session.updated',
        payload: { status: event.status },
      };
      const bytes = Buffer.from(JSON.stringify(notification), 'utf8');
      for (const room of this.rooms.values()) {
        const direct = room.direct;
        if (direct?.peer?.isOpen() && direct.session.getPhase() === 'authorized') {
          try {
            this.sendDirectFrames(direct, direct.session.sendBusinessMessage(bytes));
            continue;
          } catch { this.closeDirect(room); }
        }
        if (!room.session || room.session.getPhase() !== 'authorized' || !this.isRoomTransportOpen(room)) {
          continue;
        }
        const activeSocket = this.getRoomSocket(room);
        if (activeSocket && activeSocket.bufferedAmount > MAX_CLIENT_BUFFER_BYTES) {
          this.onLog?.(`Client buffer exceeded on room ${room.roomId}; resetting subscription`);
          if (!this.useMultiplex) activeSocket.terminate();
          continue;
        }
        try {
          this.sendRoomFrames(room, room.session.sendBusinessMessage(bytes));
        } catch {
          room.session.close();
          if (!this.useMultiplex) room.socket?.terminate();
        }
      }
    });
  }

  /** Opens reconnect rooms for all existing non-revoked paired clients. */
  start(): void {
    if (this.closed) throw new Error('Relay bridge is closed');
    if (this.heartbeatIntervalMs > 0 && !this.wakeWatchTimer) {
      this.lastWakeTickMs = Date.now();
      this.wakeWatchTimer = setInterval(() => {
        const now = Date.now();
        const elapsed = now - this.lastWakeTickMs;
        this.lastWakeTickMs = now;
        if (elapsed > WAKE_JUMP_THRESHOLD_MS) {
          this.onLog?.(`System wake or clock jump detected (${elapsed}ms); probing relay connection`);
          this.reconnectNow();
        }
      }, WAKE_WATCH_INTERVAL_MS);
      this.wakeWatchTimer.unref();
    }
    for (const client of this.pairing.listClients()) {
      if (client.revokedAt === null) {
        this.ensureRoom(client.roomId, 'reconnect');
      }
    }
  }

  createPairingInvite(ttlMs = 300_000, autoApprove = false): { qr: PairingQrPayload; uri: string } {
    if (this.closed) throw new Error('Relay bridge is closed');
    const invite = this.pairing.createInvite({
      relayUrl: this.publicRelayUrl,
      relayId: this.relayClient.relayId,
      ttlMs,
    });
    const entry = this.ensureRoom(invite.qr.roomId, 'pairing');
    entry.inviteId = invite.qr.inviteId;
    entry.autoApprove = autoApprove;
    entry.expiryTimer = setTimeout(() => {
      if (entry.session?.getPhase() !== 'authorized') {
        this.closeRoom(invite.qr.roomId);
      }
    }, ttlMs + 5_000);
    entry.expiryTimer.unref();
    return invite;
  }

  async createOneScanPairingInvite(authToken: string, ttlMs = 300_000): Promise<{ qr: PairingQrPayload; uri: string }> {
    if (this.closed) throw new Error('Relay bridge is closed');
    const enrollmentToken = await this.relayClient.createPairingEnrollment(authToken, ttlMs);
    const invite = this.createPairingInvite(ttlMs, true);
    const qr = { ...invite.qr, enrollmentToken };
    return { qr, uri: encodePairingQrUri(qr) };
  }

  listPendingPairings(): HostPendingPairing[] {
    return [...this.pendingApprovals.values()];
  }

  getStatus(): { connectedClients: number; directClients: number; pendingCount: number } {
    let connectedClients = 0;
    let directClients = 0;
    for (const room of this.rooms.values()) {
      if (room.session?.getPhase() === 'authorized' && this.isRoomTransportOpen(room)) {
        connectedClients += 1;
      }
      if (room.direct?.peer?.isOpen() && room.direct.session.getPhase() === 'authorized') {
        directClients += 1;
      }
    }
    return { connectedClients, directClients, pendingCount: this.pendingApprovals.size };
  }

  revokeClient(clientId: string): { revoked: boolean; revocationEpoch: number; closedSessions: number; routingEndpointId?: string } {
    const clients = this.pairing.listClients();
    const target = clients.find((c) => c.clientId === clientId);
    const result = this.pairing.revokeClient(clientId);
    if (target) {
      this.closeRoom(target.roomId);
    }
    return result;
  }

  deleteClient(clientId: string): { deleted: boolean; revocationEpoch: number; closedSessions: number; routingEndpointId?: string } {
    const target = this.pairing.listClients().find((c) => c.clientId === clientId);
    const result = this.pairing.deleteClient(clientId);
    if (target) {
      this.closeRoom(target.roomId);
    }
    return result;
  }

  clearRevokedClients(): { deletedCount: number; revocationEpoch: number } {
    return this.pairing.clearRevokedClients();
  }

  /** Immediately clears reconnect backoff and probes open sockets (e.g. after system wake or network change). */
  reconnectNow(): void {
    if (this.closed) return;
    if (this.useMultiplex) {
      this.muxRetryAttempt = 0;
      if (this.muxReconnectTimer) {
        clearTimeout(this.muxReconnectTimer);
        this.muxReconnectTimer = null;
      }
      if (this.rooms.size === 0) return;
      if (!this.muxSocket) {
        this.connectMultiplexSocket();
      } else if (this.muxSocket.readyState === WebSocket.OPEN) {
        this.probeMuxHeartbeat(this.muxSocket);
        for (const entry of this.rooms.values()) {
          if (!entry.closed) {
            this.sendMuxControl({ type: 'join', roomId: entry.roomId });
          }
        }
      } else if (this.muxSocket.readyState === WebSocket.CLOSING || this.muxSocket.readyState === WebSocket.CLOSED) {
        this.muxSocket = null;
        this.connectMultiplexSocket();
      }
      return;
    }
    for (const entry of this.rooms.values()) {
      if (entry.closed) continue;
      entry.retryAttempt = 0;
      if (entry.reconnectTimer) {
        clearTimeout(entry.reconnectTimer);
        entry.reconnectTimer = null;
      }
      if (!entry.socket) {
        void this.connectRoom(entry);
      } else if (entry.socket.readyState === WebSocket.OPEN) {
        this.probeHeartbeat(entry, entry.socket);
      } else if (entry.socket.readyState === WebSocket.CLOSING || entry.socket.readyState === WebSocket.CLOSED) {
        entry.socket = null;
        void this.connectRoom(entry);
      }
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.unsubscribeManager();
    this.pendingApprovals.clear();
    if (this.muxReconnectTimer) {
      clearTimeout(this.muxReconnectTimer);
      this.muxReconnectTimer = null;
    }
    if (this.wakeWatchTimer) {
      clearInterval(this.wakeWatchTimer);
      this.wakeWatchTimer = null;
    }
    this.clearMuxHeartbeat();
    if (this.muxSocket) {
      this.muxSocket.once('error', () => {});
      this.muxSocket.terminate();
      this.muxSocket = null;
    }
    for (const roomId of [...this.rooms.keys()]) {
      this.closeRoom(roomId);
    }
  }

  private getRoomSocket(entry: RoomEntry): WebSocket | null {
    return this.useMultiplex ? this.muxSocket : entry.socket;
  }

  private isRoomTransportOpen(entry: RoomEntry): boolean {
    const socket = this.getRoomSocket(entry);
    return Boolean(socket && socket.readyState === WebSocket.OPEN);
  }

  private openRoomSession(entry: RoomEntry): DaemonE2eeSession {
    return this.pairing.openSession(entry.mode, undefined, entry.mode === 'reconnect' ? entry.roomId : undefined);
  }

  private ensureRoom(roomId: string, mode: 'pairing' | 'reconnect'): RoomEntry {
    const existing = this.rooms.get(roomId);
    if (existing) return existing;
    const entry: RoomEntry = {
      roomId,
      mode,
      socket: null,
      session: null,
      reconnectTimer: null,
      muxRejoinTimer: null,
      heartbeatTimer: null,
      pongTimer: null,
      awaitingPong: false,
      retryAttempt: 0,
      closed: false,
    };
    this.rooms.set(roomId, entry);
    if (this.useMultiplex) {
      if (this.muxSocket && this.muxSocket.readyState === WebSocket.OPEN) {
        entry.session = this.openRoomSession(entry);
        this.sendMuxControl({ type: 'join', roomId: entry.roomId });
      } else {
        this.connectMultiplexSocket();
      }
    } else {
      void this.connectRoom(entry);
    }
    return entry;
  }

  private clearMuxHeartbeat(): void {
    if (this.muxHeartbeatTimer) {
      clearInterval(this.muxHeartbeatTimer);
      this.muxHeartbeatTimer = null;
    }
    if (this.muxPongTimer) {
      clearTimeout(this.muxPongTimer);
      this.muxPongTimer = null;
    }
    this.muxAwaitingPong = false;
  }

  private probeMuxHeartbeat(socket: WebSocket): void {
    if (this.closed || this.muxSocket !== socket || socket.readyState !== WebSocket.OPEN) return;
    if (this.muxAwaitingPong) {
      this.onLog?.('Heartbeat timeout on multiplexed relay socket; terminating stale socket');
      socket.terminate();
      return;
    }
    this.muxAwaitingPong = true;
    if (this.muxPongTimer) clearTimeout(this.muxPongTimer);
    this.muxPongTimer = setTimeout(() => {
      this.muxPongTimer = null;
      if (this.muxSocket === socket && this.muxAwaitingPong) {
        this.onLog?.('No pong received on multiplexed relay socket; terminating stale socket');
        socket.terminate();
      }
    }, this.heartbeatTimeoutMs);
    this.muxPongTimer.unref();
    try {
      socket.ping();
    } catch {
      socket.terminate();
    }
  }

  private startMuxHeartbeat(socket: WebSocket): void {
    this.clearMuxHeartbeat();
    if (this.heartbeatIntervalMs <= 0) return;
    this.muxHeartbeatTimer = setInterval(() => {
      this.probeMuxHeartbeat(socket);
    }, this.heartbeatIntervalMs);
    this.muxHeartbeatTimer.unref();
  }

  private sendMuxControl(msg: { type: 'join' | 'leave'; roomId: string }): void {
    if (this.muxSocket && this.muxSocket.readyState === WebSocket.OPEN) {
      this.muxSocket.send(JSON.stringify(msg));
    }
  }

  private connectMultiplexSocket(): void {
    if (this.closed || !this.useMultiplex || this.muxSocket || this.rooms.size === 0) return;
    let socket: WebSocket;
    try {
      socket = this.relayClient.connectMultiplex();
    } catch (error) {
      this.onLog?.(`Multiplex relay connect failed: ${error instanceof Error ? error.message : 'unknown'}`);
      this.scheduleMuxReconnect();
      return;
    }
    this.muxSocket = socket;

    socket.on('open', () => {
      if (this.muxSocket !== socket) return;
      this.muxRetryAttempt = 0;
      this.startMuxHeartbeat(socket);
      for (const entry of this.rooms.values()) {
        if (entry.closed) continue;
        entry.session?.close();
        entry.session = this.openRoomSession(entry);
        this.sendMuxControl({ type: 'join', roomId: entry.roomId });
      }
    });

    socket.on('pong', () => {
      if (this.muxSocket !== socket) return;
      this.muxAwaitingPong = false;
      if (this.muxPongTimer) {
        clearTimeout(this.muxPongTimer);
        this.muxPongTimer = null;
      }
    });

    socket.on('message', (data, isBinary) => {
      if (this.muxSocket === socket && this.muxAwaitingPong) {
        this.muxAwaitingPong = false;
        if (this.muxPongTimer) {
          clearTimeout(this.muxPongTimer);
          this.muxPongTimer = null;
        }
      }
      if (!isBinary) {
        try {
          const parsed = JSON.parse(String(data)) as { type?: string; roomId?: string };
          if (typeof parsed.roomId === 'string') {
            const entry = this.rooms.get(parsed.roomId);
            if (entry) this.handleControlText(entry, String(data));
          }
        } catch {
          // Ignore unrecognized control frame.
        }
        return;
      }
      const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
      if (buf.byteLength < 17) return;
      const roomId = buf.subarray(0, 16).toString('hex');
      const entry = this.rooms.get(roomId);
      if (!entry || entry.closed) return;
      void this.handleBinaryFrame(entry, buf.subarray(16));
    });

    socket.on('unexpected-response', (_req, res) => {
      this.onLog?.(`Multiplex relay connection rejected (${res.statusCode ?? 'unknown'})`);
      socket.terminate();
    });

    socket.on('close', (code) => {
      // An older socket may close after a replacement has already connected.
      if (this.muxSocket !== socket) return;
      this.onLog?.(`Multiplex relay socket closed (code=${code})`);
      this.muxSocket = null;
      this.clearMuxHeartbeat();
      for (const entry of this.rooms.values()) {
        if (entry.muxRejoinTimer) {
          clearTimeout(entry.muxRejoinTimer);
          entry.muxRejoinTimer = null;
        }
        entry.session?.close();
        entry.session = null;
      }
      if (code === 4012) {
        this.muxRetryAttempt = 0;
      }
      if (!this.closed && this.useMultiplex && this.rooms.size > 0) {
        this.scheduleMuxReconnect();
      }
    });

    socket.on('error', () => {
      if (this.muxSocket === socket) this.clearMuxHeartbeat();
      socket.terminate();
    });
  }

  private scheduleMuxReconnect(): void {
    if (this.muxReconnectTimer || this.closed || !this.useMultiplex || this.rooms.size === 0) return;
    const base = Math.min(MAX_RECONNECT_MS, this.reconnectBaseMs * (2 ** this.muxRetryAttempt));
    const jitter = Math.floor(Math.random() * Math.max(10, Math.floor(base * 0.25)));
    this.muxRetryAttempt = Math.min(this.muxRetryAttempt + 1, 6);
    this.muxReconnectTimer = setTimeout(() => {
      this.muxReconnectTimer = null;
      this.connectMultiplexSocket();
    }, base + jitter);
    this.muxReconnectTimer.unref();
  }

  private clearHeartbeat(entry: RoomEntry): void {
    if (entry.heartbeatTimer) {
      clearInterval(entry.heartbeatTimer);
      entry.heartbeatTimer = null;
    }
    if (entry.pongTimer) {
      clearTimeout(entry.pongTimer);
      entry.pongTimer = null;
    }
    entry.awaitingPong = false;
  }

  private probeHeartbeat(entry: RoomEntry, socket: WebSocket): void {
    if (entry.closed || entry.socket !== socket || socket.readyState !== WebSocket.OPEN) return;
    if (entry.awaitingPong) {
      this.onLog?.(`Heartbeat timeout on room ${entry.roomId}; terminating stale socket`);
      socket.terminate();
      return;
    }
    entry.awaitingPong = true;
    if (entry.pongTimer) clearTimeout(entry.pongTimer);
    entry.pongTimer = setTimeout(() => {
      entry.pongTimer = null;
      if (entry.socket === socket && entry.awaitingPong) {
        this.onLog?.(`No pong received on room ${entry.roomId}; terminating stale socket`);
        socket.terminate();
      }
    }, this.heartbeatTimeoutMs);
    entry.pongTimer.unref();
    try {
      socket.ping();
    } catch {
      socket.terminate();
    }
  }

  private startHeartbeat(entry: RoomEntry, socket: WebSocket): void {
    this.clearHeartbeat(entry);
    if (this.heartbeatIntervalMs <= 0) return;
    entry.heartbeatTimer = setInterval(() => {
      this.probeHeartbeat(entry, socket);
    }, this.heartbeatIntervalMs);
    entry.heartbeatTimer.unref();
  }

  private closeRoom(roomId: string): void {
    const entry = this.rooms.get(roomId);
    if (!entry) return;
    entry.closed = true;
    if (entry.reconnectTimer) clearTimeout(entry.reconnectTimer);
    if (entry.muxRejoinTimer) clearTimeout(entry.muxRejoinTimer);
    if (entry.expiryTimer) clearTimeout(entry.expiryTimer);
    this.clearHeartbeat(entry);
    this.closeDirect(entry);
    entry.session?.close();
    if (this.useMultiplex) {
      this.sendMuxControl({ type: 'leave', roomId });
    } else {
      entry.socket?.terminate();
    }
    entry.session = null;
    entry.socket = null;
    this.rooms.delete(roomId);
  }

  private async connectRoom(entry: RoomEntry): Promise<void> {
    if (this.closed || entry.closed || entry.socket) return;
    try {
      const socket = await this.relayClient.connect(entry.roomId, 'a');
      if (this.closed || entry.closed) {
        // Terminating a socket that has not opened emits an asynchronous error.
        socket.once('error', () => {});
        socket.terminate();
        return;
      }
      entry.socket = socket;
      entry.session = this.openRoomSession(entry);

      socket.on('open', () => {
        entry.retryAttempt = 0;
        this.startHeartbeat(entry, socket);
      });

      socket.on('pong', () => {
        if (entry.socket !== socket) return;
        entry.awaitingPong = false;
        if (entry.pongTimer) {
          clearTimeout(entry.pongTimer);
          entry.pongTimer = null;
        }
      });

      socket.on('message', (data, isBinary) => {
        if (entry.socket === socket && entry.awaitingPong) {
          entry.awaitingPong = false;
          if (entry.pongTimer) {
            clearTimeout(entry.pongTimer);
            entry.pongTimer = null;
          }
        }
        if (!isBinary) {
          this.handleControlText(entry, String(data));
          return;
        }
        const frame = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
        void this.handleBinaryFrame(entry, frame);
      });

      socket.on('close', (code) => {
        if (entry.socket !== socket) return;
        this.onLog?.(`Room relay socket closed (room=${entry.roomId}, code=${code})`);
        entry.socket = null;
        this.clearHeartbeat(entry);
        entry.session?.close();
        entry.session = null;
        if (code === 4012) {
          // Planned relay restart: clear backoff so the host rejoins promptly.
          entry.retryAttempt = 0;
        }
        if (!this.closed && !entry.closed) {
          this.scheduleReconnect(entry);
        }
      });

      socket.on('error', () => {
        if (entry.socket === socket) this.clearHeartbeat(entry);
        socket.terminate();
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Relay connection failed';
      this.onLog?.(`Relay connect failed for room ${entry.roomId}: ${message}`);
      if (message.includes('(401)') || message.includes('(403)')) {
        return;
      }
      if (!this.closed && !entry.closed) {
        this.scheduleReconnect(entry);
      }
    }
  }

  private scheduleReconnect(entry: RoomEntry): void {
    if (entry.reconnectTimer || this.closed || entry.closed) return;
    const base = Math.min(MAX_RECONNECT_MS, this.reconnectBaseMs * (2 ** entry.retryAttempt));
    const jitter = Math.floor(Math.random() * Math.max(10, Math.floor(base * 0.25)));
    entry.retryAttempt = Math.min(entry.retryAttempt + 1, 6);
    entry.reconnectTimer = setTimeout(() => {
      entry.reconnectTimer = null;
      void this.connectRoom(entry);
    }, base + jitter);
    entry.reconnectTimer.unref();
  }

  private handleControlText(entry: RoomEntry, raw: string): void {
    try {
      const msg = JSON.parse(raw) as { type?: string };
      if (msg.type === 'peer-online') {
        if (entry.muxRejoinTimer) {
          clearTimeout(entry.muxRejoinTimer);
          entry.muxRejoinTimer = null;
        }
        if (!entry.session || entry.session.getPhase() !== 'handshake') {
          entry.session?.close();
          entry.session = this.openRoomSession(entry);
        }
        return;
      }
      if (msg.type === 'peer-offline') {
        if (entry.muxRejoinTimer) {
          clearTimeout(entry.muxRejoinTimer);
          entry.muxRejoinTimer = null;
        }
        if (entry.mode === 'pairing' && entry.session?.getPhase() === 'authorized') {
          this.closeRoom(entry.roomId);
          return;
        }
        entry.session?.close();
        entry.session = this.openRoomSession(entry);
        return;
      }
      if (msg.type === 'peer-unavailable' && this.useMultiplex && !entry.closed && (!entry.session || entry.session.getPhase() === 'handshake')) {
        if (!entry.muxRejoinTimer) {
          entry.muxRejoinTimer = setTimeout(() => {
            entry.muxRejoinTimer = null;
            if (!this.closed && !entry.closed && this.muxSocket?.readyState === WebSocket.OPEN) {
              this.sendMuxControl({ type: 'join', roomId: entry.roomId });
            }
          }, 2_000);
          entry.muxRejoinTimer.unref();
        }
      }
    } catch {
      // Ignore unrecognized relay control messages.
    }
  }

  private async handleBinaryFrame(entry: RoomEntry, frame: Buffer): Promise<void> {
    const session = entry.session;
    if (!session || session.getPhase() === 'closed') return;
    try {
      const result = session.receiveFrame(frame);
      this.sendRoomFrames(entry, result.outgoing);

      if (result.pendingPairing) {
        if (entry.autoApprove && result.pendingPairing.inviteId === entry.inviteId) {
          try {
            this.confirmPairing(entry, result.pendingPairing);
            this.onLog?.('Device paired successfully.');
          } catch (error) {
            this.onLog?.(`Pairing confirmation failed on room ${entry.roomId}: ${error instanceof Error ? error.message : 'Pairing rejected'}`);
          }
          return;
        } else if (entry.autoApprove) {
          this.sendRoomFrames(entry, result.pendingPairing.reject('Pairing invite does not match this room'));
          this.resetRoomOnError(entry, 'Pairing invite mismatch');
        } else {
          this.registerPendingPairing(entry, result.pendingPairing);
        }
      }

      if (result.businessMessage) {
        let response: RemoteRpcResponse;
        try {
          const request = parseRemoteRequest(result.businessMessage);
          response = await this.dispatchRelayRequest(entry, request);
        } catch (parseErr) {
          if (parseErr instanceof RemoteRpcProtocolError && parseErr.requestId) {
            response = {
              kind: 'response',
              requestId: parseErr.requestId,
              ok: false,
              error: {
                code: parseErr.code,
                message: parseErr.message.slice(0, 300),
                ...(parseErr.details ? { details: parseErr.details } : {}),
              },
            };
          } else {
            throw parseErr;
          }
        }
        if (session.getPhase() === 'authorized' && this.isRoomTransportOpen(entry)) {
          this.sendRoomFrames(entry, session.sendBusinessMessage(Buffer.from(JSON.stringify(response), 'utf8')));
        }
      }
    } catch (error) {
      this.onLog?.(`E2EE session closed on room ${entry.roomId}: ${error instanceof Error ? error.message : 'Invalid frame'}`);
      session.close();
      this.resetRoomOnError(entry, 'E2EE validation failed');
    }
  }

  private resetRoomOnError(entry: RoomEntry, reason: string): void {
    if (this.useMultiplex) {
      entry.session?.close();
      if (!entry.closed) {
        // Tell the peer this particular room was reset; otherwise it waits until timeout.
        this.sendMuxControl({ type: 'leave', roomId: entry.roomId });
        entry.session = this.openRoomSession(entry);
        this.sendMuxControl({ type: 'join', roomId: entry.roomId });
      }
    } else {
      entry.socket?.close(1008, reason);
    }
  }

  private async resolveIceServers(clientId: string): Promise<WebRtcIceServer[]> {
    if (this.iceProvider) {
      const provided = this.iceProvider(clientId);
      if (provided.length > 0) return provided;
    }
    if (this.iceServers.length > 0) {
      return this.iceServers;
    }
    const now = Date.now();
    if (this.relayIceCache && this.relayIceCache.expiresAt > now) {
      return this.relayIceCache.servers;
    }
    try {
      const remote = await this.relayClient.fetchIceServers();
      // An empty list is an explicit relay configuration, not a request for public STUN.
      this.relayIceCache = { servers: remote, expiresAt: now + RELAY_ICE_CACHE_TTL_MS };
      return remote;
    } catch {
      // Fall back to lightweight public STUN if Relay ICE endpoint is unavailable.
    }
    return [{ urls: [...DEFAULT_PUBLIC_STUN_URLS] }];
  }

  private async dispatchRelayRequest(entry: RoomEntry, request: RemoteRpcRequest): Promise<RemoteRpcResponse> {
    if (
      request.method !== 'transport.webrtcConfig' &&
      request.method !== 'transport.webrtcOffer' &&
      request.method !== 'transport.webrtcCandidate'
    ) {
      return this.dispatcher.dispatch(request, 'peer:' + entry.session?.getAuthorizedClient()?.clientId);
    }
    let negotiatingDirect: DirectEntry | undefined;
    try {
      const relaySession = entry.session;
      const authorizedClient = relaySession?.getAuthorizedClient();
      const clientId = authorizedClient?.clientId;
      if (!relaySession || relaySession.getPhase() !== 'authorized' || !clientId || !authorizedClient) throw new Error('Pairing authorization required');
      if (request.method === 'transport.webrtcCandidate') {
        const peer = entry.direct?.peer;
        if (peer) {
          peer.addRemoteCandidate(
            String(request.params.candidate),
            typeof request.params.sdpMid === 'string' ? request.params.sdpMid : '0',
          );
        }
        return { kind: 'response', requestId: request.requestId, ok: true, result: { accepted: Boolean(peer) } };
      }
      const currentIceServers = await this.resolveIceServers(clientId);
      if (request.method === 'transport.webrtcConfig') {
        return { kind: 'response', requestId: request.requestId, ok: true, result: { iceServers: currentIceServers } };
      }
      const useTrickle = request.params.trickle === true;
      this.closeDirect(entry);
      const direct: DirectEntry = { peer: null, session: this.pairing.openSession('reconnect', undefined, authorizedClient.roomId), expectedClientId: clientId };
      negotiatingDirect = direct;
      entry.direct = direct;
      const peer = await WebRtcAcceptor.create(
        request.params.directOnly === true ? withoutTurnServers(currentIceServers) : currentIceServers,
        (frame) => { void this.handleDirectFrame(entry, direct, frame); },
        () => { if (entry.direct === direct) this.closeDirect(entry); },
        useTrickle ? (candidate, mid) => {
          if (entry.closed || entry.direct !== direct || entry.session !== relaySession) return;
          if (relaySession.getPhase() !== 'authorized' || !this.isRoomTransportOpen(entry)) return;
          const evt: RemoteRpcEvent = {
            kind: 'event',
            eventId: randomUUID(),
            sessionId: '',
            revision: 0,
            type: 'transport.webrtcCandidate',
            payload: { candidate, sdpMid: mid },
          };
          try {
            this.sendRoomFrames(entry, relaySession.sendBusinessMessage(Buffer.from(JSON.stringify(evt), 'utf8')));
          } catch {
            // Ignore candidate push failures if relay drops mid-trickle.
          }
        } : undefined,
      );
      if (entry.closed || entry.direct !== direct || entry.session !== relaySession) {
        peer.close();
        throw new Error('WebRTC negotiation expired');
      }
      direct.peer = peer;
      const answer = useTrickle
        ? await peer.acceptTrickle(String(request.params.sdp))
        : await peer.accept(String(request.params.sdp));
      if (entry.closed || entry.direct !== direct || entry.session !== relaySession) throw new Error('WebRTC negotiation expired');
      return { kind: 'response', requestId: request.requestId, ok: true, result: { sdp: answer, trickle: useTrickle } };
    } catch (error) {
      if (negotiatingDirect && entry.direct === negotiatingDirect) this.closeDirect(entry);
      return { kind: 'response', requestId: request.requestId, ok: false, error: { code: 'BAD_REQUEST', message: error instanceof Error ? error.message.slice(0, 200) : 'WebRTC negotiation failed' } };
    }
  }

  private async handleDirectFrame(entry: RoomEntry, direct: DirectEntry, frame: Buffer): Promise<void> {
    if (entry.direct !== direct || !direct.peer) return;
    try {
      const result = direct.session.receiveFrame(frame);
      if (direct.session.getPhase() === 'authorized' && direct.session.getAuthorizedClient()?.clientId !== direct.expectedClientId) {
        throw new Error('Direct channel identity differs from the signaling session');
      }
      this.sendDirectFrames(direct, result.outgoing);
      if (result.businessMessage) {
        let response: RemoteRpcResponse;
        try {
          const request = parseRemoteRequest(result.businessMessage);
          response = await this.dispatcher.dispatch(request, 'peer:' + direct.expectedClientId);
        } catch (parseErr) {
          if (parseErr instanceof RemoteRpcProtocolError && parseErr.requestId) {
            response = {
              kind: 'response',
              requestId: parseErr.requestId,
              ok: false,
              error: {
                code: parseErr.code,
                message: parseErr.message.slice(0, 300),
                ...(parseErr.details ? { details: parseErr.details } : {}),
              },
            };
          } else {
            throw parseErr;
          }
        }
        if (entry.direct === direct && direct.session.getPhase() === 'authorized') {
          this.sendDirectFrames(direct, direct.session.sendBusinessMessage(Buffer.from(JSON.stringify(response), 'utf8')));
        }
      }
    } catch {
      if (entry.direct === direct) this.closeDirect(entry);
    }
  }

  private sendDirectFrames(direct: DirectEntry, frames: Buffer[]): void {
    for (const frame of frames) {
      if (!direct.peer) throw new Error('WebRTC DataChannel is unavailable');
      direct.peer.send(frame);
    }
  }

  private closeDirect(entry: RoomEntry): void {
    const direct = entry.direct;
    if (!direct) return;
    entry.direct = undefined;
    direct.session.close();
    direct.peer?.close();
  }

  private confirmPairing(entry: RoomEntry, pending: PendingPairing): PairedClientRecord {
    const previousRoomId = this.pairing.listClients().find((client) => client.clientId === pending.clientId)?.roomId;
    try {
      const { record, outgoing } = pending.confirm();
      if (previousRoomId && previousRoomId !== record.roomId && previousRoomId !== entry.roomId) {
        this.closeRoom(previousRoomId);
      }
      if (this.isRoomTransportOpen(entry)) {
        this.sendRoomFrames(entry, outgoing);
      }
      // Start listening on the newly paired client's dedicated reconnect room immediately.
      this.ensureRoom(record.roomId, 'reconnect');
      return record;
    } catch (error) {
      if (error instanceof PairingConfirmationError && error.outgoing.length > 0 && this.isRoomTransportOpen(entry)) {
        this.sendRoomFrames(entry, error.outgoing);
      }
      this.resetRoomOnError(entry, error instanceof Error ? error.message : 'Pairing confirmation failed');
      throw error;
    }
  }

  private registerPendingPairing(entry: RoomEntry, pending: PendingPairing): void {
    const hostPending: HostPendingPairing = {
      pendingId: pending.pendingId,
      clientId: pending.clientId,
      clientName: pending.clientName,
      clientPublicKey: pending.clientPublicKey,
      verificationCode: pending.verificationCode,
      expiresAt: pending.expiresAt,
      accept: () => {
        this.pendingApprovals.delete(pending.pendingId);
        return this.confirmPairing(entry, pending);
      },
      reject: (reason?: string) => {
        this.pendingApprovals.delete(pending.pendingId);
        const outgoing = pending.reject(reason);
        if (this.isRoomTransportOpen(entry) && outgoing.length > 0) {
          this.sendRoomFrames(entry, outgoing);
        }
        this.resetRoomOnError(entry, 'Pairing rejected');
      },
    };
    this.pendingApprovals.set(pending.pendingId, hostPending);
    this.onPendingPairing?.(hostPending);
  }

  private sendRoomFrames(entry: RoomEntry, frames: Buffer[]): void {
    if (this.useMultiplex) {
      const socket = this.muxSocket;
      if (!socket || socket.readyState !== WebSocket.OPEN) return;
      const prefix = Buffer.from(entry.roomId, 'hex');
      for (const frame of frames) {
        if (socket.readyState !== WebSocket.OPEN) break;
        socket.send(Buffer.concat([prefix, frame]), { binary: true });
      }
      return;
    }
    const socket = entry.socket;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    for (const frame of frames) {
      if (socket.readyState !== WebSocket.OPEN) break;
      socket.send(frame, { binary: true });
    }
  }
}
