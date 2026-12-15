#!/usr/bin/env node
import { realpathSync, statSync } from 'node:fs';
import { TOKENFLY_VERSION } from '../../../packages/protocol/src/version.ts';
import { PairingStore } from '../../../packages/crypto/src/index.ts';
import { currentPlatform } from '../../../packages/platform/src/index.ts';
import { AuthenticatedRelayClient } from '../../../packages/relay-client/src/client.ts';
import { EncryptedStore } from '../../../packages/storage/src/encrypted-store.ts';
import { expandWorkspaceInputPath } from '../../../packages/workspace/src/browser.ts';
import {
  clearSavedRelayCredentials,
  cliArgValue,
  getDefaultConfigPath,
  getDefaultWorkspacePath,
  initTokenFlyConfigFile,
  loadOrCreateStorageKey,
  loadSavedRelayCredentials,
  redactResolvedConfig,
  resolveConfigPath,
  resolveTokenFlyConfig,
  saveRelayCredentials,
} from './config.ts';
import { runDoctor } from './doctor.ts';
import { startTokenFlyCore } from './runtime.ts';

function printUsage(): void {
  const defaultConfig = getDefaultConfigPath(currentPlatform);
  const defaultDataDir = currentPlatform.getDefaultDataDir();
  const defaultWorkspace = getDefaultWorkspacePath(currentPlatform);
  console.log(`tokenfly v${TOKENFLY_VERSION} — TokenFly Execution Core CLI

Usage:
  tokenfly [start] [options]
  tokenfly init [--workspace <dir>] [--config <path>] [--force]
  tokenfly config [show|path|validate] [--config <path>] [--json]
  tokenfly relay [status|login <url> --username <u> --password <p>|logout] [--data-dir <dir>] [--json]
  tokenfly doctor [--config <path>] [--json]
  tokenfly clients [list|revoke <clientId>] [--config <path>] [--data-dir <dir>] [--json]
  tokenfly workspaces [list|add <dir>|remove <dir>] [--config <path>] [--json]
  tokenfly version | help

Start Options:
  --config <path>             Path to config.toml (default: ${defaultConfig})
  --workspace <dir>           Primary workspace (default: ${defaultWorkspace}; repeatable)
  --workspaces <d1,d2>        Comma-separated extra workspaces
  --port <0-65535>            Local loopback API port (default: 8787; 0 = auto)
  --max-sessions <1-32>       Max concurrent live sessions (default: 8)
  --data-dir <dir>            Persistent data directory (default: ${defaultDataDir})
  --ephemeral                 Run in memory only without disk persistence
  --relay <url>               Relay server URL (connects on demand unless credentials saved)
  --public-relay <url>        Public relay URL advertised in pairing QR
  --relay-username <email>    Relay account email
  --relay-password <pass>     Relay account password
  --ice-servers <json>        Static WebRTC ICE servers JSON
  --pair                      Generate a pairing QR immediately on startup (when relay connected)
  --json-ready                Emit single-line JSON ready event on stdout (for desktop hosts)
  --no-interactive            Disable interactive stdin command console
  -h, --help                  Show this help message
  -v, --version               Show CLI version

Precedence: CLI flags > Environment variables > config.toml > Built-in defaults`);
}

function fail(message: string, code = 1): never {
  console.error(message);
  process.exit(code);
}

const rawArgs = process.argv.slice(2);
const firstArg = rawArgs[0];
const jsonOutput = rawArgs.includes('--json');

if (firstArg === 'help' || rawArgs.includes('--help') || rawArgs.includes('-h')) {
  printUsage();
  process.exit(0);
}

if (firstArg === 'version' || rawArgs.includes('--version') || rawArgs.includes('-v')) {
  const version = TOKENFLY_VERSION;
  if (jsonOutput) console.log(JSON.stringify({ name: 'tokenfly', version, platform: currentPlatform.id }));
  else console.log(`tokenfly ${version} (${currentPlatform.id})`);
  process.exit(0);
}

