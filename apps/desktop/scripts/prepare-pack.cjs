const { execFileSync } = require('node:child_process');
const { cpSync, existsSync, mkdirSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } = require('node:fs');
const { dirname, isAbsolute, join, relative, resolve, sep } = require('node:path');
const { Arch } = require('builder-util');

const desktopDir = resolve(__dirname, '..');
const rootDir = resolve(desktopDir, '../..');
const stageDir = join(desktopDir, '.packaging', 'core');
const marker = join(stageDir, '.tokenfly-generated');
const piPackageDir = join(stageDir, 'node_modules', '@earendil-works', 'pi-coding-agent');
const preservedPiAssets = new Set(['docs', 'examples', 'README.md', 'CHANGELOG.md']);

const EXCLUDED_PACKAGE_PREFIXES = [
  join('node_modules', '@openai', 'codex'),
  join('node_modules', '@anthropic-ai', 'claude-agent-sdk-darwin'),
  join('node_modules', '@anthropic-ai', 'claude-agent-sdk-linux'),
  join('node_modules', '@anthropic-ai', 'claude-agent-sdk-win32'),
];

const PRUNE_DIR_NAMES = new Set([
  'test',
  'tests',
  '__tests__',
  'doc',
  'docs',
  'example',
  'examples',
  'benchmark',
  'benchmarks',
  '.github',
]);

function isExcludedPackage(relPath) {
  return EXCLUDED_PACKAGE_PREFIXES.some((prefix) =>
    relPath === prefix
    || relPath.startsWith(`${prefix}${sep}`)
    || relPath.startsWith(`${prefix}-`),
  );
}

function shouldPruneFile(directory, name) {
  const lower = name.toLowerCase();
  if (
    lower.endsWith('.map')
    || lower.endsWith('.d.ts')
    || lower.endsWith('.d.mts')
    || lower.endsWith('.d.cts')
    || lower.endsWith('.tsbuildinfo')
    || lower === '.ds_store'
  ) {
    return true;
  }
  if (lower.endsWith('.md') && !lower.startsWith('license') && existsSync(join(directory, 'package.json'))) {
    return true;
  }
  return false;
}

function pruneDirectory(dir) {
  let removedFiles = 0;
  let removedBytes = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    // Pi's system prompt and ACP commands reference these shipped files at runtime.
    if (dir === piPackageDir && preservedPiAssets.has(entry.name)) continue;
    if (entry.isDirectory()) {
      // A nested directory named "doc" may contain required JavaScript (for example yaml/dist/doc).
      if (PRUNE_DIR_NAMES.has(entry.name.toLowerCase()) && existsSync(join(dir, 'package.json'))) {
        removedBytes += dirSize(fullPath);
        rmSync(fullPath, { recursive: true, force: true });
        removedFiles += 1;
        continue;
      }
      const sub = pruneDirectory(fullPath);
      removedFiles += sub.removedFiles;
      removedBytes += sub.removedBytes;
    } else if (entry.isFile() && shouldPruneFile(dir, entry.name)) {
      try {
        removedBytes += statSync(fullPath).size;
      } catch {
        // ignore stat errors
      }
      rmSync(fullPath, { force: true });
      removedFiles += 1;
    }
  }
  return { removedFiles, removedBytes };
}

function dirSize(dir) {
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      total += dirSize(fullPath);
    } else if (entry.isFile()) {
      try {
        total += statSync(fullPath).size;
      } catch {
        // ignore
      }
    }
  }
  return total;
}

