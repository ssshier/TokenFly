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
