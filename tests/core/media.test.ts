import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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
  const dir = join(root, 's');
  assert.throws(() => uploads.open(root, '../escape', 'remote', 'a.txt', 'text/plain', 4), /Invalid session ID/);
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
  const a = uploads.save(root, 's', '文件.txt', 'text/plain', part, 'upload');
  const b = uploads.save(root, 's', '文件.txt', 'text/plain', part, 'upload');
  assert.ok(a.relativePath.startsWith('s/'));
  assert.notEqual(a.relativePath, b.relativePath);
  assert.equal(a.sha256, b.sha256);
  const outside = scratch(t);
  const linked = scratch(t);
  symlinkSync(outside, join(linked, 's'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => uploads.save(linked, 's', 'bad.txt', 'text/plain', part, 'upload'));
  assert.deepEqual(readdirSync(outside), []);
  uploads.close();
});

test('large images retain original bytes, echo a bounded ACP image and survive encrypted storage reload', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'tf-media-')));
  const data = realpathSync(mkdtempSync(join(tmpdir(), 'tf-data-')));
  const key = randomBytes(32);
  const fixture = fileURLToPath(new URL('../fixtures/fake-agent.mjs', import.meta.url));
  const uploadsDir = join(data, 'uploads');
  const create = () => new SessionManager({ workspace: root, uploadsDir, store: new EncryptedStore(data, key),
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
  assert.equal(existsSync(join(root, '.tokenfly-uploads')), false);
  assert.ok(readdirSync(join(uploadsDir, id)).length >= 2);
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

test('resume parses large inline base64 data-URI images before 64KB chunking and reuses existing attachments', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'tf-media-')));
  const data = realpathSync(mkdtempSync(join(tmpdir(), 'tf-data-')));
  const key = randomBytes(32);
  const fixture = fileURLToPath(new URL('../fixtures/fake-agent.mjs', import.meta.url));
  const uploadsDir = join(data, 'uploads');
  const replayFile = join(data, 'replay.json');
  const create = () => new SessionManager({
    workspace: root,
    uploadsDir,
    store: new EncryptedStore(data, key),
    commands: { codex: { command: process.execPath, args: [fixture, 'replay-file', replayFile] } },
  });

  let manager = create();
  t.after(() => closeAndRemove(manager, data, root));
  const { id } = await manager.create('codex');

  // Generate a noisy JPEG whose base64 encoding exceeds 200 KB (> 3 x 64 KB chunks).
  const jpeg = await sharp(randomBytes(420 * 420 * 3), { raw: { width: 420, height: 420, channels: 3 } })
    .jpeg({ quality: 95 })
    .toBuffer();
  const base64 = jpeg.toString('base64');
  assert.ok(base64.length > 200 * 1024);

  manager.prompt(id, 'inline_large_img', '请看这张截图', [{
    name: '1000005498.jpg',
    mimeType: 'image/jpeg',
    dataBase64: base64,
  }]);
  for (let n = 0; n < 100 && manager.get(id).status !== 'idle'; n++) await delay(30);

  const before = manager.get(id);
  const originalAttachment = before.timeline[0]?.attachments?.[0];
  assert.ok(originalAttachment);
  assert.equal(existsSync(join(root, '.tokenfly-uploads')), false);
  const uploadsBefore = readdirSync(join(uploadsDir, id));

  // Simulate Codex ACP session/load replaying the image as inline markdown data-URI text + upload summary.
  writeFileSync(replayFile, JSON.stringify([
    {
      sessionUpdate: 'user_message_chunk',
      content: {
        type: 'text',
        text: `请看这张截图\n[@image](data:image/jpeg;base64,${base64})\n已附带上传文件：\n- 1000005498.jpg -> ${join(uploadsDir, originalAttachment.relativePath)} (image/jpeg, ${originalAttachment.size} bytes)`,
      },
    },
    {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: '你好，完成。' },
    },
  ]));

  manager.close();
  manager = create();
  const resumed = await manager.resume(id);

  assert.equal(resumed.historyTruncated, false);
  const userItems = resumed.timeline.filter(item => item.kind === 'user');
  assert.equal(userItems.length, 1);
  assert.equal(userItems[0].text, '请看这张截图\n\n[附件: 1000005498.jpg]');
  assert.equal(userItems[0].attachments?.length, 1);
  assert.equal(userItems[0].attachments?.[0].sha256, originalAttachment.sha256);
  assert.equal(userItems[0].attachments?.[0].relativePath, originalAttachment.relativePath);
  assert.ok(resumed.timeline.every(item => !item.text.includes('data:image/') && item.text.length < 1024));
  // Existing attachment must be reused without writing duplicate files to disk.
  assert.deepEqual(readdirSync(join(uploadsDir, id)), uploadsBefore);
  // Timed turn notice is preserved because replay matches local timeline.
  assert.ok(resumed.timeline.some(item => item.code === 'turn.end' && item.params?.durationMs));
});