function isWithinDirectory(directory, target) {
  const rel = relative(directory, target);
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`);
}

function normalizeDependencyLinks(directory, sourceModules, stagedModules) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      normalizeDependencyLinks(path, sourceModules, stagedModules);
    } else if (entry.isSymbolicLink()) {
      const resolved = realpathSync(path);
      const target = isWithinDirectory(sourceModules, resolved)
        ? join(stagedModules, relative(sourceModules, resolved))
        : resolved;
      if (!isWithinDirectory(stagedModules, target) || !existsSync(target)) {
        throw new Error(`Dependency symlink does not resolve inside the package: ${path}`);
      }
      const linkTarget = relative(dirname(path), target);
      const type = statSync(target).isDirectory() ? 'dir' : 'file';
      unlinkSync(path);
      symlinkSync(linkTarget, path, type);
    }
  }
}

module.exports = async function preparePack(context) {
  const platform = context.electronPlatformName;
  if (platform !== 'darwin' && platform !== 'win32') return;
  const expectedArch = process.arch === 'arm64' ? Arch.arm64 : process.arch === 'x64' ? Arch.x64 : undefined;
  if (process.platform !== platform || expectedArch === undefined || context.arch !== expectedArch) {
    throw new Error(`Build on ${platform} with the target architecture: native dependencies must match.`);
  }

  let paths;
  try {
    const args = ['ls', '--omit=dev', '--all', '--parseable'];
    const npmCli = process.env.npm_execpath;
    const output = npmCli
      ? execFileSync(process.execPath, [npmCli, ...args], { cwd: rootDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
      : execFileSync('npm', args, { cwd: rootDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    paths = [...new Set(output.trim().split(/\r?\n/).slice(1))];
  } catch (error) {
    throw new Error('Could not resolve production dependencies. Run npm ci in the repository root, including optional dependencies.', { cause: error });
  }

  const modulesRoot = `node_modules${sep}`;
  const relativePaths = paths
    .map((path) => relative(rootDir, path))
    .filter((path) => !isExcludedPackage(path));
  if (relativePaths.some((path) => !path.startsWith(modulesRoot) || isAbsolute(path) || path.includes(`${sep}..${sep}`))) {
    throw new Error('Production dependencies must reside inside the repository node_modules directory.');
  }
  for (const required of [
    join('node_modules', '@agentclientprotocol', 'sdk'),
    join('node_modules', '@agentclientprotocol', 'claude-agent-acp'),
    join('node_modules', '@agentclientprotocol', 'codex-acp'),
    join('node_modules', '@anthropic-ai', 'claude-agent-sdk'),
    join('node_modules', '@noble', 'ciphers'),
    join('node_modules', 'sharp'),
    join('node_modules', '@img', `sharp-${platform}-${process.arch}`),
    // Windows sharp packages include libvips alongside the native module.
    ...(platform === 'darwin' ? [join('node_modules', '@img', `sharp-libvips-darwin-${process.arch}`)] : []),
    join('node_modules', '@node-datachannel', `${platform}-${process.arch}${platform === 'win32' ? '-msvc' : ''}`),
  ]) {
    if (!relativePaths.includes(required)) {
      throw new Error(`Required production dependency ${required} is missing. Run npm ci in the repository root with optional dependencies enabled.`);
    }
  }

  if (existsSync(stageDir)) {
    if (!existsSync(marker)) throw new Error(`Refusing to replace an unrecognized packaging directory: ${stageDir}`);
    rmSync(stageDir, { recursive: true, force: true });
  }
  mkdirSync(stageDir, { recursive: true });
  writeFileSync(marker, 'Generated by TokenFly desktop packaging.\n');
  for (const path of relativePaths.sort((a, b) => a.length - b.length)) {
    const target = join(stageDir, path);
    if (existsSync(target)) continue;
    mkdirSync(dirname(target), { recursive: true });
    cpSync(join(rootDir, path), target, { recursive: true, dereference: true, preserveTimestamps: true });
  }

  const pruned = pruneDirectory(join(stageDir, 'node_modules'));
  normalizeDependencyLinks(
    join(stageDir, 'node_modules'),
    realpathSync(join(rootDir, 'node_modules')),
    realpathSync(join(stageDir, 'node_modules')),
  );
  const savedMiB = (pruned.removedBytes / (1024 * 1024)).toFixed(1);
  console.log(
    `Bundled ${relativePaths.length} production dependencies for ${platform} ${process.arch} `
    + `(reusing Electron Node runtime, excluded bundled Codex and Claude Code binaries, pruned ${pruned.removedFiles} non-runtime files / ${savedMiB} MiB).`,
  );
};