if (firstArg === 'init' || rawArgs.includes('--init-config')) {
  try {
    const writtenPath = initTokenFlyConfigFile({
      configPath: cliArgValue(rawArgs, '--config'),
      workspace: cliArgValue(rawArgs, '--workspace'),
      force: rawArgs.includes('--force'),
      platform: currentPlatform,
    });
    if (jsonOutput) {
      console.log(JSON.stringify({ initialized: true, configPath: writtenPath }));
    } else {
      console.log(`Created TokenFly config: ${writtenPath}`);
      console.log('Edit it as needed, then start with: tokenfly  (or: npm run tokenfly)');
    }
    process.exit(0);
  } catch (error) {
    fail(error instanceof Error ? error.message : 'Failed to initialize config');
  }
}

if (firstArg === 'config') {
  const action = rawArgs[1] && !rawArgs[1].startsWith('-') ? rawArgs[1] : 'show';
  if (action === 'path') {
    const { configPath } = resolveConfigPath({ argv: process.argv, env: process.env, platform: currentPlatform });
    const dataDir = currentPlatform.getDefaultDataDir();
    if (jsonOutput) console.log(JSON.stringify({ configPath, dataDir }));
    else {
      console.log(`config:   ${configPath}`);
      console.log(`data_dir: ${dataDir}`);
    }
    process.exit(0);
  }
  try {
    const resolved = resolveTokenFlyConfig({
      argv: process.argv,
      env: process.env,
      platform: currentPlatform,
      requireWorkspace: action === 'validate',
    });
    if (action === 'validate') {
      if (jsonOutput) console.log(JSON.stringify({ valid: true, configPath: resolved.configPath, configLoaded: resolved.configLoaded }));
      else console.log(`Config is valid (${resolved.configLoaded ? resolved.configPath : 'defaults/flags'})`);
      process.exit(0);
    }
    if (action === 'show') {
      console.log(JSON.stringify(redactResolvedConfig(resolved), null, 2));
      process.exit(0);
    }
    fail(`Unknown config subcommand "${action}". Use: show | path | validate`, 2);
  } catch (error) {
    fail(error instanceof Error ? error.message : 'Invalid configuration', 2);
  }
}

if (firstArg === 'doctor') {
  const report = await runDoctor({ argv: process.argv, env: process.env, platform: currentPlatform });
  if (jsonOutput) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`TokenFly Doctor (${report.platform}, Node v${report.nodeVersion})`);
    for (const check of report.checks) {
      const icon = check.status === 'ok' ? '[OK]  ' : check.status === 'warn' ? '[WARN]' : '[FAIL]';
      console.log(`  ${icon} ${check.name.padEnd(15)} ${check.detail}`);
    }
  }
  process.exit(report.ok ? 0 : 1);
}

