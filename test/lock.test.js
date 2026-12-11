/**
 * Test khoá một tiến trình — chặn chạy 2 bot cùng token (gây thông báo trùng).
 */

import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { acquireLock } from '../src/lock.js';

function lockPath() {
  return join(mkdtempSync(join(tmpdir(), 'lock-')), 'bot.lock');
}

describe('acquireLock', () => {
  it('lấy khoá lần đầu thành công và ghi file', () => {
    const path = lockPath();
    const lock = acquireLock(path, { pid: 4242 });
    assert.equal(lock.ok, true);
    const raw = JSON.parse(readFileSync(path, 'utf8'));
    assert.equal(raw.pid, 4242);
    assert.ok(raw.startedAt);
    lock.release();
    assert.equal(existsSync(path), false);
  });

  it('tiến trình thứ hai bị chặn khi tiến trình đầu còn sống', () => {
    const path = lockPath();
    const first = acquireLock(path, { pid: process.pid });
    assert.equal(first.ok, true);

    const second = acquireLock(path, { pid: 999999, hostname: JSON.parse(readFileSync(path, 'utf8')).hostname });
    assert.equal(second.ok, false);
    assert.equal(second.owner.pid, process.pid);

    first.release();
  });

  it('khoá cũ của tiến trình đã chết được lấy lại', () => {
    const path = lockPath();
    writeFileSync(
      path,
      JSON.stringify({ pid: 999999, hostname: 'same-host', startedAt: '2026-01-01T00:00:00Z' }),
      'utf8',
    );
    const lock = acquireLock(path, { pid: process.pid, hostname: 'same-host' });
    assert.equal(lock.ok, true);
    assert.equal(JSON.parse(readFileSync(path, 'utf8')).pid, process.pid);
    lock.release();
  });

  it('khoá của máy khác không chặn (đề phòng container đổi hostname)', () => {
    const path = lockPath();
    writeFileSync(
      path,
      JSON.stringify({ pid: process.pid, hostname: 'may-khac', startedAt: '2026-01-01T00:00:00Z' }),
      'utf8',
    );
    const lock = acquireLock(path, { pid: 12345, hostname: 'may-nay' });
    assert.equal(lock.ok, true);
    lock.release();
  });

  it('release không xoá khoá của tiến trình khác', () => {
    const path = lockPath();
    const mine = acquireLock(path, { pid: 111 });
    assert.equal(mine.ok, true);
    // Một tiến trình khác chiếm khoá (mô phỏng bằng cách ghi đè file).
    writeFileSync(path, JSON.stringify({ pid: 222, hostname: 'x', startedAt: 'x' }), 'utf8');
    mine.release();
    assert.equal(existsSync(path), true, 'không được xoá khoá của người khác');
    assert.equal(JSON.parse(readFileSync(path, 'utf8')).pid, 222);
  });
});
