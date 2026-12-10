import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { AcpClient } from '../packages/acp-client/src/client.ts';

// Starts real agents in isolated empty configuration directories without sending a prompt.
const selected = process.argv[2];
if (selected !== 'codex' && selected !== 'opencode' && selected !== 'pi') {
  console.error('Usage: node scripts/smoke-acp.ts codex|opencode|pi');
  process.exit(2);
}
const temp = await mkdtemp(join(tmpdir(), 'tokenfly-smoke-'));
for (const directory of ['workspace', 'data', 'config', 'cache', 'codex', 'pi']) await mkdir(join(temp, directory));
const env = {
  PATH: `${resolve('node_modules/.bin')}${delimiter}${process.env.PATH ?? ''}`,
  HOME: process.env.HOME,
  USER: process.env.USER,
  TMPDIR: process.env.TMPDIR,
  XDG_DATA_HOME: join(temp, 'data'),
  XDG_CONFIG_HOME: join(temp, 'config'),
  XDG_CACHE_HOME: join(temp, 'cache'),
  CODEX_HOME: join(temp, 'codex'),
  PI_CODING_AGENT_DIR: join(temp, 'pi'),
  PI_SKIP_VERSION_CHECK: '1',
};
const client = new AcpClient({
  cwd: join(temp, 'workspace'), env,
  command: selected === 'codex' ? resolve('node_modules/.bin/codex-acp') : selected === 'pi' ? resolve('node_modules/.bin/openma-pi-acp') : process.env.TOKENFLY_OPENCODE_BIN ?? 'opencode',
  args: selected === 'opencode' ? ['acp'] : selected === 'pi' ? ['--pi-package-dir', resolve('node_modules/@earendil-works/pi-coding-agent')] : [],
});
try {
  const init = await client.initialize() as { protocolVersion?: number };
  if (init.protocolVersion !== 1) throw new Error('ACP v1 was not negotiated');
  console.log(`${selected}: ACP v1 initialization succeeded`);
  try {
    const session = await client.request('session/new', { cwd: join(temp, 'workspace'), mcpServers: [] }, 20_000) as { sessionId?: string };
    if (!session.sessionId) throw new Error('No session ID returned');
    console.log(`${selected}: ACP session creation succeeded`);
  } catch (error) {
    if (error instanceof Error && /auth/i.test(error.message)) {
      console.log(`${selected}: isolated configuration needs authentication before session creation`);
    } else throw error;
  }
} catch (error) {
  console.error(`${selected}: ${error instanceof Error ? error.message : 'ACP startup failed'}`);
  process.exitCode = 1;
} finally {
  client.close();
  await rm(temp, { recursive: true, force: true });
}
