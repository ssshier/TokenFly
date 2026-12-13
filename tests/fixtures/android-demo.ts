import sharp from 'sharp';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionManager } from '../../packages/core/src/sessions.ts';
import { createDevServer } from '../../apps/tokenfly/src/server.ts';

// Test-only server: fixed public token and fake agent, never use with real data.
const fixture = fileURLToPath(new URL('./fake-agent.mjs', import.meta.url));
const command = { command: process.execPath, args: process.argv.includes('--ignore-cancel') ? [fixture, 'ignore-term'] : [fixture] };
const workspace = mkdtempSync(join(tmpdir(), 'tokenfly-android-demo-'));
mkdirSync(join(workspace, 'src'));
await sharp({ create: { width: 900, height: 480, channels: 3, background: '#3a83f7' } })
  .png().toFile(join(workspace, 'sample.png'));
await sharp({ create: { width: 320, height: 640, channels: 3, background: '#10a37f' } })
  .png().toFile(join(workspace, 'second.png'));
writeFileSync(join(workspace, 'README.md'), '# TokenFly 演示\n\n这是用于界面验证的临时文件。\n');
writeFileSync(join(workspace, 'src', 'app.ts'), 'export const status = "ready";\n');
const gitEnv = { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0' };
execFileSync('git', ['init', '-q', workspace], { env: gitEnv });
execFileSync('git', ['-C', workspace, 'add', '.'], { env: gitEnv });
execFileSync('git', ['-C', workspace, '-c', 'user.name=TokenFly Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture'], { env: gitEnv });
writeFileSync(join(workspace, 'src', 'app.ts'), 'export const status = "running";\n');
const manager = new SessionManager({ workspace, commands: { codex: command, claude: command, opencode: command, pi: command, omp: command } });
const server = createDevServer(manager, 'f'.repeat(64));
server.listen(8787, '127.0.0.1', () => console.log('Android test fixture ready'));
process.on('SIGINT', () => { server.closeAllConnections(); server.close(); manager.close(); rmSync(workspace, { recursive: true, force: true }); });
