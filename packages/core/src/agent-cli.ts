import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';

export function extraCliBinDirs(source: NodeJS.ProcessEnv): string[] {
  if (process.platform === 'win32') return [];
  const home = source.HOME || homedir();
  return [
    join(home, '.opencode', 'bin'),
    join(home, '.local', 'bin'),
    join(home, '.bun', 'bin'),
    join(home, '.cargo', 'bin'),
    join(home, '.npm-global', 'bin'),
    // Bun-installed CLIs use #!/usr/bin/env bun, including when launched from Finder.
    join(home, '.local', 'share', 'mise', 'installs', 'bun', 'latest', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ];
}

export function resolveExternalAgentCommand(agent: 'opencode' | 'omp', env: NodeJS.ProcessEnv): { command: string; args: string[] } {
  const override = (agent === 'omp' ? env.OMP_BIN : env.OPENCODE_BIN)?.trim();
  if (override) return { command: override, args: ['acp'] };
  const binName = process.platform === 'win32' ? agent + '.exe' : agent;
  const pathDirs = (env.PATH ?? '').split(delimiter).filter(Boolean);
  const candidates = [...new Set([...pathDirs, ...extraCliBinDirs(env)])];
  for (const dir of candidates) {
    const candidate = join(dir, binName);
    if (existsSync(candidate)) {
      return { command: candidate, args: ['acp'] };
    }
  }
  return { command: agent, args: ['acp'] };
}

export function enrichAgentPath(source: NodeJS.ProcessEnv): string | undefined {
  const currentPath = source.PATH;
  if (process.platform === 'win32') return currentPath;
  const existing = (currentPath ?? '').split(delimiter).filter(Boolean);
  const seen = new Set(existing);
  const merged = [...existing];
  for (const dir of extraCliBinDirs(source)) {
    if (!seen.has(dir) && existsSync(dir)) {
      merged.push(dir);
      seen.add(dir);
    }
  }
  return merged.length > 0 ? merged.join(delimiter) : currentPath;
}
