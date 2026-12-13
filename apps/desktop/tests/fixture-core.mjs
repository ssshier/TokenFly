import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDevServer } from '../../tokenfly/src/server.ts';
import { SessionManager } from '../../../packages/core/src/sessions.ts';
import { EncryptedStore } from '../../../packages/storage/src/encrypted-store.ts';

const workspace = process.env.TOKENFLY_TEST_WORKSPACE;
const dataDir = process.env.TOKENFLY_DATA_DIR;
const key = Buffer.from(process.env.TOKENFLY_STORAGE_KEY, 'base64');
const agent = fileURLToPath(new URL('../../../tests/fixtures/fake-agent.mjs', import.meta.url));
const command = { command: process.execPath, args: [agent, 'skills'] };
const store = new EncryptedStore(dataDir, key);
const manager = new SessionManager({ workspace, store, commands: { codex: command, claude: command, opencode: command, pi: command, omp: command } });
const token = randomBytes(32).toString('hex');
const server = createDevServer(manager, token, { allowDesktopOrigins: true });

server.listen(0, '127.0.0.1', () => {
  writeFileSync(join(dataDir, 'fixture.pid'), String(process.pid));
  console.log(JSON.stringify({
    event: 'ready', port: server.address().port, token, platform: process.platform,
    workspace, workspaces: [workspace], dataDir, relayEnabled: false,
  }));
});

process.on('SIGTERM', () => {
  server.close();
  manager.close();
});
