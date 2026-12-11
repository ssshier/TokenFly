import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';
import { browseHostDirectories, expandWorkspaceInputPath, WorkspaceBrowser } from '../../packages/workspace/src/browser.ts';
import { EncryptedStore } from '../../packages/storage/src/encrypted-store.ts';
import { SessionManager } from '../../packages/core/src/sessions.ts';
import { parseRemoteRequest } from '../../packages/protocol/src/remote-rpc.ts';
import { RemoteRpcDispatcher } from '../../apps/tokenfly/src/relay-bridge.ts';
import { randomBytes } from 'node:crypto';

test('workspace browser permits bounded text reads and rejects traversal or symlinks', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'tokenfly-workspace-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const project = join(dir, 'project');
  await mkdir(project);
  await writeFile(join(project, 'hello.txt'), 'hello workspace');
  await writeFile(join(project, 'empty.txt'), '');
  await writeFile(join(project, 'limit.txt'), 'x'.repeat(256 * 1024));
  await writeFile(join(project, 'too-large.txt'), 'x'.repeat(256 * 1024 + 1));
  await writeFile(join(project, 'binary.bin'), Buffer.from([0, 1, 2]));
  await writeFile(join(dir, 'outside.txt'), 'outside');
  await symlink(join(dir, 'outside.txt'), join(project, 'link.txt'));
  const browser = new WorkspaceBrowser(await realpath(project));
  assert.equal((await browser.read('hello.txt')).content, 'hello workspace');
  assert.equal((await browser.read('empty.txt')).content, '');
  assert.equal((await browser.read('limit.txt')).size, 256 * 1024);
  await assert.rejects(browser.read('too-large.txt'), /too large/);
  assert.equal((await browser.list()).find((entry) => entry.name === 'link.txt')?.kind, 'symlink');
  await assert.rejects(browser.read('../outside.txt'), /outside/);
  await assert.rejects(browser.read('link.txt'), /Symbolic links/);
  await assert.rejects(browser.read('binary.bin'), /Binary/);
});

test('Git diff only includes changes inside the registered workspace', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'tokenfly-diff-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const project = join(dir, 'project');
  await mkdir(project);
  execFileSync('git', ['init', '-q', dir]);
  await writeFile(join(project, 'inside.txt'), 'before\n');
  await writeFile(join(dir, 'outside.txt'), 'before\n');
  execFileSync('git', ['-C', dir, 'add', '.']);
  execFileSync('git', ['-C', dir, '-c', 'user.name=TokenFly Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'baseline']);
  await writeFile(join(project, 'inside.txt'), 'staged change\n');
  execFileSync('git', ['-C', dir, 'add', 'project/inside.txt']);
  await writeFile(join(project, 'inside.txt'), 'unstaged change\n');
  await writeFile(join(dir, 'outside.txt'), 'outside change\n');
  const result = await new WorkspaceBrowser(await realpath(project)).diff();
  assert.match(result.staged, /staged change/);
  assert.match(result.unstaged, /unstaged change/);
  assert.doesNotMatch(result.staged + result.unstaged, /outside change/);
});

test('browseHostDirectories lists folders, toggles hidden dirs, and handles ~ paths safely', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'tokenfly-host-browse-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const realDir = await realpath(dir);
  await mkdir(join(realDir, 'alpha'));
  await mkdir(join(realDir, 'beta'));
  await mkdir(join(realDir, '.hidden-dir'));
  await writeFile(join(realDir, 'file.txt'), 'not a dir');
  await symlink(join(realDir, 'alpha'), join(realDir, 'alpha-link'));
  await symlink(join(realDir, 'missing-target'), join(realDir, 'broken-link'));

  assert.equal(expandWorkspaceInputPath('~'), homedir());
  assert.equal(expandWorkspaceInputPath('~/Projects'), join(homedir(), 'Projects'));

  const visibleOnly = await browseHostDirectories({
    path: realDir,
    includeHidden: false,
    defaultWorkspace: join(realDir, 'alpha'),
    registeredWorkspaces: [join(realDir, 'alpha')],
  });
  assert.equal(visibleOnly.currentPath, realDir);
  assert.ok(visibleOnly.parentPath !== null);
  assert.deepEqual(
    visibleOnly.directories.map((item) => ({ name: item.name, registered: item.registered })),
    [
      { name: 'alpha', registered: true },
      { name: 'alpha-link', registered: true },
      { name: 'beta', registered: false },
    ],
  );

  const withHidden = await browseHostDirectories({
    path: realDir,
    includeHidden: true,
    defaultWorkspace: join(realDir, 'alpha'),
    registeredWorkspaces: [join(realDir, 'alpha')],
  });
  assert.ok(withHidden.directories.some((item) => item.name === '.hidden-dir'));
});

test('SessionManager persists dynamically registered PC workspaces and exposes RPCs', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'tokenfly-ws-persist-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const defaultWs = join(root, 'default-ws');
  const extraWs = join(root, 'extra-ws');
  const dbDir = join(root, 'db');
  await mkdir(defaultWs);
  await mkdir(extraWs);
  const key = randomBytes(32);

  const store1 = new EncryptedStore(dbDir, key);
  const manager1 = new SessionManager({ workspace: defaultWs, store: store1 });
  const dispatcher = new RemoteRpcDispatcher(manager1, 'device-test-01');

  const browseReq = parseRemoteRequest(Buffer.from(JSON.stringify({
    kind: 'request',
    requestId: 'req-browse-1',
    method: 'workspaces.browse',
    params: { path: root, includeHidden: false },
  })));
  const browseResp = await dispatcher.dispatch(browseReq);
  assert.equal(browseResp.ok, true);
  assert.ok((browseResp.result as { directories: Array<{ name: string }> }).directories.some((d) => d.name === 'extra-ws'));

  const regReq = parseRemoteRequest(Buffer.from(JSON.stringify({
    kind: 'request',
    requestId: 'req-reg-1',
    method: 'workspaces.register',
    params: { path: extraWs },
  })));
  const regResp = await dispatcher.dispatch(regReq);
  assert.equal(regResp.ok, true);
  assert.equal((regResp.result as { workspaces: string[] }).workspaces.length, 2);
  manager1.close();

  // Restart Daemon with EncryptedStore and confirm the registered workspace survived.
  const store2 = new EncryptedStore(dbDir, key);
  const manager2 = new SessionManager({ workspace: defaultWs, store: store2 });
  assert.equal(manager2.listWorkspaces().length, 2);
  assert.ok(manager2.listWorkspaces().includes(await realpath(extraWs)));

  const dispatcher2 = new RemoteRpcDispatcher(manager2, 'device-test-01');
  const denyRemoveDefault = await dispatcher2.dispatch(parseRemoteRequest(Buffer.from(JSON.stringify({
    kind: 'request',
    requestId: 'req-rem-default',
    method: 'workspaces.remove',
    params: { path: defaultWs },
  }))));
  assert.equal(denyRemoveDefault.ok, false);

  const removeExtra = await dispatcher2.dispatch(parseRemoteRequest(Buffer.from(JSON.stringify({
    kind: 'request',
    requestId: 'req-rem-extra',
    method: 'workspaces.remove',
    params: { path: extraWs },
  }))));
  assert.equal(removeExtra.ok, true);
  assert.equal((removeExtra.result as { workspaces: string[] }).workspaces.length, 1);

  manager2.close();
});
