import { randomBytes } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { currentPlatform, type PlatformAdapter } from '../../../packages/platform/src/index.ts';
import { parseStorageKey } from '../../../packages/storage/src/encrypted-store.ts';
import { expandWorkspaceInputPath } from '../../../packages/workspace/src/browser.ts';
import { parseToml, type TomlTable, type TomlValue } from './toml.ts';

export const DEFAULT_PORT = 8787;
export const DEFAULT_MAX_SESSIONS = 8;
export const CONFIG_FILE_NAME = 'config.toml';
export const STORAGE_KEY_FILE_NAME = 'storage.key';
export const RELAY_CREDENTIALS_FILE_NAME = 'relay-credentials.json';

export interface SavedRelayCredentials {
  url: string;
  publicUrl?: string;
  username: string;
  password: string;
  relayId?: string;
  savedAt: number;
}

export interface TokenFlyConfigFile {
  workspace?: string;
  workspaces?: string[];
  port?: number;
  maxSessions?: number;
  dataDir?: string;
  ephemeral?: boolean;
  storageKey?: string;
  relay?: {
    url?: string;
    publicUrl?: string;
    username?: string;
    password?: string;
    id?: string;
    adminToken?: string;
  };
  webrtc?: {
    iceServers?: string;
    stunUrls?: string[];
    turnUrls?: string[];
    turnSecret?: string;
    turnUsername?: string;
    turnPassword?: string;
    turnTtlSeconds?: number;
  };
}

export interface ResolvedTokenFlyConfig {
  configPath: string;
  configLoaded: boolean;
  primaryWorkspace: string;
  extraWorkspaces: string[];
  port: number;
  maxSessions: number;
  dataDir?: string;
  ephemeral: boolean;
  storageKey?: string;
  relayUrl?: string;
  publicRelayUrl?: string;
  relayUsername?: string;
  relayPassword?: string;
  relayId?: string;
  relayAdminToken?: string;
  iceServersRaw?: string;
  iceEnv: Record<string, string | undefined>;
  pairOnStart: boolean;
  jsonReady: boolean;
  noInteractive: boolean;
}

function asTable(value: TomlValue | undefined, name: string): TomlTable | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`config.toml: "${name}" must be a table`);
  }
  return value;
}

function asOptionalString(value: TomlValue | undefined, name: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new Error(`config.toml: "${name}" must be a string`);
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function asOptionalInt(value: TomlValue | undefined, name: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new Error(`config.toml: "${name}" must be an integer`);
  }
  return value;
}

function asOptionalBool(value: TomlValue | undefined, name: string): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') throw new Error(`config.toml: "${name}" must be a boolean`);
  return value;
}

function asOptionalStringArray(value: TomlValue | undefined, name: string): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new Error(`config.toml: "${name}" must be an array of strings`);
  }
  return (value as string[]).map((item) => item.trim()).filter(Boolean);
}

