import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { AcpClient } from '../../packages/acp-client/src/client.ts';

test('closing an unresponsive agent escalates to killing its direct process', async (t) => {
  const fixture = fileURLToPath(new URL('../fixtures/fake-agent.mjs', import.meta.url));
  const client = new AcpClient({ command: process.execPath, args: [fixture, 'ignore-term'], cwd: process.cwd() });
  t.after(() => { if (client.child.exitCode === null && client.child.signalCode === null) client.child.kill('SIGKILL'); });
  await client.initialize();
  const exited = once(client.child, 'exit', { signal: AbortSignal.timeout(5000) });
  client.close();
  const [, signal] = await exited;
  assert.equal(signal, 'SIGKILL');
});
