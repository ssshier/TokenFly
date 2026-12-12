export type RelayRole = 'a' | 'b';

const HEX_16 = /^[0-9a-f]{32}$/;
const HEX_32 = /^[0-9a-f]{64}$/;
const P256_PUBLIC = /^04[0-9a-f]{128}$/;

/** Fixed-width ASCII fields make the signed representation unambiguous across runtimes. */
export function registrationProof(relayId: string, endpointId: string, publicKey: string, challengeId: string, nonce: string): Buffer {
  if (!HEX_16.test(relayId) || !HEX_16.test(endpointId) || !P256_PUBLIC.test(publicKey) || !HEX_16.test(challengeId) || !HEX_32.test(nonce)) throw new Error('Invalid proof fields');
  return Buffer.from(`tokenfly-relay-v1\n${relayId}\nregister\n${endpointId}\n${publicKey}\n${challengeId}\n${nonce}\n`, 'ascii');
}

export function connectionProof(relayId: string, endpointId: string, roomId: string, role: RelayRole, challengeId: string, nonce: string): Buffer {
  if (!HEX_16.test(relayId) || !HEX_16.test(endpointId) || !HEX_16.test(roomId) || !['a', 'b'].includes(role) || !HEX_16.test(challengeId) || !HEX_32.test(nonce)) throw new Error('Invalid proof fields');
  return Buffer.from(`tokenfly-relay-v1\n${relayId}\nconnect\n${endpointId}\n${roomId}\n${role}\n${challengeId}\n${nonce}\n`, 'ascii');
}

/** Stateless signed WSS connection proof (eliminates the extra HTTP /v1/connections/challenge RTT). */
export function directConnectionProof(relayId: string, endpointId: string, roomId: string, role: RelayRole, timestampSec: number, clientNonce: string): Buffer {
  if (!HEX_16.test(relayId) || !HEX_16.test(endpointId) || !HEX_16.test(roomId) || !['a', 'b'].includes(role) || !Number.isSafeInteger(timestampSec) || timestampSec <= 0 || !HEX_16.test(clientNonce)) {
    throw new Error('Invalid direct proof fields');
  }
  return Buffer.from(`tokenfly-relay-v1\n${relayId}\nconnect-direct\n${endpointId}\n${roomId}\n${role}\n${timestampSec}\n${clientNonce}\n`, 'ascii');
}

/** Stateless signed proof for Host single-WSS multiplexed connection (/v1/host/multiplex). */
export function multiplexConnectionProof(relayId: string, endpointId: string, timestampSec: number, clientNonce: string): Buffer {
  if (!HEX_16.test(relayId) || !HEX_16.test(endpointId) || !Number.isSafeInteger(timestampSec) || timestampSec <= 0 || !HEX_16.test(clientNonce)) {
    throw new Error('Invalid multiplex proof fields');
  }
  return Buffer.from(`tokenfly-relay-v1\n${relayId}\nmultiplex\n${endpointId}\n${timestampSec}\n${clientNonce}\n`, 'ascii');
}

/** Stateless signed proof for fetching centralized ICE/TURN configuration from the Relay. */
export function iceConfigProof(relayId: string, endpointId: string, timestampSec: number, clientNonce: string): Buffer {
  if (!HEX_16.test(relayId) || !HEX_16.test(endpointId) || !Number.isSafeInteger(timestampSec) || timestampSec <= 0 || !HEX_16.test(clientNonce)) {
    throw new Error('Invalid ICE config proof fields');
  }
  return Buffer.from(`tokenfly-relay-v1\n${relayId}\nice-config\n${endpointId}\n${timestampSec}\n${clientNonce}\n`, 'ascii');
}
