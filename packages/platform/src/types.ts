import type { ChildProcessWithoutNullStreams } from 'node:child_process';

export type SupportedPlatform = 'darwin' | 'win32' | 'linux';

export interface SpawnAgentOptions {
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
}

export interface PlatformRootEntry {
  label: string;
  path: string;
}

/**
 * Platform-specific host OS operations isolated behind a single interface.
 * Each OS (macOS, Windows, Linux) provides its own independent implementation.
 */
export interface PlatformAdapter {
  readonly id: SupportedPlatform;

  /** Returns the default TokenFly data/config directory (`~/.tokenfly`). */
  getDefaultDataDir(homeDir?: string): string;

  /** Returns extra OS-specific environment variable names forwarded to ACP agents. */
  getExtraAgentEnvKeys(): readonly string[];

  /** Checks whether `targetPath` is strictly inside `baseDir` using platform path rules. */
  isPathInside(baseDir: string, targetPath: string): boolean;

  /** Lists additional filesystem root shortcuts for host directory browsing (e.g. Windows drives). */
  listExtraDirectoryRoots(
    resolveDir: (candidate: string) => Promise<string | null>,
  ): Promise<PlatformRootEntry[]>;

  /** Builds a minimal isolated environment for read-only `git diff` execution. */
  buildGitEnv(sourceEnv?: NodeJS.ProcessEnv): NodeJS.ProcessEnv;

  /** Spawns an ACP agent child process with platform-appropriate shell and window options. */
  spawnAgentProcess(options: SpawnAgentOptions): ChildProcessWithoutNullStreams;

  /** Gracefully stops an ACP agent process and force-kills it if it does not exit in time. */
  terminateChildProcess(child: ChildProcessWithoutNullStreams, graceMs?: number): void;

  /** Opens a local file using the OS default viewer (e.g. pairing QR image). */
  openFileExternally(filePath: string, onError: () => void): void;
}
