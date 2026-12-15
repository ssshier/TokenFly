import { createHash, randomUUID, type Hash } from 'node:crypto';
import { closeSync, constants, fstatSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, statSync, unlinkSync, writeSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, relative, isAbsolute, sep } from 'node:path';
import { WorkspaceBrowser } from '../../workspace/src/browser.ts';

export interface MediaAttachment {
  id: string;
  name: string;
  size: number;
  mimeType: string;
  relativePath: string;
  sha256: string;
  source: 'upload' | 'agent';
}

const MiB = 1024 * 1024;
const maxChunk = 512 * 1024;
const formats: Record<string, string> = { png: 'image/png', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
const maximumFile = 100 * MiB;
const SAFE_SESSION_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

export function defaultUploadsRoot(): string {
  return join(homedir(), '.tokenfly', 'uploads');
}

export function cleanFileName(input: string): string {
  return basename(input.replaceAll('\\', '/')).replace(/[^\p{L}\p{N}._ -]/gu, '_').trim().slice(0, 64) || 'attachment.bin';
}

function uploadDirectory(uploadsRoot: string, sessionId: string) {
  if (!SAFE_SESSION_ID_RE.test(sessionId)) throw new Error('Invalid session ID');
  mkdirSync(uploadsRoot, { recursive: true, mode: 0o700 });
  const baseStat = lstatSync(uploadsRoot);
  if (!baseStat.isDirectory() || realpathSync(uploadsRoot) !== uploadsRoot) throw new Error('Invalid upload directory');
  const root = join(uploadsRoot, sessionId);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const dir = lstatSync(root);
  if (!dir.isDirectory() || realpathSync(root) !== root) throw new Error('Invalid upload directory');
  return { root, dev: dir.dev, ino: dir.ino };
}

type Stage = {
  uploadsRoot: string;
  dir: ReturnType<typeof uploadDirectory>;
  owner: string;
  resumeKey?: string;
  sessionId: string;
  id: string;
  name: string;
  mimeType: string;
  total: number;
  received: number;
  hash: Hash;
  temp: string;
  fd: number;
  timer: NodeJS.Timeout;
  result?: MediaAttachment;
  identity?: string;
  inline?: Buffer;
  last?: { offset: number; digest: string };
};

function checkStage(stage: Stage) {
  const { dir, fd, temp } = stage;
  const parent = lstatSync(dir.root);
  if (!parent.isDirectory() || parent.dev !== dir.dev || parent.ino !== dir.ino || realpathSync(dir.root) !== dir.root) throw new Error('Upload directory changed');
  const file = fstatSync(fd);
  const entry = lstatSync(temp);
  if (!entry.isFile() || entry.dev !== file.dev || entry.ino !== file.ino || file.size !== stage.received) throw new Error('Upload changed');
}

function identity(file: ReturnType<typeof statSync>) {
  if (!file?.isFile()) throw new Error('Invalid attachment');
  return [file.dev, file.ino, file.size, file.ctimeMs, file.mtimeMs].join(':');
}

export class Uploads {
  private stages = new Map<string, Stage>();

  open(uploadsRoot: string, sessionId: string, owner: string, name: string, mimeType: string, total: number, resumeKey?: unknown) {
    if (!Number.isSafeInteger(total) || total < 1 || total > (owner === 'local' ? maximumFile : 20 * MiB)
      || !name || typeof name !== 'string' || typeof mimeType !== 'string' || !/^[\w.+-]+\/[\w.+-]+$/.test(mimeType) || mimeType.length > 128) {
      throw new Error('Invalid file type or size');
    }
    const chunkBytes = owner === 'local' ? maxChunk : 64 * 1024;
    if (resumeKey !== undefined) {
      if (typeof resumeKey !== 'string' || !/^[a-zA-Z0-9_-]{8,200}$/.test(resumeKey)) throw new Error('Invalid resume key');
      const existing = [...this.stages.values()].find(s => s.resumeKey === resumeKey && s.owner === owner && s.sessionId === sessionId);
      if (existing) {
        if (existing.total !== total || existing.name !== cleanFileName(name) || existing.mimeType !== mimeType) throw new Error('File changed');
        if (!existing.result) checkStage(existing);
        existing.timer.refresh();
        return { uploadId: existing.id, chunkBytes, received: existing.received };
      }
    }
    if (this.stages.size >= 64) {
      const completed = [...this.stages.values()].find(item => item.result);
      if (completed) this.remove(completed.id);
      else throw new Error('Too many staged uploads');
    }
    const dir = uploadDirectory(uploadsRoot, sessionId);
    const id = randomUUID();
    const temp = join(dir.root, '.' + id + '.part');
    const fd = openSync(temp, 'wx', 0o600);
    const timer = setTimeout(() => this.remove(id), 10 * 60_000).unref();
    this.stages.set(id, { uploadsRoot, dir, id, temp, fd, timer, sessionId, owner, resumeKey, total, name: cleanFileName(name), mimeType,
      hash: createHash('sha256'), received: 0 });
    return { uploadId: id, chunkBytes, received: 0 };
  }

  private get(id: string, sessionId: string, owner: string) {
    const stage = this.stages.get(id);
    if (!stage || stage.sessionId !== sessionId || stage.owner !== owner) throw new Error('Upload unavailable');
    stage.timer.refresh();
    return stage;
  }

  chunk(id: string, sessionId: string, owner: string, offset: number, bytes: Buffer) {
    const stage = this.get(id, sessionId, owner);
    // An acknowledgement can be lost during a direct-to-relay handover.
    if (!stage.result && stage.last?.offset === offset && stage.last.digest === createHash('sha256').update(bytes).digest('hex')) {
      return { received: stage.received };
    }
    if (stage.result || offset !== stage.received || !bytes.length || bytes.length > maxChunk || offset + bytes.length > stage.total) {
      throw new Error('Invalid upload range');
    }
    checkStage(stage);
    if (writeSync(stage.fd, bytes) !== bytes.length) throw new Error('Incomplete write');
    stage.last = { offset, digest: createHash('sha256').update(bytes).digest('hex') };
    stage.hash.update(bytes);
    stage.received += bytes.length;
    return { received: stage.received };
  }

  commit(id: string, sessionId: string, owner: string, source: MediaAttachment['source'] = 'upload', expected?: unknown) {
    const stage = this.get(id, sessionId, owner);
    if (expected !== undefined && expected !== (stage.result?.sha256 ?? stage.hash.copy().digest('hex'))) throw new Error('Upload checksum mismatch');
    if (stage.result) return stage.result;
    if (stage.received !== stage.total) throw new Error('Incomplete upload');
    checkStage(stage);
    const file = id + '-' + stage.name;
    linkSync(stage.temp, join(stage.dir.root, file));
    stage.result = { id, source, name: stage.name, size: stage.total, mimeType: stage.mimeType,
      relativePath: `${stage.sessionId}/${file}`, sha256: stage.hash.digest('hex') };
    closeSync(stage.fd);
    unlinkSync(stage.temp);
    stage.identity = identity(lstatSync(join(stage.dir.root, file)));
    return stage.result;
  }

  async finish(id: string, sessionId: string, owner: string, checksum: unknown) {
    const file = this.commit(id, sessionId, owner, 'upload', checksum);
    const stage = this.get(id, sessionId, owner);
    // Keep originals intact. Large images get a bounded model input independent of the download.
    if (file.mimeType.startsWith('image/') && file.size > 2 * MiB && file.size <= 24 * MiB && !stage.inline) {
      try {
        const scaled = await readMedia(stage.uploadsRoot, 'workspace.thumbnail', { edge: 1600 }, file);
        if ('dataBase64' in scaled) stage.inline = Buffer.from(scaled.dataBase64, 'base64');
      } catch { /* Non-raster formats remain accessible to the agent by path. */ }
    }
    return file;
  }

  staged(id: string, sessionId: string, owner: string, uploadsRoot: string) {
    const stage = this.get(id, sessionId, owner);
    const attachment = stage.result;
    if (!attachment || uploadDirectory(uploadsRoot, sessionId).root !== stage.dir.root) throw new Error('Upload not committed');
    const fd = openSync(join(uploadsRoot, attachment.relativePath), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const file = fstatSync(fd);
      if (stage.identity !== identity(file)) throw new Error('Attachment changed');
      if (attachment.size > 2 * MiB) return { ...attachment, bytes: stage.inline ?? Buffer.alloc(0) };
      const bytes = readFileSync(fd);
      if (createHash('sha256').update(bytes).digest('hex') !== attachment.sha256) throw new Error('Attachment changed');
      return { ...attachment, bytes };
    } finally { closeSync(fd); }
  }

  save(uploadsRoot: string, sessionId: string, name: string, mimeType: string, bytes: Buffer, source: MediaAttachment['source']) {
    const { uploadId } = this.open(uploadsRoot, sessionId, 'local', name, mimeType, bytes.length);
    try {
      for (let i = 0; i < bytes.length; i += maxChunk) this.chunk(uploadId, sessionId, 'local', i, bytes.subarray(i, i + maxChunk));
      return this.commit(uploadId, sessionId, 'local', source);
    } finally { this.remove(uploadId); }
  }

  abort(id: string, sessionId: string, owner: string) {
    this.get(id, sessionId, owner);
    this.remove(id);
    return { aborted: true };
  }

  private remove(id: string) {
    const stage = this.stages.get(id);
    if (!stage) return;
    this.stages.delete(id);
    clearTimeout(stage.timer);
    if (stage.result) return;
    try { checkStage(stage); unlinkSync(stage.temp); } catch { /* Never unlink a substituted path. */ }
    finally { closeSync(stage.fd); }
  }

  close() { for (const id of this.stages.keys()) this.remove(id); }
}

const previews = new Map<string, Buffer>();
let cacheBytes = 0;
const pending = new Map<string, Promise<Buffer>>();

async function preview(key: string, edge: number, load: () => Promise<Buffer>): Promise<Buffer> {
  const cached = previews.get(key);
  if (cached) {
    previews.delete(key);
    previews.set(key, cached);
    return cached;
  }
  const running = pending.get(key);
  if (running) return running;
  if (pending.size >= 4) {
    await Promise.race(pending.values()).catch(() => {});
    return preview(key, edge, load);
  }
  const job = (async () => {
    const data = await load();
    // Limit decoders to raster formats before passing bytes to libvips.
    if (!rasterMime(data)) throw new Error('Unsupported image');
    const { default: sharp } = await import('sharp');
    const image = sharp(data, { limitInputPixels: 40_000_000, pages: 1 });
    const meta = await image.metadata();
    if (!formats[meta.format] || meta.width > 16384 || meta.height > 16384) throw new Error('Unsupported dimensions');
    const result = await image.rotate().resize(edge, edge, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: edge === 480 ? 80 : 90 }).toBuffer();
    if (result.length > 2 * MiB) throw new Error('Preview too large');
    previews.set(key, result);
    cacheBytes += result.length;
    while (cacheBytes > 24 * MiB || previews.size > 256) {
      const first = previews.keys().next().value!;
      cacheBytes -= previews.get(first)!.length;
      previews.delete(first);
    }
    return result;
  })();
  pending.set(key, job);
  try { return await job; } finally { pending.delete(key); }
}

