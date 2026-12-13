import { createHash } from 'node:crypto';
import type { FileHandle } from 'node:fs/promises';
import { constants } from 'node:fs';
import { lstat, open, opendir, realpath, stat } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { promisify } from 'node:util';
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { currentPlatform, type PlatformAdapter } from '../../platform/src/index.ts';

const exec = promisify(execFile);
const MAX_FILE_BYTES = 256 * 1024;
const MAX_HOST_DIRECTORIES = 400;
const MAX_HOST_SCAN_DIRS = 2000;

export interface WorkspaceEntry { name: string; path: string; kind: 'file' | 'directory' | 'symlink' | 'other' }
export interface HostDirectoryRoot { label: string; path: string }
export interface HostDirectoryItem { name: string; path: string; registered: boolean }
export interface HostDirectoryListing {
  currentPath: string;
  parentPath: string | null;
  roots: HostDirectoryRoot[];
  directories: HostDirectoryItem[];
  truncated: boolean;
}

/** Expands a leading `~` or `~/` path prefix against the current host home directory. */
export function expandWorkspaceInputPath(input: string): string {
  const trimmed = input.trim();
  const home = homedir();
  if (!home) return trimmed;
  if (trimmed === '~') return home;
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) return join(home, trimmed.slice(2));
  return trimmed;
}

async function resolveRealDirectory(candidate: string): Promise<string | null> {
  try {
    const resolved = await realpath(candidate);
    return (await stat(resolved)).isDirectory() ? resolved : null;
  } catch {
    return null;
  }
}


/** Lists readable subdirectories on the host PC for interactive workspace picking. */
export async function browseHostDirectories(options: {
  path?: string;
  includeHidden?: boolean;
  defaultWorkspace: string;
  registeredWorkspaces: string[];
  platform?: PlatformAdapter;
}): Promise<HostDirectoryListing> {
  const platform = options.platform ?? currentPlatform;
  const rawInput = options.path?.trim() ?? '';
  if (rawInput.length > 4096 || rawInput.includes('\0')) throw new Error('Invalid directory path');
  const candidate = rawInput ? expandWorkspaceInputPath(rawInput) : (homedir() || options.defaultWorkspace);
  if (!isAbsolute(candidate)) throw new Error('Directory path must be absolute or start with ~');
  const currentPath = await resolveRealDirectory(candidate);
  if (!currentPath) throw new Error('Directory does not exist or is not accessible');

  const registeredSet = new Set(options.registeredWorkspaces);
  const roots: HostDirectoryRoot[] = [];
  const seenRoots = new Set<string>();
  const addRoot = (label: string, rootPath: string | null) => {
    if (!rootPath || seenRoots.has(rootPath)) return;
    seenRoots.add(rootPath);
    roots.push({ label, path: rootPath });
  };

  addRoot('主目录 (~)', await resolveRealDirectory(homedir()));
  addRoot('默认工作区', await resolveRealDirectory(options.defaultWorkspace));
  for (const ws of options.registeredWorkspaces.slice(0, 12)) {
    addRoot(basename(ws) || ws, ws);
  }
  addRoot(`根目录 (${parse(currentPath).root})`, parse(currentPath).root);
  for (const extraRoot of await platform.listExtraDirectoryRoots(resolveRealDirectory)) {
    addRoot(extraRoot.label, extraRoot.path);
  }

  const collected: HostDirectoryItem[] = [];
  let hitScanLimit = false;
  const dir = await opendir(currentPath);
  for await (const entry of dir) {
    if (!options.includeHidden && entry.name.startsWith('.')) continue;
    let isDir = entry.isDirectory();
    let realTarget: string | null = null;
    if (entry.isSymbolicLink()) {
      try {
        realTarget = await realpath(join(currentPath, entry.name));
        isDir = (await stat(realTarget)).isDirectory();
      } catch {
        isDir = false;
      }
    }
    if (!isDir) continue;
    const childPath = join(currentPath, entry.name);
    collected.push({
      name: entry.name,
      path: childPath,
      registered: registeredSet.has(childPath) || (realTarget !== null && registeredSet.has(realTarget)),
    });
    if (collected.length >= MAX_HOST_SCAN_DIRS) {
      hitScanLimit = true;
      break;
    }
  }

  collected.sort((a, b) => a.name.localeCompare(b.name));
  const truncated = hitScanLimit || collected.length > MAX_HOST_DIRECTORIES;
  const parent = dirname(currentPath);
  return {
    currentPath,
    parentPath: parent !== currentPath ? parent : null,
    roots,
    directories: collected.slice(0, MAX_HOST_DIRECTORIES),
    truncated,
  };
}