if (firstArg === 'clients') {
  const action = rawArgs[1] && !rawArgs[1].startsWith('-') ? rawArgs[1] : 'list';
  let resolved;
  try {
    resolved = resolveTokenFlyConfig({ argv: process.argv, env: process.env, platform: currentPlatform, requireWorkspace: false });
  } catch (error) {
    fail(error instanceof Error ? error.message : 'Invalid configuration', 2);
  }
  if (!resolved.dataDir) fail('Clients command requires persistent storage (disable --ephemeral)', 2);
  const store = new PairingStore({ directory: resolved.dataDir });
  try {
    if (action === 'list') {
      const clients = store.listClients();
      if (jsonOutput) {
        console.log(JSON.stringify({ dataDir: resolved.dataDir, clients }, null, 2));
      } else if (clients.length === 0) {
        console.log('No paired clients.');
      } else {
        for (const c of clients) {
          console.log(`${c.clientId}  ${c.clientName}  ${c.revokedAt ? 'REVOKED' : 'ACTIVE'}`);
        }
      }
      process.exit(0);
    }
    if (action === 'revoke') {
      const clientId = rawArgs[2];
      if (!clientId || clientId.startsWith('-')) fail('Usage: tokenfly clients revoke <clientId>', 2);
      const { revoked, revocationEpoch } = store.revokeClient(clientId);
      if (jsonOutput) {
        console.log(JSON.stringify({ clientId, revoked, revocationEpoch }));
      } else {
        console.log(revoked ? `Revoked client ${clientId}` : `Client not found or already revoked: ${clientId}`);
      }
      process.exit(revoked ? 0 : 1);
    }
    if (action === 'delete') {
      const clientId = rawArgs[2];
      if (!clientId || clientId.startsWith('-')) fail('Usage: tokenfly clients delete <clientId>', 2);
      const { deleted, revocationEpoch } = store.deleteClient(clientId);
      if (jsonOutput) {
        console.log(JSON.stringify({ clientId, deleted, revocationEpoch }));
      } else {
        console.log(deleted ? `Deleted client ${clientId}` : `Client not found: ${clientId}`);
      }
      process.exit(deleted ? 0 : 1);
    }
    if (action === 'clear-revoked') {
      const { deletedCount, revocationEpoch } = store.clearRevokedClients();
      if (jsonOutput) {
        console.log(JSON.stringify({ deletedCount, revocationEpoch }));
      } else {
        console.log(`Cleared ${deletedCount} revoked client(s)`);
      }
      process.exit(0);
    }
    fail(`Unknown clients subcommand "${action}". Use: list | revoke <clientId> | delete <clientId> | clear-revoked`, 2);
  } finally {
    store.close();
  }
}

if (firstArg === 'workspaces') {
  const action = rawArgs[1] && !rawArgs[1].startsWith('-') ? rawArgs[1] : 'list';
  let resolved;
  try {
    resolved = resolveTokenFlyConfig({ argv: process.argv, env: process.env, platform: currentPlatform, requireWorkspace: false });
  } catch (error) {
    fail(error instanceof Error ? error.message : 'Invalid configuration', 2);
  }
  if (!resolved.dataDir) fail('Workspaces command requires persistent storage (disable --ephemeral)', 2);
  const { key } = loadOrCreateStorageKey(resolved.dataDir, resolved.storageKey);
  const store = new EncryptedStore(resolved.dataDir, key);
  key.fill(0);
  try {
    const persisted = store.loadRegisteredWorkspaces();
    const combined = [...new Set([
      ...(resolved.primaryWorkspace ? [resolved.primaryWorkspace] : []),
      ...resolved.extraWorkspaces,
      ...persisted,
    ])];

    if (action === 'list') {
      if (jsonOutput) console.log(JSON.stringify({ workspaces: combined }, null, 2));
      else if (combined.length === 0) console.log('No registered workspaces.');
      else for (const ws of combined) console.log(ws);
      process.exit(0);
    }
    if (action === 'add') {
      const targetRaw = rawArgs[2];
      if (!targetRaw || targetRaw.startsWith('-')) fail('Usage: tokenfly workspaces add <dir>', 2);
      const real = realpathSync(expandWorkspaceInputPath(targetRaw));
      if (!statSync(real).isDirectory()) fail(`Not a directory: ${real}`, 1);
      const next = [...new Set([...persisted, real])];
      store.saveRegisteredWorkspaces(next);
      if (jsonOutput) console.log(JSON.stringify({ added: real, workspaces: next }));
      else console.log(`Registered workspace: ${real}`);
      process.exit(0);
    }
    if (action === 'remove') {
      const targetRaw = rawArgs[2];
      if (!targetRaw || targetRaw.startsWith('-')) fail('Usage: tokenfly workspaces remove <dir>', 2);
      const expanded = expandWorkspaceInputPath(targetRaw);
      let real = expanded;
      try { real = realpathSync(expanded); } catch { /* allow removing missing dir */ }
      const next = persisted.filter((ws) => ws !== real && ws !== expanded);
      if (next.length === persisted.length) fail(`Workspace is not stored in registry: ${targetRaw}`, 1);
      store.saveRegisteredWorkspaces(next);
      if (jsonOutput) console.log(JSON.stringify({ removed: real, workspaces: next }));
      else console.log(`Removed workspace: ${real}`);
      process.exit(0);
    }
    fail(`Unknown workspaces subcommand "${action}". Use: list | add <dir> | remove <dir>`, 2);
  } finally {
    store.close();
  }
}

