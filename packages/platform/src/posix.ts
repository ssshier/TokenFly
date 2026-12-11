import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { homedir } from 'node:os';
import { join, sep } from 'node:path';
import type { PlatformAdapter, PlatformRootEntry, SpawnAgentOptions, SupportedPlatform } from './types.ts';

/** Shared POSIX defaults reused by macOS and Linux adapters. */
export function createPosixBaseAdapter(
  id: Extract<SupportedPlatform, 'darwin' | 'linux'>,
  openFileExternally: (filePath: string, onError: () => void) => void,
): PlatformAdapter {
  return {
    id,

    getDefaultDataDir(homeDir = homedir()): string {
      return join(homeDir, '.tokenfly');
    },

    getExtraAgentEnvKeys(): readonly string[] {
      return [];
    },

    isPathInside(baseDir: string, targetPath: string): boolean {
      const prefix = baseDir.endsWith(sep) ? baseDir : `${baseDir}${sep}`;
      return targetPath.startsWith(prefix);
    },

    async listExtraDirectoryRoots(): Promise<PlatformRootEntry[]> {
      return [];
    },

    buildGitEnv(sourceEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
      return {
        PATH: sourceEnv.PATH,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_TERMINAL_PROMPT: '0',
        GIT_OPTIONAL_LOCKS: '0',
        LC_ALL: 'C',
      };
    },

    spawnAgentProcess(options: SpawnAgentOptions): ChildProcessWithoutNullStreams {
      return spawn(options.command, options.args, {
        cwd: options.cwd,
        env: options.env,
        shell: false,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    },

    terminateChildProcess(child: ChildProcessWithoutNullStreams, graceMs = 1_500): void {
      if (child.exitCode !== null || child.signalCode !== null) return;
      child.kill('SIGTERM');
      const timer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) {
          child.kill('SIGKILL');
        }
      }, graceMs);
      timer.unref();
      child.once('exit', () => clearTimeout(timer));
    },

    openFileExternally,
  };
}
