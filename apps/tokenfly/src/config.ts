import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { currentPlatform, type PlatformAdapter } from '../../../packages/platform/src/index.ts';
import { parseStorageKey } from '../../../packages/storage/src/encrypted-store.ts';
import { expandWorkspaceInputPath } from '../../../packages/workspace/src/browser.ts';
import { parseToml, type TomlTable, type TomlValue } from './toml.ts';

export const DEFAULT_PORT = 8787;
export const DEFAULT_MAX_SESSIONS = 8;
export const CONFIG_FILE_NAME = 'config.toml';
export const DEFAULT_WORKSPACE_DISPLAY = '~/.tokenfly/workspace/projects/default';
export const STORAGE_KEY_FILE_NAME = 'storage.key';
export const RELAY_CREDENTIALS_FILE_NAME = 'relay-credentials.json';
export const RELAY_CREDENTIALS_ENC_FILE_NAME = 'relay-credentials.enc';
const RELAY_CREDENTIALS_AAD = Buffer.from('tokenfly-v1:relay-credentials', 'utf8');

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
  usingDefaultWorkspace: boolean;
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

export function getDefaultWorkspacePath(platform: PlatformAdapter = currentPlatform, homeDir?: string): string {
  return join(platform.getDefaultDataDir(homeDir), 'workspace', 'projects', 'default');
}

export function renderDefaultConfigToml(options: { workspace?: string } = {}): string {
  const escapedWorkspace = (options.workspace ?? DEFAULT_WORKSPACE_DISPLAY).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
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
  if (!options.workspace) {
    mkdirSync(getDefaultWorkspacePath(platform, options.homeDir), { recursive: true, mode: 0o700 });
  }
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
  const explicitWorkspaceRaw = cliWorkspaces[0] ?? fileConfig.workspace;
  const usingDefaultWorkspace = !explicitWorkspaceRaw;
  const primaryWorkspace = explicitWorkspaceRaw
    ? expandWorkspaceInputPath(explicitWorkspaceRaw)
    : getDefaultWorkspacePath(platform, options.homeDir);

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
    primaryWorkspace,
    usingDefaultWorkspace,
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

export function getEncryptedRelayCredentialsPath(dataDir: string): string {
  return join(dataDir, RELAY_CREDENTIALS_ENC_FILE_NAME);
}

function parseSavedRelayCredentialsObject(raw: unknown): SavedRelayCredentials | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  if (
    typeof obj.url === 'string' && obj.url.trim() &&
    typeof obj.username === 'string' && obj.username.trim() &&
    typeof obj.password === 'string' && obj.password
  ) {
    return {
      url: obj.url.trim(),
      ...(typeof obj.publicUrl === 'string' && obj.publicUrl.trim() ? { publicUrl: obj.publicUrl.trim() } : {}),
      username: obj.username.trim(),
      password: obj.password,
      ...(typeof obj.relayId === 'string' && obj.relayId.trim() ? { relayId: obj.relayId.trim() } : {}),
      savedAt: typeof obj.savedAt === 'number' ? obj.savedAt : Date.now(),
    };
  }
  return undefined;
}

function loadExistingStorageKey(dataDir: string, explicitKey?: string): Buffer | undefined {
  if (explicitKey?.trim()) {
    return parseStorageKey(explicitKey.trim());
  }
  const keyPath = join(dataDir, STORAGE_KEY_FILE_NAME);
  if (!existsSync(keyPath)) return undefined;
  return parseStorageKey(readFileSync(keyPath, 'utf8').trim());
}

function encryptRelayCredentials(key: Buffer, creds: SavedRelayCredentials): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(RELAY_CREDENTIALS_AAD);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(creds), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${JSON.stringify({
    v: 1,
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ciphertext: ciphertext.toString('base64'),
  })}\n`;
}

function decryptRelayCredentials(key: Buffer, content: string): SavedRelayCredentials | undefined {
  const envelope = JSON.parse(content) as Record<string, unknown>;
  if (
    envelope.v !== 1 ||
    typeof envelope.iv !== 'string' ||
    typeof envelope.tag !== 'string' ||
    typeof envelope.ciphertext !== 'string'
  ) {
    return undefined;
  }
  const iv = Buffer.from(envelope.iv, 'base64');
  const tag = Buffer.from(envelope.tag, 'base64');
  const ciphertext = Buffer.from(envelope.ciphertext, 'base64');
  if (iv.length !== 12 || tag.length !== 16) return undefined;
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(RELAY_CREDENTIALS_AAD);
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  return parseSavedRelayCredentialsObject(JSON.parse(plaintext));
}

export function loadSavedRelayCredentials(dataDir?: string, explicitStorageKey?: string): SavedRelayCredentials | undefined {
  if (!dataDir) return undefined;
  const encPath = getEncryptedRelayCredentialsPath(dataDir);
  if (existsSync(encPath)) {
    let key: Buffer | undefined;
    try {
      key = loadExistingStorageKey(dataDir, explicitStorageKey);
      if (!key) return undefined;
      return decryptRelayCredentials(key, readFileSync(encPath, 'utf8'));
    } catch {
      return undefined;
    } finally {
      key?.fill(0);
    }
  }
  const legacyPath = getRelayCredentialsPath(dataDir);
  if (!existsSync(legacyPath)) return undefined;
  try {
    const parsed = parseSavedRelayCredentialsObject(JSON.parse(readFileSync(legacyPath, 'utf8')));
    if (!parsed) return undefined;
    // Auto-migrate legacy plaintext relay-credentials.json to encrypted relay-credentials.enc.
    try {
      saveRelayCredentials(dataDir, parsed, explicitStorageKey);
    } catch {
      // Keep returning credentials even if dataDir is temporarily read-only.
    }
    return parsed;
  } catch {
    return undefined;
  }
}

export function saveRelayCredentials(dataDir: string, creds: SavedRelayCredentials, explicitStorageKey?: string): string {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const { key } = loadOrCreateStorageKey(dataDir, explicitStorageKey);
  const filePath = getEncryptedRelayCredentialsPath(dataDir);
  const temporaryPath = join(dataDir, `.${RELAY_CREDENTIALS_ENC_FILE_NAME}.${randomBytes(12).toString('hex')}.tmp`);
  try {
    const payload = encryptRelayCredentials(key, creds);
    const fd = openSync(temporaryPath, 'wx', 0o600);
    try {
      writeFileSync(fd, payload, 'utf8');
    } finally {
      closeSync(fd);
    }
    renameSync(temporaryPath, filePath);
    const legacyPath = getRelayCredentialsPath(dataDir);
    if (existsSync(legacyPath)) {
      try { unlinkSync(legacyPath); } catch { /* ignore */ }
    }
  } finally {
    key.fill(0);
    if (existsSync(temporaryPath)) unlinkSync(temporaryPath);
  }
  return filePath;
}

export function clearSavedRelayCredentials(dataDir?: string): boolean {
  if (!dataDir) return false;
  let removed = false;
  for (const filePath of [getEncryptedRelayCredentialsPath(dataDir), getRelayCredentialsPath(dataDir)]) {
    if (existsSync(filePath)) {
      unlinkSync(filePath);
      removed = true;
    }
  }
  return removed;
}
