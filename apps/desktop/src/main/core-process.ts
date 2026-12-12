import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { app, safeStorage } from 'electron';

export interface CoreReadyInfo {
  port: number;
  token: string;
  platform: string;
  workspace: string;
  workspaces: string[];
  dataDir: string | null;
  relayEnabled: boolean;
}

const SAFE_KEY_FILE = 'desktop-storage.key.enc';

function resolveSafeStorageKey(dataDir: string): string | undefined {
  if (process.env.TOKENFLY_STORAGE_KEY?.trim()) return process.env.TOKENFLY_STORAGE_KEY.trim();
  // Respect an existing plain storage.key if user already initialized via CLI.
  if (existsSync(join(dataDir, 'storage.key'))) return undefined;
  if (!safeStorage.isEncryptionAvailable()) return undefined;

  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const encPath = join(dataDir, SAFE_KEY_FILE);
  if (existsSync(encPath)) {
    try {
      const decrypted = safeStorage.decryptString(readFileSync(encPath)).trim();
      if (decrypted) return decrypted;
    } catch {
      return undefined;
    }
  }
  const keyBase64 = randomBytes(32).toString('base64');
  const encrypted = safeStorage.encryptString(keyBase64);
  writeFileSync(encPath, encrypted, { mode: 0o600 });
  return keyBase64;
}

function resolveCoreEntryPath(): string {
  if (process.env.TOKENFLY_CORE_ENTRY) return process.env.TOKENFLY_CORE_ENTRY;
  const candidates = [
    ...(app.isPackaged ? [join(process.resourcesPath, 'tokenfly-core/apps/tokenfly/src/cli.ts')] : []),
    // In monorepo dev/build: apps/desktop/out/main -> ../../../tokenfly/src/cli.ts
    resolve(__dirname, '../../../tokenfly/src/cli.ts'),
    resolve(process.cwd(), '../tokenfly/src/cli.ts'),
    resolve(process.cwd(), 'apps/tokenfly/src/cli.ts'),
  ];
  const found = candidates.find((p) => existsSync(p));
  if (!found) {
    throw new Error(`TokenFly core entry not found. Checked:\n${candidates.join('\n')}`);
  }
  return found;
}

function resolveNodeRuntime(): { binary: string; runAsNode: boolean } {
  if (process.env.TOKENFLY_NODE_BIN) {
    return { binary: process.env.TOKENFLY_NODE_BIN, runAsNode: false };
  }
  const electronNodeMajor = Number(process.versions.node.split('.')[0]);
  if (app.isPackaged || electronNodeMajor >= 24) {
    return { binary: process.execPath, runAsNode: true };
  }
  return { binary: 'node', runAsNode: false };
}

export class TokenFlyCoreManager {
  private child: ChildProcess | null = null;
  private readyInfo: CoreReadyInfo | null = null;
  private starting: Promise<CoreReadyInfo> | null = null;

  getConnection(): CoreReadyInfo | null {
    return this.child && this.child.exitCode === null && this.child.signalCode === null
      ? this.readyInfo
      : null;
  }

  async start(): Promise<CoreReadyInfo> {
    const connection = this.getConnection();
    if (connection) return connection;
    if (this.starting) return this.starting;
    this.starting = this.startCore();
    try {
      return await this.starting;
    } finally {
      this.starting = null;
    }
  }

  private async startCore(): Promise<CoreReadyInfo> {
    this.stop();

    const entryPath = resolveCoreEntryPath();
    const defaultDataDir = join(homedir(), '.tokenfly');
    const dataDir = process.env.TOKENFLY_DATA_DIR?.trim() || defaultDataDir;
    const configPath = process.env.TOKENFLY_CONFIG?.trim() || join(defaultDataDir, 'config.toml');
    const runtime = resolveNodeRuntime();
    const args = [entryPath, 'start', '--port', '0', '--json-ready', '--no-interactive'];

    // Ensure first-time desktop launch works seamlessly even before `tokenfly init`.
    if (!existsSync(configPath)) {
      args.push('--workspace', homedir());
    }

    const storageKey = resolveSafeStorageKey(dataDir);
    const extraPaths = process.platform === 'win32'
      ? []
      : [
          join(homedir(), '.opencode', 'bin'),
          join(homedir(), '.local', 'bin'),
          join(homedir(), '.bun', 'bin'),
          join(homedir(), '.cargo', 'bin'),
          join(homedir(), '.npm-global', 'bin'),
          '/opt/homebrew/bin',
          '/usr/local/bin',
        ].filter((dir) => existsSync(dir));
    const currentPath = process.env.PATH ?? '';
    const mergedPath = extraPaths.length > 0
      ? [...new Set([...currentPath.split(':').filter(Boolean), ...extraPaths])].join(':')
      : currentPath;
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...(runtime.runAsNode ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
      ...(mergedPath ? { PATH: mergedPath } : {}),
      ...(storageKey ? { TOKENFLY_STORAGE_KEY: storageKey } : {}),
    };

    const child = spawn(runtime.binary, args, {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: process.platform === 'win32',
    });
    this.child = child;

    const stderrLines: string[] = [];
    if (child.stderr) {
      const errRl = createInterface({ input: child.stderr });
      errRl.on('line', (line) => {
        stderrLines.push(line);
        if (stderrLines.length > 40) stderrLines.shift();
        console.error(`[tokenfly-core] ${line}`);
      });
    }

    let receivedReady = false;
    let ready: CoreReadyInfo;
    try {
      ready = await new Promise<CoreReadyInfo>((resolveReady, rejectReady) => {
        const timeout = setTimeout(() => {
          rejectReady(new Error(`TokenFly core timed out waiting for ready handshake.\n${stderrLines.join('\n')}`));
        }, 20_000);

        child.once('error', (error) => {
          clearTimeout(timeout);
          rejectReady(error);
        });

        child.once('exit', (code, signal) => {
          clearTimeout(timeout);
          if (this.child === child) {
            this.child = null;
            this.readyInfo = null;
          }
          if (!receivedReady) {
            rejectReady(new Error(`TokenFly core exited early (code=${code}, signal=${signal}).\n${stderrLines.join('\n')}`));
          }
        });

        if (child.stdout) {
          const outRl = createInterface({ input: child.stdout });
          outRl.on('line', (line) => {
            const trimmed = line.trim();
            if (!trimmed.startsWith('{')) return;
            try {
              const parsed = JSON.parse(trimmed) as Partial<CoreReadyInfo> & { event?: string };
              if (parsed.event === 'ready' && typeof parsed.port === 'number' && typeof parsed.token === 'string') {
                receivedReady = true;
                clearTimeout(timeout);
                outRl.close();
                resolveReady({
                  port: parsed.port,
                  token: parsed.token,
                  platform: parsed.platform ?? process.platform,
                  workspace: parsed.workspace ?? homedir(),
                  workspaces: Array.isArray(parsed.workspaces) ? parsed.workspaces : [],
                  dataDir: parsed.dataDir ?? null,
                  relayEnabled: parsed.relayEnabled === true,
                });
              }
            } catch {
              // Ignore non-JSON lines.
            }
          });
        }
      });
    } catch (error) {
      if (this.child === child) this.stop();
      throw error;
    }

    if (this.child !== child || child.exitCode !== null || child.signalCode !== null) {
      throw new Error('TokenFly core exited before the connection was established');
    }
    this.readyInfo = ready;
    return ready;
  }

  stop(): void {
    this.readyInfo = null;
    const child = this.child;
    this.child = null;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    if (process.platform === 'win32' && child.pid) {
      spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } else {
      child.kill('SIGTERM');
    }
  }
}
