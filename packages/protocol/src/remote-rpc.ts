import { isAgentKind } from './agents.ts';

export const REMOTE_PROTOCOL_VERSION = 2;
export const MIN_REMOTE_PROTOCOL_VERSION = 2;
export const MAX_REMOTE_PROTOCOL_VERSION = 2;

export const HOST_PROTOCOL_CAPABILITIES = [
  'sync.delta',
  'history.paged',
  'webrtc.direct',
  'webrtc.trickle',
  'webrtc.trickleBatch',
  'transport.ping',
  'media.chunked',
  'native.import',
  'workspaces.browse',
  'agents.claude',
] as const;

export type ProtocolCapability = typeof HOST_PROTOCOL_CAPABILITIES[number];

export class RemoteRpcProtocolError extends Error {
  readonly code: string;
  readonly requestId?: string;
  readonly details?: Record<string, unknown>;

  constructor(code: string, message: string, options?: { requestId?: string; details?: Record<string, unknown> }) {
    super(message);
    this.name = 'RemoteRpcProtocolError';
    this.code = code;
    this.requestId = options?.requestId;
    this.details = options?.details;
  }
}

const REQUEST_ID_REGEX = /^[A-Za-z0-9_-]{4,128}$/;
const UUID_OR_ID_REGEX = /^[0-9a-f-]{8,64}$/;
const OPERATION_ID_REGEX = /^[A-Za-z0-9_-]{8,128}$/;

export const MEDIA_METHODS = [
  'workspace.fileStat',
  'workspace.readBytes',
  'workspace.thumbnail',
  'session.attachment',
  'workspace.upload.open',
  'workspace.upload.chunk',
  'workspace.upload.commit',
  'workspace.upload.abort',
] as const;

export type RemoteRpcMethod =
  | typeof MEDIA_METHODS[number]
  | 'system.hello'
  | 'transport.ping'
  | 'transport.webrtcConfig'
  | 'transport.webrtcOffer'
  | 'transport.webrtcCandidate'
  | 'transport.webrtcCandidates'
  | 'agents.options'
  | 'workspaces.list'
  | 'workspaces.browse'
  | 'workspaces.register'
  | 'workspaces.remove'
  | 'sessions.list'
  | 'sessions.get'
  | 'sessions.sync'
  | 'sessions.historyPage'
  | 'sessions.discoverNative'
  | 'sessions.importNative'
  | 'sessions.importAllNative'
  | 'sessions.delete'
  | 'sessions.create'
  | 'sessions.setConfig'
  | 'sessions.setPermission'
  | 'sessions.resume'
  | 'sessions.close'
  | 'turns.prompt'
  | 'turns.cancel'
  | 'turns.forceStop'
  | 'approvals.respond'
  | 'workspace.files'
  | 'workspace.file'
  | 'workspace.diff';

export interface RemoteRpcRequest {
  kind: 'request';
  requestId: string;
  method: RemoteRpcMethod;
  params: Record<string, unknown>;
}

export interface RemoteRpcNotification {
  kind: 'notification';
  method: 'transport.webrtcCandidate' | 'transport.webrtcCandidates';
  params: Record<string, unknown>;
}

export interface RemoteRpcResponse {
  kind: 'response';
  requestId: string;
  ok: boolean;
  result?: unknown;
  error?: {
    code: string;
    message: string;
    details?: Record<string, unknown>;
  };
}

export interface HostHelloInfo {
  daemonVersion: string;
  deviceId: string;
  deviceName: string;
  workspace: string;
  workspaces: string[];
  agents: readonly string[];
  capabilities?: readonly string[];
  minClientVersion?: string;
}

export interface NegotiatedHelloResult {
  protocolVersion: number;
  minSupportedVersion: number;
  maxSupportedVersion: number;
  daemonVersion: string;
  deviceId: string;
  deviceName: string;
  workspace: string;
  workspaces: string[];
  agents: string[];
  negotiatedCapabilities: string[];
  capabilities: {
    webrtc: boolean;
    trickleIce: boolean;
  };
  compatibility: {
    status: 'ok' | 'upgrade_recommended';
    minClientVersion: string;
  };
}

