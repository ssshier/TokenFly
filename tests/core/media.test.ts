import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import test, { type TestContext } from 'node:test';
import sharp from 'sharp';
import { readMedia, Uploads } from '../../packages/core/src/media.ts';
import { SessionManager } from '../../packages/core/src/sessions.ts';
import { EncryptedStore } from '../../packages/storage/src/encrypted-store.ts';
import { closeAndRemove } from '../fixtures/close-session.ts';

function scratch(t: TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'tf-media-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('media reads reject traversal, symlinks, spoofed types and stale versions', async t => {
  const root = scratch(t);
  const path = '中文.png';
  const image = await sharp({ create: { width: 720, height: 1400, channels: 3, background: 'blue' } }).png().toBuffer();
  writeFileSync(join(root, path), image);
  // Windows directory junctions exercise link traversal without symlink privileges.
  const windows = process.platform === 'win32';
  if (windows) {
    const outside = scratch(t);
    writeFileSync(join(outside, path), image);
    symlinkSync(outside, join(root, 'linked'), 'junction');
  } else {
    symlinkSync(join(root, path), join(root, 'linked.png'));
  }
  const read = (p: string) => readMedia(root, 'workspace.thumbnail', { path: p });
  await assert.rejects(read('../outside.png'));
  await assert.rejects(read(windows ? 'linked/' + path : 'linked.png'));
  const thumb = await read(join(root, path));
  assert.ok('dataBase64' in thumb);
  const metadata = await sharp(Buffer.from(thumb.dataBase64, 'base64')).metadata();
  assert.equal(metadata.height, 480);
  assert.equal(metadata.format, 'webp');
  const params = { path, version: thumb.version, offset: 1, length: 32 };
  const bytes = await readMedia(root, 'workspace.readBytes', params);
  assert.ok('dataBase64' in bytes);
  assert.deepEqual(Buffer.from(bytes.dataBase64, 'base64'), image.subarray(1, 33));
  await assert.rejects(readMedia(root, 'workspace.readBytes', { ...params, length: 524289 }));
  writeFileSync(join(root, path), '<svg></svg>');
  await assert.rejects(readMedia(root, 'workspace.readBytes', params), /changed/);
  await assert.rejects(read(path), /Unsupported image/);
});

test('uploads bind device and session, validate offset, digest and cleanup', t => {
  const uploads = new Uploads();
  const root = scratch(t);
  const dir = join(root, '.tokenfly-uploads');
  const resume = () => uploads.open(root, 's', 'remote', '文件.txt', 'text/plain', 4, 'op_file_01');
  const { uploadId: id } = resume();
  const part = Buffer.from('test');
  assert.throws(() => uploads.commit(id, 's', 'remote'), /Incomplete/);
  assert.throws(() => uploads.chunk(id, 's', 'other', 0, part));
  assert.throws(() => uploads.chunk(id, 'other', 'remote', 0, part));
  assert.throws(() => uploads.chunk(id, 's', 'remote', 2, part));
  uploads.chunk(id, 's', 'remote', 0, part.subarray(0, 2));
  assert.equal(resume().received, 2);
  uploads.chunk(id, 's', 'remote', resume().received, part.subarray(2));
  assert.equal(resume().received, 4);
  assert.equal(resume().uploadId, id);
  assert.equal(uploads.chunk(id, 's', 'remote', 2, part.subarray(2)).received, 4);
  assert.throws(() => uploads.chunk(id, 's', 'remote', 0, Buffer.from('oops')));
  assert.throws(() => uploads.commit(id, 's', 'remote', 'upload', 'bad'), /checksum/);
  uploads.abort(id, 's', 'remote');
  assert.deepEqual(readdirSync(dir), []);
  const a = uploads.save(root, '文件.txt', 'text/plain', part, 'upload');
  const b = uploads.save(root, '文件.txt', 'text/plain', part, 'upload');
  assert.notEqual(a.relativePath, b.relativePath);
  assert.equal(a.sha256, b.sha256);
  const outside = scratch(t);
  const linked = scratch(t);
  symlinkSync(outside, join(linked, '.tokenfly-uploads'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => uploads.save(linked, 'bad.txt', 'text/plain', part, 'upload'));
  assert.deepEqual(readdirSync(outside), []);
  uploads.close();
});

test('large images retain original bytes, echo a bounded ACP image and survive encrypted storage reload', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'tf-media-')));
  const data = realpathSync(mkdtempSync(join(tmpdir(), 'tf-data-')));
  const key = randomBytes(32);
  const fixture = fileURLToPath(new URL('../fixtures/fake-agent.mjs', import.meta.url));
  const create = () => new SessionManager({ workspace: root, store: new EncryptedStore(data, key),
    commands: { codex: { command: process.execPath, args: [fixture] } } });
  let manager = create();
  t.after(() => closeAndRemove(manager, data, root));
  const { id } = await manager.create('codex');
  const image = await sharp(randomBytes(1200 * 1200 * 3), { raw: { width: 1200, height: 1200, channels: 3 } }).png().toBuffer();
  assert.ok(image.length > 4 * 1024 * 1024);
  const scope = { sessionId: id };
  const plan = await manager.media('workspace.upload.open', { ...scope, name: 'large.png', size: image.length, mimeType: 'image/png' });
  assert.ok('uploadId' in plan && typeof plan.uploadId === 'string' &&
    'chunkBytes' in plan && typeof plan.chunkBytes === 'number' && plan.chunkBytes > 0);
  const params = { ...scope, uploadId: plan.uploadId };
  for (let offset = 0; offset < image.length; offset += plan.chunkBytes) {
    const dataBase64 = image.subarray(offset, offset + plan.chunkBytes).toString('base64');
    await manager.media('workspace.upload.chunk', { ...params, offset, dataBase64 });
  }
  const sha256 = createHash('sha256').update(image).digest('hex');
  await manager.media('workspace.upload.commit', { ...params, sha256 });
  manager.prompt(id, 'media_echo_test', 'media-echo', [{ uploadId: plan.uploadId }]);
  for (let n = 0; n < 100 && manager.get(id).status !== 'idle'; n++) await delay(30);
  const timeline = manager.get(id).timeline;
  assert.equal(timeline[0].attachments?.[0].sha256, sha256);
  const reply = timeline.find(i => i.kind === 'assistant')?.attachments?.[0];
  assert.equal(timeline.at(-1)?.params?.answerSequence, String(timeline.find(i => i.kind === 'assistant')?.sequence));
  assert.ok(reply && reply.size <= 2 * 1024 * 1024);
  assert.ok(JSON.stringify(timeline).length < 4096);
  manager.close();
  manager = create();
  assert.equal(manager.get(id).timeline[0].attachments?.[0].sha256, sha256);
  await assert.rejects(manager.media('session.attachment', { ...scope, attachmentId: 'unknown' }));
  const preview = await manager.media('workspace.thumbnail', { ...scope, attachmentId: reply.id });
  assert.ok('dataBase64' in preview);
});
