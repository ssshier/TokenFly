import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  initDaemonConfigFile,
  loadOrCreateStorageKey,
  parseDaemonConfigToml,
  resolveDaemonConfig,
} from '../../apps/daemon/src/config.ts';
import { parseToml } from '../../apps/daemon/src/toml.ts';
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

test('initDaemonConfigFile creates ~/.tokenfly/config.toml and resolveDaemonConfig defaults dataDir to ~/.tokenfly', () => {
  const fakeHome = mkdtempSync(join(tmpdir(), 'tokenfly-home-'));
  try {
    const configPath = initDaemonConfigFile({
      workspace: '/tmp/my-repo',
      platform: linuxPlatform,
      homeDir: fakeHome,
    });
    assert.equal(configPath, join(fakeHome, '.tokenfly', 'config.toml'));
    const raw = readFileSync(configPath, 'utf8');
    const parsedFile = parseDaemonConfigToml(raw);
    assert.equal(parsedFile.workspace, '/tmp/my-repo');

    const resolved = resolveDaemonConfig({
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

test('CLI flags and env vars override config.toml values', () => {
  const fakeHome = mkdtempSync(join(tmpdir(), 'tokenfly-override-'));
  try {
    const customConfig = join(fakeHome, 'custom.toml');
    writeFileSync(customConfig, [
      'workspace = "/from-config"',
      'port = 9100',
      'max_sessions = 4',
      '[relay]',
      'url = "http://127.0.0.1:8789"',
      'id = "0123456789abcdef0123456789abcdef"',
      'admin_token = "from-toml-token"',
    ].join('\n'));

    const resolved = resolveDaemonConfig({
      argv: ['node', 'cli.ts', '--config', customConfig, '--workspace', '/from-cli', '--port', '9200'],
      env: { TOKENFLY_RELAY_ADMIN_TOKEN: 'from-env-token' },
      platform: linuxPlatform,
      homeDir: fakeHome,
    });
    assert.equal(resolved.primaryWorkspace, '/from-cli');
    assert.equal(resolved.port, 9200);
    assert.equal(resolved.maxSessions, 4);
    assert.equal(resolved.relayAdminToken, 'from-env-token');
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