export function rasterMime(data: Buffer) {
  if (data.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return formats.png;
  if (data.subarray(0, 3).toString('hex') === 'ffd8ff') return formats.jpeg;
  if (/^GIF8[79]a/.test(data.toString('latin1', 0, 6))) return formats.gif;
  if (data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP') return formats.webp;
  return undefined;
}

export async function readMedia(root: string, method: string, params: Record<string, unknown>, attachment?: MediaAttachment) {
  const requested = attachment?.relativePath ?? params.path;
  if (typeof requested !== 'string' || !requested || requested.endsWith('.part')) throw new Error('Invalid media path');
  let path = isAbsolute(requested) ? relative(root, requested).split(sep).join('/') : requested;
  path = path.replace(/^\.\//, '');
  const browser = new WorkspaceBrowser(root);
  return browser.withFile(path, async (handle, version, size) => {
    if (size > maximumFile) throw new Error('File exceeds 100 MiB');
    const info = { version, size };
    if (method === 'workspace.fileStat' || method === 'session.attachment') return { ...info, attachment };
    if (params.version !== undefined && params.version !== version) throw new Error('File changed');
    const read = async (offset: number, length: number) => {
      const data = Buffer.alloc(length);
      for (let pos = 0; pos < length;) {
        const { bytesRead } = await handle.read(data, pos, length - pos, offset + pos);
        if (!bytesRead) throw new Error('File changed');
        pos += bytesRead;
      }
      return data;
    };
    if (method === 'workspace.thumbnail') {
      const edge = params.edge === 1600 ? 1600 : 480;
      if (size > 24 * MiB) throw new Error('Image exceeds preview budget');
      const data = await preview(JSON.stringify([root, path, version, edge, attachment?.sha256]), edge, async () => {
        const original = await read(0, size);
        if (attachment && createHash('sha256').update(original).digest('hex') !== attachment.sha256) throw new Error('Attachment changed');
        return original;
      });
      return { ...info, mimeType: 'image/webp', dataBase64: data.toString('base64') };
    }
    const { offset, length } = params;
    if (method !== 'workspace.readBytes' || typeof offset !== 'number' || typeof length !== 'number'
      || !Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || offset > size
      || length < 1 || length > maxChunk || params.version !== version) throw new Error('Invalid file range');
    const data = await read(offset, Math.min(length, size - offset));
    return { ...info, offset, eof: offset + data.length === size, dataBase64: data.toString('base64') };
  });
}
