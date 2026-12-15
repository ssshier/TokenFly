import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  DEFAULT_WORKSPACE_DISPLAY,
  getDefaultWorkspacePath,
  initTokenFlyConfigFile,
  loadOrCreateStorageKey,
  parseTokenFlyConfigToml,
  redactResolvedConfig,
  resolveTokenFlyConfig,
} from '../../apps/tokenfly/src/config.ts';
import { runDoctor } from '../../apps/tokenfly/src/doctor.ts';
import { parseToml } from '../../apps/tokenfly/src/toml.ts';
import { linuxPlatform } from '../../packages/platform/src/index.ts';

test('parseToml handles tables, comments, literal strings, booleans, ints, and multi-line arrays', () => {
  const parsed = parseToml(`
    # Leading comment
    workspace = 'C:\\Users\\dev\\repo'
    port = 9000 # inline comment
    ephemeral = false
    workspaces = [
      "~/a",
      "~/b", # trailing comma
    ]

    [relay]
    url = "https://relay.example.com"
    id = "0123456789abcdef0123456789abcdef"

    [webrtc]
    stun_urls = ["stun:stun.l.google.com:19302"]
    turn_ttl_seconds = 600
  `);

  assert.equal(parsed.workspace, 'C:\\Users\\dev\\repo');
  assert.equal(parsed.port, 9000);
  assert.equal(parsed.ephemeral, false);
  assert.deepEqual(parsed.workspaces, ['~/a', '~/b']);
  assert.deepEqual(parsed.relay, {
    url: 'https://relay.example.com',
    id: '0123456789abcdef0123456789abcdef',
  });
  assert.deepEqual(parsed.webrtc, {
    stun_urls: ['stun:stun.l.google.com:19302'],
    turn_ttl_seconds: 600,
  });
});

test('initTokenFlyConfigFile creates ~/.tokenfly/config.toml and resolveTokenFlyConfig defaults dataDir to ~/.tokenfly', () => {
  const fakeHome = mkdtempSync(join(tmpdir(), 'tokenfly-home-'));
  try {
    const configPath = initTokenFlyConfigFile({
      workspace: '/tmp/my-repo',
      platform: linuxPlatform,
      homeDir: fakeHome,
    });
    assert.equal(configPath, join(fakeHome, '.tokenfly', 'config.toml'));
    const raw = readFileSync(configPath, 'utf8');
    const parsedFile = parseTokenFlyConfigToml(raw);
    assert.equal(parsedFile.workspace, '/tmp/my-repo');

    const resolved = resolveTokenFlyConfig({
      argv: ['node', 'cli.ts'],
      env: {},
      platform: linuxPlatform,
      homeDir: fakeHome,
    });
    assert.equal(resolved.configLoaded, true);
    assert.equal(resolved.primaryWorkspace, '/tmp/my-repo');
    assert.equal(resolved.dataDir, join(fakeHome, '.tokenfly'));
    assert.equal(resolved.port, 8787);
    assert.equal(resolved.maxSessions, 8);
  } finally {
    rmSync(fakeHome, { recursive: true, force: true });
  }
});