if (firstArg === 'relay') {
  const action = rawArgs[1] && !rawArgs[1].startsWith('-') ? rawArgs[1] : 'status';
  const resolved = resolveTokenFlyConfig({ argv: process.argv, env: process.env, platform: currentPlatform, requireWorkspace: false });
  if (!resolved.dataDir) fail('Relay credentials require persistent storage (disable --ephemeral)', 2);
  if (action === 'status') {
    const saved = loadSavedRelayCredentials(resolved.dataDir, resolved.storageKey);
    if (jsonOutput) {
      console.log(JSON.stringify({
        saved: Boolean(saved),
        url: saved?.url ?? null,
        username: saved?.username ?? null,
        relayId: saved?.relayId ?? null,
        savedAt: saved?.savedAt ?? null,
      }, null, 2));
    } else if (!saved) {
      console.log('No saved relay credentials. Relay will only connect on demand when pairing.');
    } else {
      console.log(`Saved relay: ${saved.url} (username=${saved.username}, relayId=${saved.relayId ?? '-'})`);
    }
    process.exit(0);
  }
  if (action === 'login' || action === 'connect') {
    const url = (rawArgs[2] && !rawArgs[2].startsWith('-') ? rawArgs[2] : cliArgValue(process.argv, '--relay'))?.trim();
    const username = (cliArgValue(process.argv, '--username') ?? cliArgValue(process.argv, '--relay-username'))?.trim();
    const password = cliArgValue(process.argv, '--password') ?? cliArgValue(process.argv, '--relay-password');
    if (!url || !username || !password) {
      fail('Usage: tokenfly relay login <url> --username <email> --password <pass>', 2);
    }
    try {
      const result = await AuthenticatedRelayClient.login(url, username, password);
      saveRelayCredentials(resolved.dataDir, {
        url,
        ...(resolved.publicRelayUrl ? { publicUrl: resolved.publicRelayUrl } : {}),
        username,
        password,
        relayId: result.relayId,
        savedAt: Date.now(),
      }, resolved.storageKey);
      if (jsonOutput) console.log(JSON.stringify({ saved: true, url, username, relayId: result.relayId }));
      else console.log(`Saved relay credentials for ${username}@${url} (relayId=${result.relayId}).`);
      process.exit(0);
    } catch (error) {
      fail(error instanceof Error ? error.message : 'Relay login failed');
    }
  }
  if (action === 'logout' || action === 'disconnect') {
    const removed = clearSavedRelayCredentials(resolved.dataDir);
    if (jsonOutput) console.log(JSON.stringify({ cleared: removed }));
    else console.log(removed ? 'Cleared saved relay credentials.' : 'No saved relay credentials found.');
    process.exit(0);
  }
  fail(`Unknown relay subcommand "${action}". Use: status | login | logout`, 2);
}

// Default command: `tokenfly [start] [options]`
if (firstArg && !firstArg.startsWith('-') && firstArg !== 'start') {
  fail(`Unknown command "${firstArg}". Run \`tokenfly --help\` for usage.`, 2);
}

let config;
try {
  config = resolveTokenFlyConfig({ argv: process.argv, env: process.env, platform: currentPlatform });
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Invalid configuration');
  console.error('Run `tokenfly --help` or `tokenfly init` to create ~/.tokenfly/config.toml.');
  process.exit(2);
}

try {
  await startTokenFlyCore(config, currentPlatform);
} catch (error) {
  fail(error instanceof Error ? error.message : 'Failed to start TokenFly core');
}
