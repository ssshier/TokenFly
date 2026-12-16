import type { RelayRole } from './crypto.ts';

export const SERVER_SHUTDOWN_CLOSE_CODE = 4012;
export const SERVER_SHUTDOWN_CLOSE_REASON = 'SERVER_SHUTDOWN';
export const SLOW_CONSUMER_CLOSE_CODE = 4008;
export const SLOW_CONSUMER_CLOSE_REASON = 'SLOW_CONSUMER';

export const DROPPED_ROOM_TTL_MS = 60_000;
export const MAX_DROPPED_ROOMS = 4_096;
export const MAX_RATE_BUCKETS = 4_096;
export const MAX_PAIRING_GRANTS = 1_000;
export const MAX_PAIRING_GRANT_TTL_MS = 300_000;
export const DIRECT_AUTH_WINDOW_MS = 30_000;
export const USED_NONCE_TTL_MS = 65_000;
export const MAX_USED_NONCES = 8_192;
export const MAX_RELAY_FRAME_BYTES = 60 * 1024;
export const MULTIPLEX_ROOM_ID_BYTES = 16;
export const MAX_MULTIPLEX_ROOMS = 1_024;
export const MAX_MULTIPLEX_CONTROL_BYTES = 16_384;

export type RegisterChallengeInput = {
  purpose: 'register';
  endpointId: string;
  publicKey: string;
  accountId?: string;
  deviceId?: string;
  deviceRole?: 'host' | 'client';
  label?: string;
  enrollmentToken?: string;
  pairingGrantHash?: string;
};

export type ConnectChallengeInput = {
  purpose: 'connect';
  endpointId: string;
  roomId: string;
  role: RelayRole;
};

export type ChallengeInput = RegisterChallengeInput | ConnectChallengeInput;

export type ChallengeRecord = (RegisterChallengeInput | ConnectChallengeInput) & {
  id: string;
  nonce: string;
  wallDeadline: number;
};

export interface RelayPresenceSnapshot {
  onlineEndpoints: string[];
  activeRooms: number;
}

/**
 * Runtime-agnostic control plane for ephemeral real-time relay state
 * (challenges, pairing grants, replay nonces, rate limits, online presence, kicks).
 *
 * On VPS/Node, this can be backed by in-process Maps.
 * On Cloudflare Workers, this talks to the singleton RelayHubDO Durable Object.
 */
export interface RelayHubControl {
  allowRate(bucketKey: string, limitPerMin: number): Promise<boolean>;
  issueChallenge(input: ChallengeInput): Promise<{ id: string; nonce: string; expiresInMs: number }>;
  takeChallenge(id: string): Promise<ChallengeRecord | undefined>;
  createPairingGrant(ttlMs: number, accountId?: string): Promise<{ pairingToken: string; expiresInMs: number }>;
  validatePairingGrant(rawToken: string): Promise<{ grantHash: string; accountId?: string } | undefined>;
  hasValidPairingGrant(grantHash: string): Promise<boolean>;
  consumePairingGrant(grantHash: string): Promise<boolean>;
  consumeReplayNonce(endpointId: string, nonce: string): Promise<boolean>;
  terminateEndpoint(endpointId: string, accountId?: string): Promise<void>;
  getPresence(): Promise<RelayPresenceSnapshot>;
}