export function parseTokenFlyConfigToml(content: string): TokenFlyConfigFile {
  const table = parseToml(content);
  const relayTable = asTable(table.relay, 'relay');
  const webrtcTable = asTable(table.webrtc, 'webrtc');

  return {
    workspace: asOptionalString(table.workspace, 'workspace'),
    workspaces: asOptionalStringArray(table.workspaces, 'workspaces'),
    port: asOptionalInt(table.port, 'port'),
    maxSessions: asOptionalInt(table.max_sessions, 'max_sessions'),
    dataDir: asOptionalString(table.data_dir, 'data_dir'),
    ephemeral: asOptionalBool(table.ephemeral, 'ephemeral'),
    storageKey: asOptionalString(table.storage_key, 'storage_key'),
    relay: relayTable
      ? {
          url: asOptionalString(relayTable.url, 'relay.url'),
          publicUrl: asOptionalString(relayTable.public_url, 'relay.public_url'),
          username: asOptionalString(relayTable.username, 'relay.username'),
          password: asOptionalString(relayTable.password, 'relay.password'),
          id: asOptionalString(relayTable.id, 'relay.id'),
          adminToken: asOptionalString(relayTable.admin_token, 'relay.admin_token'),
        }
      : undefined,
    webrtc: webrtcTable
      ? {
          iceServers: asOptionalString(webrtcTable.ice_servers, 'webrtc.ice_servers'),
          stunUrls: asOptionalStringArray(webrtcTable.stun_urls, 'webrtc.stun_urls'),
          turnUrls: asOptionalStringArray(webrtcTable.turn_urls, 'webrtc.turn_urls'),
          turnSecret: asOptionalString(webrtcTable.turn_secret, 'webrtc.turn_secret'),
          turnUsername: asOptionalString(webrtcTable.turn_username, 'webrtc.turn_username'),
          turnPassword: asOptionalString(webrtcTable.turn_password, 'webrtc.turn_password'),
          turnTtlSeconds: asOptionalInt(webrtcTable.turn_ttl_seconds, 'webrtc.turn_ttl_seconds'),
        }
      : undefined,
  };
}

export function getDefaultConfigPath(platform: PlatformAdapter = currentPlatform, homeDir?: string): string {
  return join(platform.getDefaultDataDir(homeDir), CONFIG_FILE_NAME);
}

export function renderDefaultConfigToml(options: { workspace?: string } = {}): string {
  const escapedWorkspace = (options.workspace ?? '~/projects').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return [
    '# TokenFly Configuration (~/.tokenfly/config.toml)',
    '# Precedence: CLI flags > Environment variables > config.toml > Built-in defaults',
    '',
    '# Primary workspace directory (supports ~ expansion)',
    `workspace = "${escapedWorkspace}"`,
    '',
    '# Additional allowed workspace directories',
    'workspaces = []',
    '',
    '# Local loopback API port (0 = auto-assign free port)',
    `port = ${DEFAULT_PORT}`,
    '',
    '# Maximum concurrent live agent sessions (1-32)',
    `max_sessions = ${DEFAULT_MAX_SESSIONS}`,
    '',
    '# Persistent data directory (defaults to ~/.tokenfly)',
    '# data_dir = "~/.tokenfly"',
    '',
    '# Set to true to keep sessions in memory only without disk persistence',
    'ephemeral = false',
    '',
    '# Optional base64-encoded 32-byte storage key.',
    '# If omitted, TokenFly auto-generates ~/.tokenfly/storage.key (0600).',
    '# TOKENFLY_STORAGE_KEY env var always takes precedence.',
    '# storage_key = ""',
    '',
    '[relay]',
    '# Relay connects on demand when pairing, unless credentials are saved here or via `tokenfly relay login`.',
    '# url = "https://relay.example.com"',
    '# public_url = "https://relay.example.com"',
    '# username = ""',
    '# password = ""',
    '',
    '[webrtc]',
    '# stun_urls = ["stun:stun.l.google.com:19302"]',
    '# turn_urls = []',
    '# turn_secret = ""',
    '# turn_username = ""',
    '# turn_password = ""',
    '# turn_ttl_seconds = 300',
    '',
  ].join('\n');
}

export function initTokenFlyConfigFile(options: {
  configPath?: string;
  workspace?: string;
  force?: boolean;
  platform?: PlatformAdapter;
  homeDir?: string;
}): string {
  const platform = options.platform ?? currentPlatform;
  const targetPath = options.configPath
    ? expandWorkspaceInputPath(options.configPath)
    : getDefaultConfigPath(platform, options.homeDir);

  if (existsSync(targetPath) && !options.force) {
    throw new Error(`Config file already exists: ${targetPath} (pass --force to overwrite)`);
  }
  mkdirSync(dirname(targetPath), { recursive: true, mode: 0o700 });
  const fd = openSync(targetPath, 'w', 0o600);
  try {
    writeFileSync(fd, renderDefaultConfigToml({ workspace: options.workspace }), 'utf8');
  } finally {
    closeSync(fd);
  }
  return targetPath;
}