export function negotiateProtocolHello(
  params: Record<string, unknown>,
  host: HostHelloInfo,
): NegotiatedHelloResult {
  const clientMin = typeof params.minProtocolVersion === 'number'
    ? params.minProtocolVersion
    : (typeof params.maxProtocolVersion === 'number' ? params.maxProtocolVersion : REMOTE_PROTOCOL_VERSION);
  const clientMax = typeof params.maxProtocolVersion === 'number'
    ? params.maxProtocolVersion
    : (typeof params.minProtocolVersion === 'number' ? params.minProtocolVersion : REMOTE_PROTOCOL_VERSION);
  const low = Math.max(clientMin, MIN_REMOTE_PROTOCOL_VERSION);
  const high = Math.min(clientMax, MAX_REMOTE_PROTOCOL_VERSION);
  if (low > high) {
    throw new RemoteRpcProtocolError(
      'PROTOCOL_VERSION_UNSUPPORTED',
      `Protocol version mismatch: client supports v${clientMin}..v${clientMax}, host supports v${MIN_REMOTE_PROTOCOL_VERSION}..v${MAX_REMOTE_PROTOCOL_VERSION}`,
      {
        details: {
          minSupportedVersion: MIN_REMOTE_PROTOCOL_VERSION,
          maxSupportedVersion: MAX_REMOTE_PROTOCOL_VERSION,
          daemonVersion: host.daemonVersion,
          clientMinVersion: clientMin,
          clientMaxVersion: clientMax,
        },
      },
    );
  }

  const hostCaps = host.capabilities ? [...host.capabilities] : [...HOST_PROTOCOL_CAPABILITIES];
  const hostCapSet = new Set(hostCaps);
  let negotiatedCapabilities: string[];
  if (Array.isArray(params.capabilities)) {
    const seen = new Set<string>();
    negotiatedCapabilities = [];
    for (const raw of params.capabilities) {
      if (typeof raw === 'string' && hostCapSet.has(raw) && !seen.has(raw)) {
        seen.add(raw);
        negotiatedCapabilities.push(raw);
      }
    }
  } else {
    negotiatedCapabilities = hostCaps;
  }

  const negotiatedSet = new Set(negotiatedCapabilities);
  return {
    protocolVersion: high,
    minSupportedVersion: MIN_REMOTE_PROTOCOL_VERSION,
    maxSupportedVersion: MAX_REMOTE_PROTOCOL_VERSION,
    daemonVersion: host.daemonVersion,
    deviceId: host.deviceId,
    deviceName: host.deviceName,
    workspace: host.workspace,
    workspaces: [...host.workspaces],
    agents: [...host.agents],
    negotiatedCapabilities,
    capabilities: {
      webrtc: negotiatedSet.has('webrtc.direct'),
      trickleIce: negotiatedSet.has('webrtc.trickle'),
    },
    compatibility: {
      status: 'ok',
      minClientVersion: host.minClientVersion ?? '0.1.0',
    },
  };
}

export interface RemoteRpcEvent {
  kind: 'event';
  eventId: string;
  sessionId: string;
  revision: number;
  type: 'session.updated' | 'transport.webrtcCandidate';
  payload: Record<string, unknown>;
}

const ALLOWED_METHODS = new Set<string>([
  'system.hello',
  'transport.ping',
  'transport.webrtcConfig',
  'transport.webrtcOffer',
  'transport.webrtcCandidate',
  'transport.webrtcCandidates',
  'agents.options',
  'workspaces.list',
  'workspaces.browse',
  'workspaces.register',
  'workspaces.remove',
  'sessions.list',
  'sessions.get',
  'sessions.sync',
  'sessions.historyPage',
  'sessions.discoverNative',
  'sessions.importNative',
  'sessions.importAllNative',
  'sessions.delete',
  'sessions.create',
  'sessions.setConfig',
  'sessions.setPermission',
  'sessions.resume',
  'sessions.close',
  'turns.prompt',
  'turns.cancel',
  'turns.forceStop',
  'approvals.respond',
  ...MEDIA_METHODS,
  'workspace.files',
  'workspace.file',
  'workspace.diff',
]);

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Expected JSON object');
  }
  return value as Record<string, unknown>;
}

