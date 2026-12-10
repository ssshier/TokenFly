import { createAuthenticatedDevelopmentRelay } from '../../apps/relay/src/authenticated.ts';

// Public fixture credential; all state is in memory and contains only test keys.
const relay = createAuthenticatedDevelopmentRelay({ adminToken: 'f'.repeat(64) });
relay.server.listen(8789, '127.0.0.1', () => console.log('Android relay authentication fixture ready'));
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => { void relay.close(); });
