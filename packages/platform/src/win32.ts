import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { PlatformAdapter, PlatformRootEntry, SpawnAgentOptions } from './types.ts';

const WINDOWS_EXTRA_AGENT_ENV_KEYS = [
  'APPDATA',
  'LOCALAPPDATA',
  'COMSPEC',
  'PATHEXT',
  'HOMEDRIVE',
  'HOMEPATH',
] as const;

const WINDOWS_GIT_ENV_KEYS = [
  'SYSTEMROOT',
  'COMSPEC',
  'PATHEXT',
  'USERPROFILE',
  'TEMP',
  'TMP',
] as const;

export const win32Platform: PlatformAdapter = {
  id: 'win32',

  getDefaultDataDir(homeDir = homedir()): string {
    return join(homeDir, '.tokenfly');
  },

  getExtraAgentEnvKeys(): readonly string[] {
    return WINDOWS_EXTRA_AGENT_ENV_KEYS;
  },

  isPathInside(baseDir: string, targetPath: string): boolean {
    const normalizedBase = baseDir.replace(/\//g, '\\');
    const normalizedTarget = targetPath.replace(/\//g, '\\');
    const prefix = normalizedBase.endsWith('\\') ? normalizedBase : `${normalizedBase}\\`;
    return normalizedTarget.toLowerCase().startsWith(prefix.toLowerCase());
  },

  async listExtraDirectoryRoots(
    resolveDir: (candidate: string) => Promise<string | null>,
  ): Promise<PlatformRootEntry[]> {
    const letters = Array.from({ length: 24 }, (_, idx) => `${String.fromCharCode(67 + idx)}:\\`);
    const resolved = await Promise.all(letters.map((drive) => resolveDir(drive)));
    return resolved
      .filter((drive): drive is string => drive !== null)
      .map((drive) => ({ label: `磁盘 (${drive})`, path: drive }));
  },

  buildGitEnv(sourceEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = {
      PATH: sourceEnv.PATH,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: 'NUL',
      GIT_TERMINAL_PROMPT: '0',
      GIT_OPTIONAL_LOCKS: '0',
      LC_ALL: 'C',
    };
    for (const key of WINDOWS_GIT_ENV_KEYS) {
      if (sourceEnv[key]) env[key] = sourceEnv[key];
    }
    return env;
  },

  spawnAgentProcess(options: SpawnAgentOptions): ChildProcessWithoutNullStreams {
    // Bare CLI commands (e.g. `opencode`) on Windows often resolve to `.cmd`/`.bat` shims
    // that require `shell: true`, whereas direct `.exe` binaries (like `process.execPath`) do not.
    const needsShell = !options.command.toLowerCase().endsWith('.exe');
    return spawn(options.command, options.args, {
      cwd: options.cwd,
      env: options.env,
      shell: needsShell,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  },

  terminateChildProcess(child: ChildProcessWithoutNullStreams, graceMs = 1_500): void {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill();
    const timer = setTimeout(() => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      if (child.pid) {
        const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
          stdio: 'ignore',
          windowsHide: true,
        });
        killer.on('error', () => {
          try { child.kill(); } catch { /* ignore */ }
        });
        killer.unref();
      } else {
        child.kill();
      }
    }, graceMs);
    timer.unref();
    child.once('exit', () => clearTimeout(timer));
  },

  openFileExternally(filePath: string, onError: () => void): void {
    const viewer = spawn('cmd', ['/c', 'start', '', filePath], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    viewer.on('error', onError);
    viewer.unref();
  },
};