export function loadOrCreateStorageKey(
  dataDir: string,
  explicitKey?: string,
): { key: Buffer; source: 'env-or-config' | 'key-file' | 'generated'; keyPath?: string } {
  if (explicitKey?.trim()) {
    return { key: parseStorageKey(explicitKey.trim()), source: 'env-or-config' };
  }
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const keyPath = join(dataDir, STORAGE_KEY_FILE_NAME);
  if (existsSync(keyPath)) {
    const raw = readFileSync(keyPath, 'utf8').trim();
    return { key: parseStorageKey(raw), source: 'key-file', keyPath };
  }
  const key = randomBytes(32);
  const fd = openSync(keyPath, 'w', 0o600);
  try {
    writeFileSync(fd, `${key.toString('base64')}\n`, 'utf8');
  } finally {
    closeSync(fd);
  }
  return { key, source: 'generated', keyPath };
}

export function cliArgValue(argv: readonly string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : undefined;
}

function cliArgList(argv: readonly string[], name: string): string[] {
  const results: string[] = [];
  for (let i = 0; i < argv.length - 1; i++) {
    if (argv[i] === name) results.push(argv[i + 1]);
  }
  return results;
}

export function resolveConfigPath(options: {
  argv: readonly string[];
  env?: NodeJS.ProcessEnv;
  platform?: PlatformAdapter;
  homeDir?: string;
}): { configPath: string; explicit: boolean } {
  const env = options.env ?? process.env;
  const platform = options.platform ?? currentPlatform;
  const explicitConfigArg = cliArgValue(options.argv, '--config') ?? env.TOKENFLY_CONFIG;
  return {
    configPath: explicitConfigArg
      ? expandWorkspaceInputPath(explicitConfigArg)
      : getDefaultConfigPath(platform, options.homeDir),
    explicit: Boolean(explicitConfigArg),
  };
}