function requireString(obj: Record<string, unknown>, field: string, pattern?: RegExp, maxLength = 65_536): string {
  const value = obj[field];
  if (typeof value !== 'string' || value.length > maxLength) {
    throw new Error(`Invalid field: ${field}`);
  }
  if (pattern && !pattern.test(value)) {
    throw new Error(`Invalid format for field: ${field}`);
  }
  return value;
}

function validateIceCandidateEntry(entry: Record<string, unknown>): void {
  const candidate = requireString(entry, 'candidate', undefined, 2048);
  const sdpMid = requireString(entry, 'sdpMid', undefined, 64);
  if (!candidate.trim() || !sdpMid) throw new Error('Invalid WebRTC ICE candidate');
  if (entry.sdpMLineIndex !== undefined && (typeof entry.sdpMLineIndex !== 'number' || !Number.isInteger(entry.sdpMLineIndex) || entry.sdpMLineIndex < 0 || entry.sdpMLineIndex > 64)) {
    throw new Error('Invalid WebRTC sdpMLineIndex');
  }
}

/** Validates an incoming decrypted RPC request or fire-and-forget notification. */
export function parseRemoteMessage(rawBytes: Uint8Array): RemoteRpcRequest | RemoteRpcNotification {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(rawBytes).toString('utf8'));
  } catch {
    throw new Error('Malformed JSON RPC payload');
  }
  const obj = asRecord(parsed);
  if (obj.kind === 'notification') {
    const method = requireString(obj, 'method', undefined, 64);
    const params = obj.params === undefined ? {} : asRecord(obj.params);
    if (method === 'transport.webrtcCandidate') {
      validateIceCandidateEntry(params);
      return { kind: 'notification', method, params };
    }
    if (method === 'transport.webrtcCandidates') {
      if (!Array.isArray(params.candidates) || params.candidates.length === 0 || params.candidates.length > 64) {
        throw new Error('Invalid WebRTC ICE candidates');
      }
      for (const item of params.candidates) validateIceCandidateEntry(asRecord(item));
      return { kind: 'notification', method, params };
    }
    throw new RemoteRpcProtocolError('METHOD_NOT_SUPPORTED', `Unsupported RPC notification: ${method}`, { details: { method } });
  }
  return parseRemoteRequestObject(obj);
}

/** Validates an incoming decrypted RPC payload at runtime before dispatching to Daemon core. */
export function parseRemoteRequest(rawBytes: Uint8Array): RemoteRpcRequest {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(rawBytes).toString('utf8'));
  } catch {
    throw new Error('Malformed JSON RPC payload');
  }
  return parseRemoteRequestObject(asRecord(parsed));
}

