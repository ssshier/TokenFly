import { execFile } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { enrichAgentPath, resolveExternalAgentCommand, resolveSystemCodexBinary } from '../../../packages/core/src/agent-cli.ts';
import { currentPlatform, type PlatformAdapter } from '../../../packages/platform/src/index.ts';
import {
  resolveConfigPath,
  resolveTokenFlyConfig,
  STORAGE_KEY_FILE_NAME,
  type ResolvedTokenFlyConfig,
} from './config.ts';

const exec = promisify(execFile);

export type DoctorStatus = 'ok' | 'warn' | 'fail';

export interface DoctorCheck {
  name: string;
  status: DoctorStatus;
  detail: string;
}

export interface DoctorReport {
  ok: boolean;
  platform: string;
  nodeVersion: string;
  checks: DoctorCheck[];
}

async function checkBinary(command: string, args: string[], env?: NodeJS.ProcessEnv): Promise<string | null> {
  try {
    const isWin = process.platform === 'win32';
    const { stdout } = await exec(command, args, {
      timeout: 5_000,
      env: env ?? process.env,
      shell: isWin && !command.toLowerCase().endsWith('.exe'),
      windowsHide: isWin,
    });
    return stdout.trim().split(/\r?\n/)[0] || 'available';
  } catch {
    return null;
  }
}

function checkPackageResolvable(specifier: string): string | null {
  try {
    return fileURLToPath(import.meta.resolve(specifier));
  } catch {
    return null;
  }
}

export async function runDoctor(options: {
  argv: readonly string[];
  env?: NodeJS.ProcessEnv;
  platform?: PlatformAdapter;
  homeDir?: string;
}): Promise<DoctorReport> {
  const platform = options.platform ?? currentPlatform;
  const checks: DoctorCheck[] = [];

  // 1. Node.js runtime
  const major = Number(process.versions.node.split('.')[0]);
  checks.push({
    name: 'node',
    status: major >= 24 ? 'ok' : 'fail',
    detail: `v${process.versions.node} (requires >= 24.0.0)`,
  });

  // 2. Platform adapter
  checks.push({
    name: 'platform',
    status: 'ok',
    detail: `${platform.id} (default data dir: ${platform.getDefaultDataDir(options.homeDir)})`,
  });

  // 3. Config file & resolution
  const { configPath } = resolveConfigPath(options);
  let resolved: ResolvedTokenFlyConfig | undefined;
  try {
    resolved = resolveTokenFlyConfig({ ...options, requireWorkspace: false });
    checks.push({
      name: 'config',
      status: resolved.configLoaded ? 'ok' : 'warn',
      detail: resolved.configLoaded
        ? `loaded ${resolved.configPath}`
        : `not found at ${configPath} (run \`tokenfly init\` to create)`,
    });
  } catch (error) {
    checks.push({
      name: 'config',
      status: 'fail',
      detail: error instanceof Error ? error.message : 'invalid config',
    });
  }

  // 4. Data directory & storage key
  if (resolved) {
    if (resolved.ephemeral) {
      checks.push({ name: 'storage', status: 'warn', detail: 'ephemeral mode (in-memory only)' });
    } else if (resolved.dataDir) {
      const dirExists = existsSync(resolved.dataDir);
      const keyFile = join(resolved.dataDir, STORAGE_KEY_FILE_NAME);
      const keyStatus = resolved.storageKey
        ? 'using explicit key (env/config)'
        : existsSync(keyFile)
          ? `using ${STORAGE_KEY_FILE_NAME}`
          : 'will auto-generate storage.key on first start';
      checks.push({
        name: 'storage',
        status: 'ok',
        detail: `${resolved.dataDir} (${dirExists ? 'exists' : 'will create'}, ${keyStatus})`,
      });
    }

    // 5. Primary workspace
    if (!resolved.primaryWorkspace) {
      checks.push({
        name: 'workspace',
        status: 'warn',
        detail: 'not configured (pass --workspace <dir> or set workspace in config.toml)',
      });
    } else if (existsSync(resolved.primaryWorkspace) && statSync(resolved.primaryWorkspace).isDirectory()) {
      checks.push({ name: 'workspace', status: 'ok', detail: resolved.primaryWorkspace });
    } else {
      checks.push({ name: 'workspace', status: 'fail', detail: `not a valid directory: ${resolved.primaryWorkspace}` });
    }
  }

  // 6. Git availability
  const gitVersion = await checkBinary('git', ['--version'], platform.buildGitEnv(options.env));
  checks.push({
    name: 'git',
    status: gitVersion ? 'ok' : 'warn',
    detail: gitVersion ?? 'git not found in PATH (workspace diff will be unavailable)',
  });

  // 7. ACP agent adapters
  const source = options.env ?? process.env;
  const env = { ...source, PATH: enrichAgentPath(source) };
  const codexAdapter = checkPackageResolvable('@agentclientprotocol/codex-acp');
  const systemCodex = resolveSystemCodexBinary(env);
  checks.push({
    name: 'agent:codex',
    status: codexAdapter ? 'ok' : 'warn',
    detail: codexAdapter
      ? `bundled @agentclientprotocol/codex-acp ready${systemCodex ? ` (codex CLI: ${systemCodex})` : ''}`
      : 'package not found',
  });

  const piBin = checkPackageResolvable('@openma/pi-acp');
  checks.push({
    name: 'agent:pi',
    status: piBin ? 'ok' : 'warn',
    detail: piBin ? 'bundled @openma/pi-acp ready' : 'package not found',
  });

  for (const agent of ['opencode', 'omp'] as const) {
    const { command } = resolveExternalAgentCommand(agent, env);
    const version = await checkBinary(command, ['--version'], env);
    checks.push({
      name: 'agent:' + agent,
      status: version ? 'ok' : 'warn',
      detail: version
        ? `${version} (${command})`
        : `${agent} CLI not found or failed to start (optional)`,
    });
  }

  return {
    ok: checks.every((c) => c.status !== 'fail'),
    platform: platform.id,
    nodeVersion: process.versions.node,
    checks,
  };
}