test('resume and importNativeSession deduplicate multiple inline images by sha256', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'tf-media-')));
  const data = realpathSync(mkdtempSync(join(tmpdir(), 'tf-data-')));
  const key = randomBytes(32);
  const fixture = fileURLToPath(new URL('../fixtures/fake-agent.mjs', import.meta.url));
  const uploadsDir = join(data, 'uploads');
  const replayFile = join(data, 'replay-multi.json');
  const create = () => new SessionManager({
    workspace: root,
    uploadsDir,
    store: new EncryptedStore(data, key),
    commands: { codex: { command: process.execPath, args: [fixture, 'replay-file', replayFile] } },
  });

  const img1 = await sharp(randomBytes(260 * 260 * 3), { raw: { width: 260, height: 260, channels: 3 } }).jpeg({ quality: 92 }).toBuffer();
  const img2 = await sharp(randomBytes(220 * 220 * 3), { raw: { width: 220, height: 220, channels: 3 } }).png().toBuffer();
  const sha1 = createHash('sha256').update(img1).digest('hex');
  const sha2 = createHash('sha256').update(img2).digest('hex');

  let manager = create();
  t.after(() => closeAndRemove(manager, data, root));
  const { id } = await manager.create('codex');
  manager.prompt(id, 'multi_img_turn', '对比这两张图', [
    { name: 'first.jpg', mimeType: 'image/jpeg', dataBase64: img1.toString('base64') },
    { name: 'second.png', mimeType: 'image/png', dataBase64: img2.toString('base64') },
  ]);
  for (let n = 0; n < 100 && manager.get(id).status !== 'idle'; n++) await delay(30);
  assert.equal(existsSync(join(root, '.tokenfly-uploads')), false);
  const uploadsBefore = readdirSync(join(uploadsDir, id));

  // Replay without upload paths AND with a duplicate of img1 to verify sha256 matching & deduplication.
  writeFileSync(replayFile, JSON.stringify([
    {
      sessionUpdate: 'user_message_chunk',
      content: {
        type: 'text',
        text: `对比这两张图\n[@image](data:image/jpeg;base64,${img1.toString('base64')})\n![second](data:image/png;base64,${img2.toString('base64')})\n[@image](data:image/jpeg;base64,${img1.toString('base64')})`,
      },
    },
    {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: '已对比完成。' },
    },
  ]));

  manager.close();
  manager = create();
  const resumed = await manager.resume(id);
  const userItems = resumed.timeline.filter(item => item.kind === 'user');
  assert.equal(userItems.length, 1);
  assert.deepEqual(userItems[0].attachments?.map(a => a.sha256), [sha1, sha2]);
  assert.deepEqual(userItems[0].attachments?.map(a => a.name), ['first.jpg', 'second.png']);
  assert.ok(!userItems[0].text.includes('data:image/'));
  assert.deepEqual(readdirSync(join(uploadsDir, id)), uploadsBefore);

  // Also verify importNativeSession parses inline images cleanly without base64 leakage.
  const imported = await manager.importNativeSession({
    agent: 'codex',
    agentSessionId: 'native-inline-import',
    workspace: root,
    title: '外部导入带图会话',
    keepAlive: false,
  });
  const importedUser = imported.timeline.filter(item => item.kind === 'user');
  assert.equal(importedUser.length, 1);
  assert.deepEqual(importedUser[0].attachments?.map(a => a.sha256), [sha1, sha2]);
  assert.ok(!importedUser[0].text.includes('data:image/'));
});