function parseRemoteRequestObject(obj: Record<string, unknown>): RemoteRpcRequest {
  if (obj.kind !== 'request') throw new Error('Expected RPC request');
  const requestId = requireString(obj, 'requestId', REQUEST_ID_REGEX, 128);
  const method = requireString(obj, 'method', undefined, 64);
  if (!ALLOWED_METHODS.has(method)) {
    throw new RemoteRpcProtocolError('METHOD_NOT_SUPPORTED', `Unsupported RPC method: ${method}`, {
      requestId,
      details: { method },
    });
  }
  const params = obj.params === undefined ? {} : asRecord(obj.params);

  switch (method as RemoteRpcMethod) {
    case 'system.hello':
      if (params.minProtocolVersion !== undefined && (typeof params.minProtocolVersion !== 'number' || !Number.isInteger(params.minProtocolVersion) || params.minProtocolVersion < 1 || params.minProtocolVersion > 1000)) {
        throw new Error('Invalid minProtocolVersion');
      }
      if (params.maxProtocolVersion !== undefined && (typeof params.maxProtocolVersion !== 'number' || !Number.isInteger(params.maxProtocolVersion) || params.maxProtocolVersion < 1 || params.maxProtocolVersion > 1000)) {
        throw new Error('Invalid maxProtocolVersion');
      }
      if (typeof params.minProtocolVersion === 'number' && typeof params.maxProtocolVersion === 'number' && params.minProtocolVersion > params.maxProtocolVersion) {
        throw new Error('Invalid protocol version range');
      }
      if (params.clientVersion !== undefined && (typeof params.clientVersion !== 'string' || params.clientVersion.length > 64)) {
        throw new Error('Invalid clientVersion');
      }
      if (params.clientPlatform !== undefined && (typeof params.clientPlatform !== 'string' || params.clientPlatform.length > 32)) {
        throw new Error('Invalid clientPlatform');
      }
      if (params.capabilities !== undefined) {
        if (!Array.isArray(params.capabilities) || params.capabilities.length > 64) {
          throw new Error('Invalid capabilities');
        }
        for (const cap of params.capabilities) {
          if (typeof cap !== 'string' || cap.length === 0 || cap.length > 64) {
            throw new Error('Invalid capability entry');
          }
        }
      }
      break;
    case 'transport.ping':
      if (params.ts !== undefined && (typeof params.ts !== 'number' || !Number.isFinite(params.ts))) {
        throw new Error('Invalid ping timestamp');
      }
      break;
    case 'transport.webrtcConfig':
    case 'workspaces.list':
      break;
    case 'workspaces.browse':
      if (params.path !== undefined && (typeof params.path !== 'string' || params.path.length > 4096)) {
        throw new Error('Invalid workspace path');
      }
      if (params.includeHidden !== undefined && typeof params.includeHidden !== 'boolean') {
        throw new Error('Invalid includeHidden flag');
      }
      break;
    case 'workspaces.register':
    case 'workspaces.remove': {
      const targetPath = requireString(params, 'path', undefined, 4096);
      if (!targetPath.trim()) throw new Error('Invalid workspace path');
      break;
    }
    case 'sessions.list':
      if (params.sinceDeletedAt !== undefined && (typeof params.sinceDeletedAt !== 'number' || !Number.isFinite(params.sinceDeletedAt) || params.sinceDeletedAt < 0)) {
        throw new Error('Invalid sinceDeletedAt');
      }
      break;
    case 'transport.webrtcOffer': {
      const sdp = requireString(params, 'sdp', undefined, 128 * 1024);
      if (!sdp.startsWith('v=0') || !sdp.includes('m=application') || Buffer.byteLength(sdp, 'utf8') > 128 * 1024) {
        throw new Error('Invalid WebRTC offer');
      }
      if (params.trickle !== undefined && typeof params.trickle !== 'boolean') {
        throw new Error('Invalid WebRTC trickle flag');
      }
      if (params.directOnly !== undefined && typeof params.directOnly !== 'boolean') {
        throw new Error('Invalid WebRTC direct-only flag');
      }
      if (params.candidates !== undefined) {
        if (!Array.isArray(params.candidates) || params.candidates.length > 64) {
          throw new Error('Invalid WebRTC ICE candidates');
        }
        for (const item of params.candidates) validateIceCandidateEntry(asRecord(item));
      }
      break;
    }
    case 'transport.webrtcCandidate':
      validateIceCandidateEntry(params);
      break;
    case 'transport.webrtcCandidates': {
      if (!Array.isArray(params.candidates) || params.candidates.length === 0 || params.candidates.length > 64) {
        throw new Error('Invalid WebRTC ICE candidates');
      }
      for (const item of params.candidates) validateIceCandidateEntry(asRecord(item));
      break;
    }
    case 'workspace.diff':
      if (params.workspace !== undefined && (typeof params.workspace !== 'string' || params.workspace.length > 4096)) {
        throw new Error('Invalid workspace');
      }
      break;
    case 'agents.options': {
      const agent = requireString(params, 'agent', undefined, 32);
      if (!isAgentKind(agent)) throw new Error('Unsupported agent');
      if (params.workspace !== undefined && (typeof params.workspace !== 'string' || params.workspace.length > 4096)) {
        throw new Error('Invalid workspace');
      }
      if (params.refresh !== undefined && typeof params.refresh !== 'boolean') {
        throw new Error('Invalid refresh flag');
      }
      break;
    }
    case 'sessions.get':
    case 'sessions.resume':
    case 'sessions.close':
    case 'sessions.delete':
    case 'turns.cancel':
    case 'turns.forceStop':
      requireString(params, 'sessionId', UUID_OR_ID_REGEX, 64);
      break;
    case 'sessions.sync':
      requireString(params, 'sessionId', UUID_OR_ID_REGEX, 64);
      if (params.knownEpoch !== undefined && (typeof params.knownEpoch !== 'number' || !Number.isInteger(params.knownEpoch) || params.knownEpoch < 1)) {
        throw new Error('Invalid knownEpoch');
      }
      if (params.afterRevision !== undefined && (typeof params.afterRevision !== 'number' || !Number.isInteger(params.afterRevision) || params.afterRevision < 0)) {
        throw new Error('Invalid afterRevision');
      }
      if (params.pageSize !== undefined && (typeof params.pageSize !== 'number' || !Number.isInteger(params.pageSize) || params.pageSize < 1 || params.pageSize > 100)) {
        throw new Error('Invalid pageSize');
      }
      break;
    case 'sessions.historyPage':
      requireString(params, 'sessionId', UUID_OR_ID_REGEX, 64);
      if (typeof params.projectionEpoch !== 'number' || !Number.isInteger(params.projectionEpoch) || params.projectionEpoch < 1) {
        throw new Error('Invalid projectionEpoch');
      }
      if (typeof params.beforeSequence !== 'number' || !Number.isInteger(params.beforeSequence) || params.beforeSequence < 0) {
        throw new Error('Invalid beforeSequence');
      }
      if (params.limit !== undefined && (typeof params.limit !== 'number' || !Number.isInteger(params.limit) || params.limit < 1 || params.limit > 100)) {
        throw new Error('Invalid limit');
      }
      break;
    case 'sessions.discoverNative':
    case 'sessions.importAllNative':
      if (params.agent !== undefined) {
        const agent = requireString(params, 'agent', undefined, 32);
        if (!isAgentKind(agent)) throw new Error('Unsupported agent');
      }
      if (params.workspace !== undefined && (typeof params.workspace !== 'string' || params.workspace.length > 4096)) {
        throw new Error('Invalid workspace');
      }
      if (params.refresh !== undefined && typeof params.refresh !== 'boolean') {
        throw new Error('Invalid refresh flag');
      }
      break;
    case 'sessions.importNative': {
      const agent = requireString(params, 'agent', undefined, 32);
      if (!isAgentKind(agent)) throw new Error('Unsupported agent');
      const agentSessionId = requireString(params, 'agentSessionId', undefined, 256);
      if (!agentSessionId) throw new Error('Invalid agentSessionId');
      const ws = requireString(params, 'workspace', undefined, 4096);
      if (!ws) throw new Error('Invalid workspace');
      if (params.title !== undefined && (typeof params.title !== 'string' || params.title.length > 200)) {
        throw new Error('Invalid title');
      }
      if (params.updatedAt !== undefined && (typeof params.updatedAt !== 'number' || !Number.isFinite(params.updatedAt) || params.updatedAt <= 0)) {
        throw new Error('Invalid updatedAt');
      }
      break;
    }
    case 'sessions.create': {
      const agent = requireString(params, 'agent', undefined, 32);
      if (!isAgentKind(agent)) throw new Error('Unsupported agent');
      requireString(params, 'operationId', OPERATION_ID_REGEX, 128);
      if (params.workspace !== undefined && (typeof params.workspace !== 'string' || params.workspace.length > 4096)) {
        throw new Error('Invalid workspace');
      }
      if (params.config !== undefined) {
        const cfg = asRecord(params.config);
        const entries = Object.entries(cfg);
        if (entries.length > 16) throw new Error('Too many config overrides');
        for (const [key, val] of entries) {
          if (!key || key.length > 64 || typeof val !== 'string' || val.length > 256) {
            throw new Error('Invalid config override');
          }
        }
      }
      if (params.permissionMode !== undefined && !['default', 'auto_approve', 'read_only', 'full_access'].includes(String(params.permissionMode))) {
        throw new Error('Invalid permissionMode');
      }
      break;
    }
    case 'sessions.setConfig':
      requireString(params, 'sessionId', UUID_OR_ID_REGEX, 64);
      requireString(params, 'configId', undefined, 64);
      requireString(params, 'value', undefined, 256);
      break;
    case 'sessions.setPermission': {
      requireString(params, 'sessionId', UUID_OR_ID_REGEX, 64);
      const mode = requireString(params, 'mode', undefined, 32);
      if (!['default', 'auto_approve', 'read_only', 'full_access'].includes(mode)) {
        throw new Error('Invalid permission mode');
      }
      break;
    }
    case 'turns.prompt':
      requireString(params, 'sessionId', UUID_OR_ID_REGEX, 64);
      requireString(params, 'operationId', OPERATION_ID_REGEX, 128);
      if (typeof params.text !== 'string' || Buffer.byteLength(params.text, 'utf8') > 64 * 1024) {
        throw new Error('Invalid prompt text');
      }
      if (params.attachments !== undefined) {
        if (!Array.isArray(params.attachments) || params.attachments.length > 5) {
          throw new Error('Invalid attachments');
        }
        for (const item of params.attachments) {
          const att = asRecord(item);
          if (att.uploadId !== undefined) {
            requireString(att, 'uploadId', UUID_OR_ID_REGEX, 64);
            continue;
          }
          requireString(att, 'name', undefined, 255);
          requireString(att, 'mimeType', undefined, 128);
          requireString(att, 'dataBase64', undefined, 3_000_000);
        }
      }
      break;
    case 'approvals.respond':
      requireString(params, 'sessionId', UUID_OR_ID_REGEX, 64);
      requireString(params, 'approvalId', UUID_OR_ID_REGEX, 64);
      if (typeof params.optionId !== 'string' || params.optionId.length < 1 || params.optionId.length > 256) {
        throw new Error('Invalid optionId');
      }
      break;
    case 'workspace.upload.open':
    case 'workspace.upload.chunk':
    case 'workspace.upload.commit':
    case 'workspace.upload.abort':
      requireString(params, 'sessionId', UUID_OR_ID_REGEX, 64);
      if (method !== 'workspace.upload.open') requireString(params, 'uploadId', UUID_OR_ID_REGEX, 64);
      if (method === 'workspace.upload.chunk') requireString(params, 'dataBase64', undefined, 700_000);
      break;
    case 'workspace.fileStat':
    case 'workspace.readBytes':
    case 'workspace.thumbnail':
    case 'session.attachment':
      if (params.sessionId !== undefined) requireString(params, 'sessionId', UUID_OR_ID_REGEX, 64);
      if (params.attachmentId !== undefined || method === 'session.attachment') {
        requireString(params, 'sessionId', UUID_OR_ID_REGEX, 64);
        requireString(params, 'attachmentId', UUID_OR_ID_REGEX, 64);
      } else {
        requireString(params, 'path', undefined, 4096);
        if (params.workspace !== undefined) requireString(params, 'workspace', undefined, 4096);
      }
      break;
    case 'workspace.files':
      if (params.path !== undefined && (typeof params.path !== 'string' || params.path.length > 4096)) {
        throw new Error('Invalid workspace path');
      }
      if (params.workspace !== undefined && (typeof params.workspace !== 'string' || params.workspace.length > 4096)) {
        throw new Error('Invalid workspace');
      }
      break;
    case 'workspace.file':
      requireString(params, 'path', undefined, 4096);
      if (params.workspace !== undefined && (typeof params.workspace !== 'string' || params.workspace.length > 4096)) {
        throw new Error('Invalid workspace');
      }
      break;
  }

  return {
    kind: 'request',
    requestId,
    method: method as RemoteRpcMethod,
    params,
  };
}
