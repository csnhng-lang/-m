/**
 * Test kho nhạc đã lưu: thêm/xoá/tìm, giới hạn số bài, file không bị xoá khi phát lại.
 */

import assert from 'node:assert/strict';
import { promises as fsp } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

import { MusicLibrary, formatBytes, slugify } from '../src/musicLibrary.js';

const tmpRoot = path.join(os.tmpdir(), `lib-test-${process.pid}`);

after(async () => {
  await fsp.rm(tmpRoot, { recursive: true, force: true });
});

async function makeSource(name = 'src.ogg', content = 'audio-gia') {
  await fsp.mkdir(tmpRoot, { recursive: true });
  const file = path.join(tmpRoot, name);
  await fsp.writeFile(file, content);
  return file;
}

function makeLibrary(overrides = {}) {
  return new MusicLibrary({
    dir: path.join(tmpRoot, `lib-${Math.random().toString(36).slice(2, 8)}`),
    now: () => new Date('2026-12-24T08:00:00Z'),
    ...overrides,
  });
}

describe('slugify / formatBytes', () => {
  it('bỏ dấu tiếng Việt và ký tự lạ', () => {
    assert.equal(slugify('Anh chưa biết cách giữ em'), 'anh-chua-biet-cach-giu-em');
    assert.equal(slugify('Đường về nhà 🏠'), 'duong-ve-nha');
    assert.equal(slugify(''), 'bai-hat');
  });

  it('đổi byte sang chuỗi dễ đọc', () => {
    assert.equal(formatBytes(500), '500 B');
    assert.equal(formatBytes(2048), '2 KB');
    assert.equal(formatBytes(3 * 1024 * 1024), '3.0 MB');
  });
});

describe('MusicLibrary', () => {
  it('lưu bài rồi đọc lại được', async () => {
    const library = makeLibrary();
    const source = await makeSource();

    const item = await library.save({
      oggPath: source,
      title: 'Bài test',
      uploader: 'ai đó',
      duration: 180,
      sourceUrl: 'https://tiktok.com/@a/video/1',
      savedBy: 'u1',
    });

    assert.ok(item.id);
    assert.equal(item.title, 'Bài test');
    assert.match(item.fileName, /^bai-test-/);
    assert.equal(library.size, 1);

    const reloaded = makeLibrary({ dir: library.dir });
    await reloaded.load({ createIfMissing: false });
    assert.equal(reloaded.size, 1);
    const found = reloaded.get(item.id);
    assert.equal(found.title, 'Bài test');
    assert.ok(await fsp.stat(reloaded.filePath(found)));
  });

  it('tìm theo mã rút gọn / slug', async () => {
    const library = makeLibrary();
    const source = await makeSource();
    const item = await library.save({ oggPath: source, title: 'Chuyện của mùa đông' });

    assert.equal(library.get(item.id).id, item.id);
    assert.equal(library.get(item.id.slice(0, 3)).id, item.id);
    assert.equal(library.get('khong-co-bai-nay'), null);
  });

  it('xoá bài thì xoá cả file', async () => {
    const library = makeLibrary();
    const source = await makeSource();
    const item = await library.save({ oggPath: source, title: 'Tạm' });
    const file = library.filePath(item);

    const removed = await library.remove(item.id);
    assert.equal(removed.title, 'Tạm');
    assert.equal(library.size, 0);
    await assert.rejects(fsp.stat(file));
    assert.equal(await library.remove('không-có'), null);
  });

  it('vượt giới hạn thì tự xoá bài cũ nhất', async () => {
    const library = makeLibrary({ maxItems: 2 });
    const source = await makeSource();
    const first = await library.save({ oggPath: source, title: 'Một' });
    await new Promise((resolve) => setTimeout(resolve, 5));
    await library.save({ oggPath: source, title: 'Hai' });
    await library.save({ oggPath: source, title: 'Ba' });

    assert.equal(library.size, 2);
    assert.equal(library.get(first.id), null, 'bài cũ nhất phải bị đẩy ra');
    assert.deepEqual(
      library.list().map((item) => item.title),
      ['Ba', 'Hai'],
    );
  });

  it('file JSON hỏng thì báo lỗi, không ghi đè', async () => {
    const dir = path.join(tmpRoot, 'lib-broken');
    await fsp.mkdir(dir, { recursive: true });
    await fsp.writeFile(path.join(dir, 'library.json'), '{hỏng');
    const library = new MusicLibrary({ dir });
    await assert.rejects(library.load({ createIfMissing: false }), /JSON/);
  });
});
