import { spawn, type ChildProcess } from 'node:child_process';
import { accessSync, constants, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, extname, join } from 'node:path';

const LOGIN_PATH_MARKER = '__TOKENFLY_PATH__';

export function isExecutableFile(filePath: string, platform: NodeJS.Platform = process.platform): boolean {
  try {
    if (!statSync(filePath).isFile()) return false;
    if (platform !== 'win32') {
      accessSync(filePath, constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

function parseSemverParts(name: string): number[] | null {
  const cleaned = name.trim().replace(/^v/i, '');
  const match = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(cleaned);
  if (!match) return null;
  return [Number(match[1]), Number(match[2] ?? 0), Number(match[3] ?? 0)];
}

function compareVersionNamesDesc(a: string, b: string): number {
  if (a === b) return 0;
  if (a === 'latest') return -1;
  if (b === 'latest') return 1;
  const pa = parseSemverParts(a);
  const pb = parseSemverParts(b);
  if (pa && pb) {
    for (let i = 0; i < 3; i += 1) {
      if (pa[i] !== pb[i]) return pb[i] - pa[i];
    }
  } else if (pa) {
    return -1;
  } else if (pb) {
    return 1;
  }
  return b.localeCompare(a);
}

function listSubdirsDesc(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
      .map((entry) => entry.name)
      .sort(compareVersionNamesDesc);
  } catch {
    return [];
  }
}

function readNpmrcPrefixBinDir(home: string, source: NodeJS.ProcessEnv, platform: NodeJS.Platform): string | undefined {
  let prefix = (source.npm_config_prefix || source.NPM_CONFIG_PREFIX || '').trim();
  if (!prefix) {
    const npmrcPath = join(home, '.npmrc');
    try {
      const content = readFileSync(npmrcPath, 'utf8');
      for (const rawLine of content.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#') || line.startsWith(';')) continue;
        const match = /^prefix\s*=\s*(.+)$/i.exec(line);
        if (match) {
          prefix = match[1].trim().replace(/^(['"])(.*)\1$/, '$2');
          break;
        }
      }
    } catch {
      // ~/.npmrc is optional.
    }
  }
  if (!prefix) return undefined;
  if (prefix.startsWith('~/') || prefix.startsWith('~\\')) {
    prefix = join(home, prefix.slice(2));
  }
  return platform === 'win32' ? prefix : join(prefix, 'bin');
}

function resolveNvmAliasTarget(nvmDir: string, alias: string, depth = 0): string | undefined {
  if (depth > 5) return undefined;
  const trimmed = alias.trim();
  if (!trimmed) return undefined;
  if (/^v?\d+/.test(trimmed)) return trimmed;
  const candidateFiles = [
    join(nvmDir, 'alias', trimmed),
    ...(trimmed.startsWith('lts/') ? [join(nvmDir, 'alias', 'lts', trimmed.slice(4))] : []),
  ];
  for (const file of candidateFiles) {
    try {
      const next = readFileSync(file, 'utf8').trim();
      if (next) return resolveNvmAliasTarget(nvmDir, next, depth + 1);
    } catch {
      // Try next alias path.
    }
  }
  return undefined;
}

function resolveNvmBinDirs(home: string, source: NodeJS.ProcessEnv): string[] {
  const nvmDir = source.NVM_DIR?.trim() || join(home, '.nvm');
  const versionsDir = join(nvmDir, 'versions', 'node');
  const versions = listSubdirsDesc(versionsDir);
  if (versions.length === 0) return [];

  const result: string[] = [];
  const defaultAlias = resolveNvmAliasTarget(nvmDir, 'default');
  if (defaultAlias) {
    const normalized = defaultAlias.startsWith('v') ? defaultAlias : `v${defaultAlias}`;
    const matched = versions.find((v) => v === normalized || v.startsWith(`${normalized}.`));
    if (matched) result.push(join(versionsDir, matched, 'bin'));
  }
  // Fall back to the highest installed version first, then older versions.
  for (const version of versions.slice(0, 3)) {
    const binDir = join(versionsDir, version, 'bin');
    if (!result.includes(binDir)) result.push(binDir);
  }
  return result;
}

function resolveFnmBinDirs(home: string, source: NodeJS.ProcessEnv, platform: NodeJS.Platform): string[] {
  const roots = [
    source.FNM_DIR?.trim(),
    ...(platform === 'win32'
      ? [join(source.APPDATA || join(home, 'AppData', 'Roaming'), 'fnm')]
      : [
          join(home, '.local', 'share', 'fnm'),
          join(home, '.fnm'),
          ...(platform === 'darwin' ? [join(home, 'Library', 'Application Support', 'fnm')] : []),
        ]),
  ].filter((value): value is string => Boolean(value));

  const result: string[] = [];
  for (const root of [...new Set(roots)]) {
    const defaultDir = platform === 'win32'
      ? join(root, 'aliases', 'default')
      : join(root, 'aliases', 'default', 'bin');
    if (existsSync(defaultDir)) result.push(defaultDir);

    const versionsDir = join(root, 'node-versions');
    for (const version of listSubdirsDesc(versionsDir).slice(0, 3)) {
      const binDir = platform === 'win32'
        ? join(versionsDir, version, 'installation')
        : join(versionsDir, version, 'installation', 'bin');
      if (existsSync(binDir)) result.push(binDir);
    }
  }
  return result;
}

function resolveMiseBinDirs(home: string, source: NodeJS.ProcessEnv): string[] {
  const dataHome = source.XDG_DATA_HOME?.trim() || join(home, '.local', 'share');
  const miseRoot = join(dataHome, 'mise');
  const result = [
    join(miseRoot, 'shims'),
    // Bun-installed CLIs use #!/usr/bin/env bun, including when launched from Finder.
    join(miseRoot, 'installs', 'bun', 'latest', 'bin'),
  ];
  for (const tool of ['bun', 'node'] as const) {
    const toolDir = join(miseRoot, 'installs', tool);
    for (const version of listSubdirsDesc(toolDir).slice(0, 2)) {
      const binDir = join(toolDir, version, 'bin');
      if (!result.includes(binDir)) result.push(binDir);
    }
  }
  return result;
}

function resolveUserHome(source: NodeJS.ProcessEnv, platform: NodeJS.Platform): string {
  if (platform === 'win32') {
    return source.USERPROFILE || source.HOME || homedir();
  }
  return source.HOME || homedir();
}

function coreUserInstallDirs(source: NodeJS.ProcessEnv, platform: NodeJS.Platform): string[] {
  const home = resolveUserHome(source, platform);
  if (platform === 'win32') {
    const appData = source.APPDATA || join(home, 'AppData', 'Roaming');
    return [
      join(home, '.opencode', 'bin'),
      join(home, '.claude', 'local'),
      join(home, '.local', 'bin'),
      join(home, '.bun', 'bin'),
      join(appData, 'npm'),
    ];
  }
  return [
    join(home, '.opencode', 'bin'),
    join(home, '.claude', 'local'),
    join(home, '.local', 'bin'),
    join(home, '.bun', 'bin'),
  ];
}

export function extraCliBinDirs(source: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): string[] {
  const home = resolveUserHome(source, platform);
  const npmrcBin = readNpmrcPrefixBinDir(home, source, platform);

  if (platform === 'win32') {
    const appData = source.APPDATA || join(home, 'AppData', 'Roaming');
    const localAppData = source.LOCALAPPDATA || join(home, 'AppData', 'Local');
    const dirs = [
      join(home, '.opencode', 'bin'),
      join(home, '.local', 'bin'),
      join(home, '.bun', 'bin'),
      join(home, '.volta', 'bin'),
      source.PNPM_HOME?.trim(),
      join(localAppData, 'pnpm'),
      join(appData, 'npm'),
      npmrcBin,
      ...resolveFnmBinDirs(home, source, platform),
      join(home, '.cargo', 'bin'),
      join(home, '.deno', 'bin'),
      join(localAppData, 'Programs', 'nodejs'),
    ].filter((value): value is string => Boolean(value));
    return [...new Set(dirs)];
  }

  const dirs = [
    join(home, '.opencode', 'bin'),
    join(home, '.local', 'bin'),
    join(home, '.bun', 'bin'),
    join(home, '.volta', 'bin'),
    source.PNPM_HOME?.trim(),
    join(home, '.local', 'share', 'pnpm'),
    ...(platform === 'darwin' ? [join(home, 'Library', 'pnpm')] : []),
    join(home, '.npm-global', 'bin'),
    join(home, '.npm', 'bin'),
    npmrcBin,
    join(home, '.asdf', 'shims'),
    ...resolveMiseBinDirs(home, source),
    ...resolveNvmBinDirs(home, source),
    ...resolveFnmBinDirs(home, source, platform),
    join(home, '.cargo', 'bin'),
    join(home, '.deno', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ].filter((value): value is string => Boolean(value));
  return [...new Set(dirs)];
}

function candidateBinaryNames(name: string, platform: NodeJS.Platform): string[] {
  if (platform !== 'win32') return [name];
  if (extname(name)) return [name];
  return [`${name}.exe`, `${name}.cmd`, `${name}.bat`, name];
}

export function findCliBinary(
  name: string,
  env: NodeJS.ProcessEnv,
  options?: { platform?: NodeJS.Platform; extraDirs?: readonly string[] },
): string | undefined {
  const platform = options?.platform ?? process.platform;
  const sep = platform === 'win32' ? ';' : delimiter;
  const pathDirs = (env.PATH ?? '').split(sep).filter(Boolean);
  const candidates = [...new Set([...pathDirs, ...extraCliBinDirs(env, platform), ...(options?.extraDirs ?? [])])];
  const fileNames = candidateBinaryNames(name, platform);

  for (const dir of candidates) {
    for (const fileName of fileNames) {
      const candidate = join(dir, fileName);
      if (isExecutableFile(candidate, platform)) {
        return candidate;
      }
    }
  }
  return undefined;
}

export function resolveExternalAgentCommand(agent: 'opencode' | 'omp', env: NodeJS.ProcessEnv): { command: string; args: string[] } {
  const override = (agent === 'omp' ? env.OMP_BIN : env.OPENCODE_BIN)?.trim();
  if (override) return { command: override, args: ['acp'] };
  const found = findCliBinary(agent, env);
  if (found) return { command: found, args: ['acp'] };
  return { command: agent, args: ['acp'] };
}

export function resolveSystemCodexBinary(env: NodeJS.ProcessEnv): string | undefined {
  const override = env.CODEX_PATH?.trim() || env.CODEX_BIN?.trim();
  if (override) return override;
  const home = resolveUserHome(env, process.platform);
  return findCliBinary('codex', env, {
    extraDirs: [join(home, '.codex', 'packages', 'standalone')],
  });
}

export function resolveClaudeBinary(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): string | undefined {
  const override = env.CLAUDE_CODE_EXECUTABLE?.trim() || env.CLAUDE_BIN?.trim() || env.CLAUDE_PATH?.trim();
  if (override) return override;
  const home = resolveUserHome(env, platform);
  return findCliBinary('claude', env, {
    platform,
    extraDirs: [join(home, '.claude', 'local')],
  });
}

export function mergePathStrings(
  parts: readonly (string | undefined)[],
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  const sep = platform === 'win32' ? ';' : delimiter;
  const seen = new Set<string>();
  const merged: string[] = [];
  for (const part of parts) {
    if (!part) continue;
    for (const entry of part.split(sep)) {
      const trimmed = entry.trim();
      if (!trimmed) continue;
      const key = platform === 'win32' ? trimmed.toLowerCase() : trimmed;
      if (!seen.has(key)) {
        seen.add(key);
        merged.push(trimmed);
      }
    }
  }
  return merged.length > 0 ? merged.join(sep) : undefined;
}

export function enrichAgentPath(
  source: NodeJS.ProcessEnv,
  options?: { platform?: NodeJS.Platform; includeUnmade?: boolean },
): string | undefined {
  const platform = options?.platform ?? process.platform;
  const sep = platform === 'win32' ? ';' : delimiter;
  const currentPath = source.PATH;
  const existing = (currentPath ?? '').split(sep).filter(Boolean);
  const seen = new Set(existing.map((entry) => (platform === 'win32' ? entry.toLowerCase() : entry)));
  const merged = [...existing];
  const unmadeAllowed = options?.includeUnmade === true
    ? new Set(coreUserInstallDirs(source, platform).map((entry) => (platform === 'win32' ? entry.toLowerCase() : entry)))
    : undefined;

  for (const dir of extraCliBinDirs(source, platform)) {
    const key = platform === 'win32' ? dir.toLowerCase() : dir;
    if (!seen.has(key) && (existsSync(dir) || unmadeAllowed?.has(key))) {
      merged.push(dir);
      seen.add(key);
    }
  }
  return merged.length > 0 ? merged.join(sep) : currentPath;
}

export function readLoginShellPath(source: NodeJS.ProcessEnv = process.env, timeoutMs = 2_000): Promise<string | undefined> {
  if (process.platform === 'win32') return Promise.resolve(undefined);
  const shell = source.SHELL?.trim() || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/sh');
  const script = `printf "${LOGIN_PATH_MARKER}%s${LOGIN_PATH_MARKER}" "$PATH"`;

  return new Promise((resolve) => {
    let settled = false;
    let stdout = '';
    const finish = (value: string | undefined) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };

    let child: ChildProcess;
    try {
      child = spawn(shell, ['-lc', script], {
        env: source,
        stdio: ['ignore', 'pipe', 'ignore'],
        detached: true,
      });
    } catch {
      finish(undefined);
      return;
    }

    const killTree = () => {
      try {
        if (child.pid) process.kill(-child.pid, 'SIGKILL');
      } catch {
        try { child.kill('SIGKILL'); } catch { /* ignore */ }
      }
    };

    const timer = setTimeout(() => {
      killTree();
      finish(undefined);
    }, timeoutMs);
    timer.unref();

    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
      if (stdout.length > 64 * 1024) {
        killTree();
        finish(undefined);
      }
    });

    child.once('error', () => finish(undefined));
    child.once('close', () => {
      const start = stdout.indexOf(LOGIN_PATH_MARKER);
      const end = start >= 0 ? stdout.indexOf(LOGIN_PATH_MARKER, start + LOGIN_PATH_MARKER.length) : -1;
      if (start >= 0 && end > start) {
        const extracted = stdout.slice(start + LOGIN_PATH_MARKER.length, end).trim();
        finish(extracted || undefined);
        return;
      }
      finish(undefined);
    });
  });
}