test('CLI flags and env vars override config.toml, support port=0 / json-ready, and redact secrets', () => {
  const fakeHome = mkdtempSync(join(tmpdir(), 'tokenfly-override-'));
  try {
    const customConfig = join(fakeHome, 'custom.toml');
    writeFileSync(customConfig, [
      'workspace = "/from-config"',
      'port = 9100',
      'max_sessions = 4',
      '[relay]',
      'url = "http://127.0.0.1:8789"',
      'username = "from-toml-user"',
      'password = "from-toml-password"',
      '[webrtc]',
      'turn_urls = ["turn:turn.example.com:3478"]',
      'turn_secret = "super-secret"',
    ].join('\n'));

    const resolved = resolveTokenFlyConfig({
      argv: ['node', 'cli.ts', 'start', '--config', customConfig, '--workspace', '/from-cli', '--port', '0', '--json-ready', '--no-interactive'],
      env: { TOKENFLY_RELAY_PASSWORD: 'from-env-password' },
      platform: linuxPlatform,
      homeDir: fakeHome,
    });
    assert.equal(resolved.primaryWorkspace, '/from-cli');
    assert.equal(resolved.port, 0);
    assert.equal(resolved.maxSessions, 4);
    assert.equal(resolved.relayUsername, 'from-toml-user');
    assert.equal(resolved.relayPassword, 'from-env-password');
    assert.equal(resolved.jsonReady, true);
    assert.equal(resolved.noInteractive, true);

    const safe = redactResolvedConfig(resolved);
    assert.equal((safe.relay as Record<string, unknown>).username, 'from-toml-user');
    assert.equal((safe.relay as Record<string, unknown>).password, '[redacted]');
    assert.equal((safe.webrtc as Record<string, unknown>).turnSecret, '[redacted]');
  } finally {
    rmSync(fakeHome, { recursive: true, force: true });
  }
});

test('loadOrCreateStorageKey generates and persists storage.key under dataDir', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tokenfly-key-'));
  try {
    const first = loadOrCreateStorageKey(dir);
    assert.equal(first.source, 'generated');
    assert.equal(first.key.byteLength, 32);

    const second = loadOrCreateStorageKey(dir);
    assert.equal(second.source, 'key-file');
    assert.deepEqual(second.key, first.key);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('runDoctor reports platform, storage, and workspace checks', async () => {
  const fakeHome = mkdtempSync(join(tmpdir(), 'tokenfly-doctor-'));
  try {
    initTokenFlyConfigFile({
      workspace: fakeHome,
      platform: linuxPlatform,
      homeDir: fakeHome,
    });
    const report = await runDoctor({
      argv: ['node', 'cli.ts', 'doctor'],
      env: {},
      platform: linuxPlatform,
      homeDir: fakeHome,
    });
    assert.equal(report.platform, 'linux');
    assert.equal(report.checks.find((c) => c.name === 'config')?.status, 'ok');
    assert.equal(report.checks.find((c) => c.name === 'workspace')?.status, 'ok');
    assert.equal(report.checks.find((c) => c.name === 'storage')?.status, 'ok');
  } finally {
    rmSync(fakeHome, { recursive: true, force: true });
  }
});

test('default workspace falls back to ~/.tokenfly/workspace/projects/default and init creates it', async () => {
  const fakeHome = mkdtempSync(join(tmpdir(), 'tokenfly-default-ws-'));
  try {
    const expectedDefault = getDefaultWorkspacePath(linuxPlatform, fakeHome);
    assert.equal(expectedDefault, join(fakeHome, '.tokenfly', 'workspace', 'projects', 'default'));

    const resolvedWithoutConfig = resolveTokenFlyConfig({
      argv: ['node', 'cli.ts'],
      env: {},
      platform: linuxPlatform,
      homeDir: fakeHome,
    });
    assert.equal(resolvedWithoutConfig.primaryWorkspace, expectedDefault);
    assert.equal(resolvedWithoutConfig.usingDefaultWorkspace, true);

    const doctorBeforeInit = await runDoctor({
      argv: ['node', 'cli.ts', 'doctor'],
      env: {},
      platform: linuxPlatform,
      homeDir: fakeHome,
    });
    const wsCheck = doctorBeforeInit.checks.find((c) => c.name === 'workspace');
    assert.equal(wsCheck?.status, 'ok');
    assert.ok(wsCheck?.detail.includes('will create on first start'));

    const configPath = initTokenFlyConfigFile({
      platform: linuxPlatform,
      homeDir: fakeHome,
    });
    const parsed = parseTokenFlyConfigToml(readFileSync(configPath, 'utf8'));
    assert.equal(parsed.workspace, DEFAULT_WORKSPACE_DISPLAY);
    assert.equal(existsSync(expectedDefault), true);
  } finally {
    rmSync(fakeHome, { recursive: true, force: true });
  }
});
