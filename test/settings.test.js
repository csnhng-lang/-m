/**
 * Test cấu hình runtime (data/settings.json) — dùng cho lệnh /kenhlog.
 */

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { SettingsError, SettingsStore } from '../src/settings.js';

function tempPath() {
  return join(mkdtempSync(join(tmpdir(), 'settings-')), 'settings.json');
}

describe('SettingsStore', () => {
  it('tạo file khi chưa có và đọc giá trị mặc định', async () => {
    const path = tempPath();
    const store = new SettingsStore({ path });
    await store.load();
    assert.equal(store.get('voiceLogChannelId'), null);
    assert.equal(store.get('khong_co', 'mac-dinh'), 'mac-dinh');
    const raw = JSON.parse(readFileSync(path, 'utf8'));
    assert.equal(raw.version, 1);
    assert.deepEqual(raw.data, {});
  });

  it('đặt rồi đọc lại được, giữ ID dạng chuỗi', async () => {
    const path = tempPath();
    const store = new SettingsStore({ path });
    await store.load();
    await store.set('voiceLogChannelId', '1406151499066900652');

    const again = new SettingsStore({ path });
    await again.load();
    assert.equal(again.get('voiceLogChannelId'), '1406151499066900652');
    assert.ok(!String(again.get('voiceLogChannelId')).endsWith('700'));
  });

  it('set null là xoá khoá', async () => {
    const path = tempPath();
    const store = new SettingsStore({ path });
    await store.load();
    await store.set('voiceLogChannelId', '123456789012345678');
    await store.set('voiceLogChannelId', null);
    assert.equal(store.get('voiceLogChannelId'), null);
    const raw = JSON.parse(readFileSync(path, 'utf8'));
    assert.deepEqual(raw.data, {});
  });

  it('file hỏng: báo lỗi rõ, không ghi đè', async () => {
    const path = tempPath();
    writeFileSync(path, 'hong', 'utf8');
    const store = new SettingsStore({ path });
    await assert.rejects(
      () => store.load(),
      (error) => {
        assert.ok(error instanceof SettingsError);
        assert.match(error.message, /không phải JSON hợp lệ/);
        return true;
      },
    );
    assert.equal(readFileSync(path, 'utf8'), 'hong');
  });

  it('ghi atomic: không để lại file tạm', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'settings-'));
    const path = join(dir, 'settings.json');
    const store = new SettingsStore({ path });
    await store.load();
    await Promise.all([store.set('a', '1'), store.set('b', '2'), store.set('c', '3')]);
    const { readdirSync } = await import('node:fs');
    const files = readdirSync(dir);
    assert.deepEqual(files, ['settings.json']);
    const raw = JSON.parse(readFileSync(path, 'utf8'));
    assert.deepEqual(raw.data, { a: '1', b: '2', c: '3' });
  });
});