export function resolveTokenFlyConfig(options: {
  argv: readonly string[];
  env?: NodeJS.ProcessEnv;
  platform?: PlatformAdapter;
  homeDir?: string;
  requireWorkspace?: boolean;
}): ResolvedTokenFlyConfig {
  const { argv } = options;
  const env = options.env ?? process.env;
  const platform = options.platform ?? currentPlatform;
  const { configPath, explicit } = resolveConfigPath(options);

  let fileConfig: TokenFlyConfigFile = {};
  let configLoaded = false;
  if (existsSync(configPath)) {
    fileConfig = parseTokenFlyConfigToml(readFileSync(configPath, 'utf8'));
    configLoaded = true;
  } else if (explicit) {
    throw new Error(`Config file not found: ${configPath}`);
  }

  const cliWorkspaces = cliArgList(argv, '--workspace');
  const primaryWorkspaceRaw = cliWorkspaces[0] ?? fileConfig.workspace;
  if (!primaryWorkspaceRaw && options.requireWorkspace !== false) {
    throw new Error(`Workspace is required. Pass --workspace <dir> or configure it in ${configPath}`);
  }

  const extraWorkspacesRaw = [
    ...(fileConfig.workspaces ?? []),
    ...cliWorkspaces.slice(1),
    ...(cliArgValue(argv, '--workspaces')?.split(',').map((s) => s.trim()).filter(Boolean) ?? []),
  ];

  const portArg = cliArgValue(argv, '--port');
  const port = portArg !== undefined ? Number(portArg) : (fileConfig.port ?? DEFAULT_PORT);
  const maxSessionsArg = cliArgValue(argv, '--max-sessions');
  const maxSessions = maxSessionsArg !== undefined
    ? Number(maxSessionsArg)
    : (fileConfig.maxSessions ?? DEFAULT_MAX_SESSIONS);

  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid port: ${port} (expected 0..65535)`);
  }
  if (!Number.isInteger(maxSessions) || maxSessions < 1 || maxSessions > 32) {
    throw new Error(`Invalid max_sessions: ${maxSessions} (expected 1..32)`);
  }

  const ephemeral = argv.includes('--ephemeral') || (!cliArgValue(argv, '--data-dir') && fileConfig.ephemeral === true);
  const dataDirRaw = cliArgValue(argv, '--data-dir') ?? env.TOKENFLY_DATA_DIR ?? fileConfig.dataDir;
  const dataDir = ephemeral
    ? undefined
    : expandWorkspaceInputPath(dataDirRaw ?? platform.getDefaultDataDir(options.homeDir));

  const storageKey = env.TOKENFLY_STORAGE_KEY?.trim() || fileConfig.storageKey;
  const relayUrl = cliArgValue(argv, '--relay') ?? env.TOKENFLY_RELAY_URL ?? fileConfig.relay?.url;
  const publicRelayUrl = cliArgValue(argv, '--public-relay') ?? env.TOKENFLY_PUBLIC_RELAY_URL ?? fileConfig.relay?.publicUrl;
  const relayUsername = cliArgValue(argv, '--relay-username') ?? env.TOKENFLY_RELAY_USERNAME ?? fileConfig.relay?.username;
  const relayPassword = cliArgValue(argv, '--relay-password') ?? env.TOKENFLY_RELAY_PASSWORD ?? fileConfig.relay?.password;
  const relayId = cliArgValue(argv, '--relay-id') ?? fileConfig.relay?.id;
  const relayAdminToken = cliArgValue(argv, '--relay-admin-token')
    ?? env.TOKENFLY_RELAY_ADMIN_TOKEN
    ?? fileConfig.relay?.adminToken;

  if (relayId && !relayUrl) {
    throw new Error('--relay-id / relay.id requires --relay / relay.url');
  }

  const iceServersRaw = cliArgValue(argv, '--ice-servers')
    ?? env.TOKENFLY_ICE_SERVERS
    ?? fileConfig.webrtc?.iceServers;

  const iceEnv: Record<string, string | undefined> = {
    TOKENFLY_STUN_URLS: env.TOKENFLY_STUN_URLS ?? fileConfig.webrtc?.stunUrls?.join(','),
    TOKENFLY_TURN_URLS: env.TOKENFLY_TURN_URLS ?? fileConfig.webrtc?.turnUrls?.join(','),
    TOKENFLY_TURN_SECRET: env.TOKENFLY_TURN_SECRET ?? fileConfig.webrtc?.turnSecret,
    TOKENFLY_TURN_USERNAME: env.TOKENFLY_TURN_USERNAME ?? fileConfig.webrtc?.turnUsername,
    TOKENFLY_TURN_PASSWORD: env.TOKENFLY_TURN_PASSWORD ?? fileConfig.webrtc?.turnPassword,
    TOKENFLY_TURN_TTL_SECONDS: env.TOKENFLY_TURN_TTL_SECONDS
      ?? (fileConfig.webrtc?.turnTtlSeconds !== undefined ? String(fileConfig.webrtc.turnTtlSeconds) : undefined),
  };

  return {
    configPath,
    configLoaded,
    primaryWorkspace: primaryWorkspaceRaw ? expandWorkspaceInputPath(primaryWorkspaceRaw) : '',
    extraWorkspaces: extraWorkspacesRaw.map((dir) => expandWorkspaceInputPath(dir)),
    port,
    maxSessions,
    dataDir,
    ephemeral,
    storageKey,
    relayUrl,
    publicRelayUrl,
    relayUsername,
    relayPassword,
    relayId,
    relayAdminToken,
    iceServersRaw,
    iceEnv,
    pairOnStart: argv.includes('--pair'),
    jsonReady: argv.includes('--json-ready'),
    noInteractive: argv.includes('--no-interactive'),
  };
}

/** Returns a safe display snapshot of the resolved config with secrets redacted. */
export function redactResolvedConfig(config: ResolvedTokenFlyConfig): Record<string, unknown> {
  return {
    configPath: config.configPath,
    configLoaded: config.configLoaded,
    workspace: config.primaryWorkspace || null,
    workspaces: config.extraWorkspaces,
    port: config.port,
    maxSessions: config.maxSessions,
    dataDir: config.dataDir ?? null,
    ephemeral: config.ephemeral,
    storageKeyConfigured: Boolean(config.storageKey),
    relay: config.relayUrl
      ? {
          url: config.relayUrl,
          publicUrl: config.publicRelayUrl ?? null,
          username: config.relayUsername ?? null,
          password: config.relayPassword ? '[redacted]' : null,
          id: config.relayId ?? null,
          adminToken: config.relayAdminToken ? '[redacted]' : null,
        }
      : null,
    webrtc: {
      stunUrls: config.iceEnv.TOKENFLY_STUN_URLS?.split(',').filter(Boolean) ?? [],
      turnUrls: config.iceEnv.TOKENFLY_TURN_URLS?.split(',').filter(Boolean) ?? [],
      turnSecret: config.iceEnv.TOKENFLY_TURN_SECRET ? '[redacted]' : null,
      turnUsername: config.iceEnv.TOKENFLY_TURN_USERNAME ?? null,
      turnPassword: config.iceEnv.TOKENFLY_TURN_PASSWORD ? '[redacted]' : null,
      turnTtlSeconds: config.iceEnv.TOKENFLY_TURN_TTL_SECONDS ? Number(config.iceEnv.TOKENFLY_TURN_TTL_SECONDS) : 300,
    },
  };
}

export function getRelayCredentialsPath(dataDir: string): string {
  return join(dataDir, RELAY_CREDENTIALS_FILE_NAME);
}

export function loadSavedRelayCredentials(dataDir?: string): SavedRelayCredentials | undefined {
  if (!dataDir) return undefined;
  const filePath = getRelayCredentialsPath(dataDir);
  if (!existsSync(filePath)) return undefined;
  try {
    const raw = JSON.parse(readFileSync(filePath, 'utf8')) as Record<string, unknown>;
    if (
      typeof raw.url === 'string' && raw.url.trim() &&
      typeof raw.username === 'string' && raw.username.trim() &&
      typeof raw.password === 'string' && raw.password
    ) {
      return {
        url: raw.url.trim(),
        ...(typeof raw.publicUrl === 'string' && raw.publicUrl.trim() ? { publicUrl: raw.publicUrl.trim() } : {}),
        username: raw.username.trim(),
        password: raw.password,
        ...(typeof raw.relayId === 'string' && raw.relayId.trim() ? { relayId: raw.relayId.trim() } : {}),
        savedAt: typeof raw.savedAt === 'number' ? raw.savedAt : Date.now(),
      };
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export function saveRelayCredentials(dataDir: string, creds: SavedRelayCredentials): string {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const filePath = getRelayCredentialsPath(dataDir);
  const temporaryPath = join(dataDir, `.${RELAY_CREDENTIALS_FILE_NAME}.${randomBytes(12).toString('hex')}.tmp`);
  const fd = openSync(temporaryPath, 'wx', 0o600);
  try {
    try {
      writeFileSync(fd, `${JSON.stringify(creds, null, 2)}\n`, 'utf8');
    } finally {
      closeSync(fd);
    }
    renameSync(temporaryPath, filePath);
  } finally {
    if (existsSync(temporaryPath)) unlinkSync(temporaryPath);
  }
  return filePath;
}

export function clearSavedRelayCredentials(dataDir?: string): boolean {
  if (!dataDir) return false;
  const filePath = getRelayCredentialsPath(dataDir);
  if (!existsSync(filePath)) return false;
  unlinkSync(filePath);
  return true;
}