/** Read-only workspace inspection for the local development transport. */
export class WorkspaceBrowser {
  private readonly root: string;
  constructor(root: string) { this.root = root; }

  async list(path = ''): Promise<WorkspaceEntry[]> {
    const target = await this.resolvePath(path);
    const directory = await opendir(target);
    const entries: WorkspaceEntry[] = [];
    for await (const entry of directory) {
      if (entry.name === '.git' || (path === '.tokenfly-uploads' && entry.name.endsWith('.part'))) continue;
      if (entries.length >= 5000) throw new Error('Directory is too large to display');
      entries.push({
        name: entry.name,
        path: path ? `${path}/${entry.name}` : entry.name,
        kind: entry.isSymbolicLink() ? 'symlink' : entry.isDirectory() ? 'directory' : entry.isFile() ? 'file' : 'other',
      });
    }
    entries.sort((a, b) => (a.kind === 'directory' ? 0 : 1) - (b.kind === 'directory' ? 0 : 1) || a.name.localeCompare(b.name));
    return entries;
  }

  async withFile<T>(path: string, action: (file: FileHandle, version: string, size: number) => Promise<T>): Promise<T> {
    const target = await this.resolvePath(path);
    const expected = await lstat(target, { bigint: true });
    if (!expected.isFile()) throw new Error('Not a regular file');
    const file = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const version = async () => {
      const st = await file.stat({ bigint: true });
      if (!st.isFile() || st.ino !== expected.ino || st.dev !== expected.dev || st.size !== expected.size || st.ctimeNs !== expected.ctimeNs) throw new Error('File changed');
      return createHash('sha256').update([st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join(':')).digest('hex');
    };
    try {
      const before = await version();
      if (await this.resolvePath(path) !== target) throw new Error('File changed');
      const result = await action(file, before, Number(expected.size));
      if (await version() !== before) throw new Error('File changed');
      return result;
    } finally { await file.close(); }
  }

  async read(path: string): Promise<{ path: string; content: string; size: number }> {
    if (!path) throw new Error('File path required');
    const target = await this.resolvePath(path);
    const file = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const before = await file.stat();
      if (!before.isFile()) throw new Error('Not a regular file');
      if (before.size > MAX_FILE_BYTES) throw new Error('File is too large to preview');
      const bytes = Buffer.alloc(MAX_FILE_BYTES + 1);
      let bytesRead = 0;
      while (bytesRead < bytes.length) {
        const next = await file.read(bytes, bytesRead, bytes.length - bytesRead, bytesRead);
        if (next.bytesRead === 0) break;
        bytesRead += next.bytesRead;
      }
      const after = await file.stat();
      if (bytesRead > MAX_FILE_BYTES || bytesRead !== after.size || before.size !== after.size || before.mtimeMs !== after.mtimeMs) throw new Error('File changed while reading');
      const data = bytes.subarray(0, bytesRead);
      if (data.includes(0)) throw new Error('Binary files cannot be previewed as text');
      let content: string;
      try { content = new TextDecoder('utf-8', { fatal: true }).decode(data); } catch { throw new Error('File is not valid UTF-8 text'); }
      return { path, content, size: bytesRead };
    } finally {
      await file.close();
    }
  }

  async diff(): Promise<{ staged: string; unstaged: string }> {
    const run = async (staged: boolean): Promise<string> => {
      try {
        const args = ['-C', this.root, '--no-pager', 'diff', '--no-ext-diff', '--no-textconv', '--no-color'];
        if (staged) args.push('--cached');
        args.push('--', '.');
        const { stdout } = await exec('git', args, {
          timeout: 10_000,
          maxBuffer: 512 * 1024,
          env: currentPlatform.buildGitEnv(),
        });
        return stdout;
      } catch {
        throw new Error('Cannot read Git changes; check the repository and diff size');
      }
    };
    const [staged, unstaged] = await Promise.all([run(true), run(false)]);
    return { staged, unstaged };
  }

  private async resolvePath(path: string): Promise<string> {
    if (typeof path !== 'string' || path.length > 4096 || path.includes('\0') || path.includes('\\') || isAbsolute(path)) throw new Error('Invalid workspace path');
    const parts = path.split('/').filter(Boolean);
    if (parts.some((part) => part === '.' || part === '..' || part === '.git')) throw new Error('Path is outside the workspace');
    let current = this.root;
    for (const part of parts) {
      current = join(current, part);
      if ((await lstat(current)).isSymbolicLink()) throw new Error('Symbolic links are not available in the development browser');
    }
    const target = await realpath(resolve(this.root, ...parts));
    const rel = relative(this.root, target);
    if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error('Path is outside the workspace');
    return target;
  }
}
