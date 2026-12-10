import { randomBytes } from 'node:crypto';
import { createDevelopmentRelay } from './server.ts';

const index = process.argv.indexOf('--port');
const port = Number(index >= 0 ? process.argv[index + 1] : '8788');
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error('Usage: npm run relay -- [--port 8788]');
  process.exit(2);
}
const token = randomBytes(32).toString('hex');
const relay = createDevelopmentRelay(token);
const server = relay.server;
server.on('error', (error) => { console.error(`Local relay could not start: ${error.message}`); process.exitCode = 1; });
server.listen(port, '127.0.0.1', () => {
  console.log(`Development relay: ws://127.0.0.1:${port}`);
  console.log(`One-process development token: ${token}`);
  console.log('Local transport testing only. Pairing and end-to-end encryption are not implemented.');
});
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => { void relay.close(); });
