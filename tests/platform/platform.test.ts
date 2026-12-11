import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import {
  darwinPlatform,
  getPlatformAdapter,
  linuxPlatform,
  win32Platform,
} from '../../packages/platform/src/index.ts';

test('getPlatformAdapter selects independent adapter per OS', () => {
  assert.equal(getPlatformAdapter('darwin').id, 'darwin');
  assert.equal(getPlatformAdapter('win32').id, 'win32');
  assert.equal(getPlatformAdapter('linux').id, 'linux');
  assert.equal(getPlatformAdapter('freebsd').id, 'linux');
});

test('all platform adapters resolve default data dir to ~/.tokenfly', () => {
  assert.equal(darwinPlatform.getDefaultDataDir('/Users/alice'), join('/Users/alice', '.tokenfly'));
  assert.equal(linuxPlatform.getDefaultDataDir('/home/alice'), join('/home/alice', '.tokenfly'));
  assert.equal(win32Platform.getDefaultDataDir('C:\\Users\\alice'), join('C:\\Users\\alice', '.tokenfly'));
});

test('win32Platform exposes Windows env keys, git NUL config, case-insensitive path check, and drive roots', async () => {
  const extraKeys = win32Platform.getExtraAgentEnvKeys();
  assert.ok(extraKeys.includes('APPDATA'));
  assert.ok(extraKeys.includes('COMSPEC'));
  assert.ok(extraKeys.includes('PATHEXT'));

  const gitEnv = win32Platform.buildGitEnv({
    PATH: 'C:\\Windows\\System32',
    SYSTEMROOT: 'C:\\Windows',
    COMSPEC: 'C:\\Windows\\System32\\cmd.exe',
  });
  assert.equal(gitEnv.GIT_CONFIG_GLOBAL, 'NUL');
  assert.equal(gitEnv.SYSTEMROOT, 'C:\\Windows');
  assert.equal(gitEnv.COMSPEC, 'C:\\Windows\\System32\\cmd.exe');

  assert.equal(win32Platform.isPathInside('C:\\Repo\\.tokenfly-uploads', 'c:\\repo\\.tokenfly-uploads\\file.png'), true);
  assert.equal(win32Platform.isPathInside('C:\\Repo\\.tokenfly-uploads', 'C:\\Repo\\.tokenfly-uploads-evil\\file.png'), false);

  const roots = await win32Platform.listExtraDirectoryRoots(async (candidate) => (
    candidate === 'C:\\' || candidate === 'D:\\' ? candidate : null
  ));
  assert.deepEqual(roots, [
    { label: '磁盘 (C:\\)', path: 'C:\\' },
    { label: '磁盘 (D:\\)', path: 'D:\\' },
  ]);
});

test('darwinPlatform and linuxPlatform use POSIX git config and no extra drive roots', async () => {
  for (const adapter of [darwinPlatform, linuxPlatform]) {
    assert.deepEqual(adapter.getExtraAgentEnvKeys(), []);
    assert.equal(adapter.buildGitEnv({ PATH: '/usr/bin' }).GIT_CONFIG_GLOBAL, '/dev/null');
    assert.deepEqual(await adapter.listExtraDirectoryRoots(async (c) => c), []);
  }
});
