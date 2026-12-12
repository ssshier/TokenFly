import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import type { AgentKind, PermissionMode, PromptAttachment, SessionManager } from '../../../packages/core/src/sessions.ts';
import { AGENT_IDS } from '../../../packages/protocol/src/agents.ts';
import {
  PairingManager,
  encodePairingQrUri,
  type DaemonE2eeSession,
  type PairedClientRecord,
  type PairingQrPayload,
  type PendingPairing,
} from '../../../packages/crypto/src/index.ts';
import {
  REMOTE_PROTOCOL_VERSION,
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
import { WebRtcAcceptor, type WebRtcIceServer } from '../../../packages/transport/src/webrtc.ts';

const MAX_CLIENT_BUFFER_BYTES = 4 * 1024 * 1024;
const DEFAULT_RECONNECT_BASE_MS = 1_000;
const MAX_RECONNECT_MS = 30_000;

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

  async dispatch(request: RemoteRpcRequest): Promise<RemoteRpcResponse> {
    try {
      const result = await this.execute(request);
      return { kind: 'response', requestId: request.requestId, ok: true, result };
    } catch (error) {
      const message = error instanceof Error ? error.message.slice(0, 300) : 'Request failed';
      const code = message === 'Session not found' ? 'NOT_FOUND' : 'BAD_REQUEST';
      return { kind: 'response', requestId: request.requestId, ok: false, error: { code, message } };
    }
  }

  private async execute(request: RemoteRpcRequest): Promise<unknown> {
    const p = request.params;
    switch (request.method) {
      case 'system.hello':
        return {
          protocolVersion: REMOTE_PROTOCOL_VERSION,
          daemonVersion: '0.1.0-dev',
          deviceId: this.deviceId,
          deviceName: hostname(),
          workspace: this.manager.workspace,
          workspaces: this.manager.listWorkspaces(),
          agents: AGENT_IDS,
          capabilities: { webrtc: true },
        };
      case 'transport.webrtcConfig':
      case 'transport.webrtcOffer':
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
  private readonly iceServers: WebRtcIceServer[];
  private readonly iceProvider?: (clientId: string) => WebRtcIceServer[];
  private readonly rooms = new Map<string, RoomEntry>();
  private readonly pendingApprovals = new Map<string, HostPendingPairing>();
  private readonly unsubscribeManager: () => void;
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
        if (!room.session || room.session.getPhase() !== 'authorized' || !room.socket || room.socket.readyState !== WebSocket.OPEN) {
          continue;
        }
        if (room.socket.bufferedAmount > MAX_CLIENT_BUFFER_BYTES) {
          this.onLog?.(`Client buffer exceeded on room ${room.roomId}; resetting subscription`);
          room.socket.terminate();
          continue;
        }
        try {
          this.sendFrames(room.socket, room.session.sendBusinessMessage(bytes));
        } catch {
          room.session.close();
          room.socket.terminate();
        }
      }
    });
  }

  /** Opens reconnect rooms for all existing non-revoked paired clients. */
  start(): void {
    if (this.closed) throw new Error('Relay bridge is closed');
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

  async createOneScanPairingInvite(adminToken: string, ttlMs = 300_000): Promise<{ qr: PairingQrPayload; uri: string }> {
    if (this.closed) throw new Error('Relay bridge is closed');
    const enrollmentToken = await this.relayClient.createPairingEnrollment(adminToken, ttlMs);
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
      if (room.session?.getPhase() === 'authorized' && room.socket?.readyState === WebSocket.OPEN) {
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

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.unsubscribeManager();
    this.pendingApprovals.clear();
    for (const roomId of [...this.rooms.keys()]) {
      this.closeRoom(roomId);
    }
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
      retryAttempt: 0,
      closed: false,
    };
    this.rooms.set(roomId, entry);
    void this.connectRoom(entry);
    return entry;
  }

  private closeRoom(roomId: string): void {
    const entry = this.rooms.get(roomId);
    if (!entry) return;
    entry.closed = true;
    if (entry.reconnectTimer) clearTimeout(entry.reconnectTimer);
    if (entry.expiryTimer) clearTimeout(entry.expiryTimer);
    this.closeDirect(entry);
    entry.session?.close();
    entry.socket?.terminate();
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
      entry.session = this.pairing.openSession(entry.mode);

      socket.on('open', () => {
        entry.retryAttempt = 0;
      });

      socket.on('message', (data, isBinary) => {
        if (!isBinary) {
          this.handleControlText(entry, String(data));
          return;
        }
        const frame = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
        void this.handleBinaryFrame(entry, socket, frame);
      });

      socket.on('close', (code) => {
        if (entry.socket === socket) {
          entry.socket = null;
        }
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
      if (msg.type === 'peer-offline') {
        if (entry.mode === 'pairing' && entry.session?.getPhase() === 'authorized') {
          this.closeRoom(entry.roomId);
          return;
        }
        entry.session?.close();
        entry.session = this.pairing.openSession(entry.mode);
      }
    } catch {
      // Ignore unrecognized relay control messages.
    }
  }

  private async handleBinaryFrame(entry: RoomEntry, socket: WebSocket, frame: Buffer): Promise<void> {
    const session = entry.session;
    if (!session || session.getPhase() === 'closed') return;
    try {
      const result = session.receiveFrame(frame);
      this.sendFrames(socket, result.outgoing);

      if (result.pendingPairing) {
        if (entry.autoApprove && result.pendingPairing.inviteId === entry.inviteId) {
          const { record, outgoing } = result.pendingPairing.confirm();
          this.sendFrames(socket, outgoing);
          this.ensureRoom(record.roomId, 'reconnect');
          this.onLog?.('Device paired successfully.');
        } else if (entry.autoApprove) {
          this.sendFrames(socket, result.pendingPairing.reject('Pairing invite does not match this room'));
          socket.close(1008, 'Pairing invite mismatch');
        } else {
          this.registerPendingPairing(entry, socket, result.pendingPairing);
        }
      }

      if (result.businessMessage) {
        const request = parseRemoteRequest(result.businessMessage);
        const response = await this.dispatchRelayRequest(entry, request);
        if (session.getPhase() === 'authorized' && socket.readyState === WebSocket.OPEN) {
          this.sendFrames(socket, session.sendBusinessMessage(Buffer.from(JSON.stringify(response), 'utf8')));
        }
      }
    } catch (error) {
      this.onLog?.(`E2EE session closed on room ${entry.roomId}: ${error instanceof Error ? error.message : 'Invalid frame'}`);
      session.close();
      socket.close(1008, 'E2EE validation failed');
    }
  }

  private async dispatchRelayRequest(entry: RoomEntry, request: RemoteRpcRequest): Promise<RemoteRpcResponse> {
    if (request.method !== 'transport.webrtcConfig' && request.method !== 'transport.webrtcOffer') return this.dispatcher.dispatch(request);
    let negotiatingDirect: DirectEntry | undefined;
    try {
      const relaySession = entry.session;
      const clientId = relaySession?.getAuthorizedClient()?.clientId;
      if (!relaySession || relaySession.getPhase() !== 'authorized' || !clientId) throw new Error('Pairing authorization required');
      const currentIceServers = this.iceProvider ? this.iceProvider(clientId) : this.iceServers;
      if (request.method === 'transport.webrtcConfig') {
        return { kind: 'response', requestId: request.requestId, ok: true, result: { iceServers: currentIceServers } };
      }
      this.closeDirect(entry);
      const direct: DirectEntry = { peer: null, session: this.pairing.openSession('reconnect'), expectedClientId: clientId };
      negotiatingDirect = direct;
      entry.direct = direct;
      const peer = await WebRtcAcceptor.create(
        currentIceServers,
        (frame) => { void this.handleDirectFrame(entry, direct, frame); },
        () => { if (entry.direct === direct) this.closeDirect(entry); },
      );
      if (entry.closed || entry.direct !== direct || entry.session !== relaySession) {
        peer.close();
        throw new Error('WebRTC negotiation expired');
      }
      direct.peer = peer;
      const answer = await peer.accept(String(request.params.sdp));
      if (entry.closed || entry.direct !== direct || entry.session !== relaySession) throw new Error('WebRTC negotiation expired');
      return { kind: 'response', requestId: request.requestId, ok: true, result: { sdp: answer } };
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
        const request = parseRemoteRequest(result.businessMessage);
        const response = await this.dispatcher.dispatch(request);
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

  private registerPendingPairing(entry: RoomEntry, socket: WebSocket, pending: PendingPairing): void {
    const hostPending: HostPendingPairing = {
      pendingId: pending.pendingId,
      clientId: pending.clientId,
      clientName: pending.clientName,
      clientPublicKey: pending.clientPublicKey,
      verificationCode: pending.verificationCode,
      expiresAt: pending.expiresAt,
      accept: () => {
        this.pendingApprovals.delete(pending.pendingId);
        const { record, outgoing } = pending.confirm();
        if (socket.readyState === WebSocket.OPEN) {
          this.sendFrames(socket, outgoing);
        }
        // Start listening on the newly paired client's dedicated reconnect room immediately.
        this.ensureRoom(record.roomId, 'reconnect');
        return record;
      },
      reject: (reason?: string) => {
        this.pendingApprovals.delete(pending.pendingId);
        const outgoing = pending.reject(reason);
        if (socket.readyState === WebSocket.OPEN && outgoing.length > 0) {
          this.sendFrames(socket, outgoing);
        }
        socket.close(1008, 'Pairing rejected');
      },
    };
    this.pendingApprovals.set(pending.pendingId, hostPending);
    this.onPendingPairing?.(hostPending);
  }

  private sendFrames(socket: WebSocket, frames: Buffer[]): void {
    for (const frame of frames) {
      if (socket.readyState !== WebSocket.OPEN) break;
      socket.send(frame, { binary: true });
    }
  }
}
