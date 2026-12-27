/**
 * Test khoá một tiến trình — chặn chạy 2 bot cùng token (gây thông báo trùng).
 */

import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { acquireLock, looksLikeNodeBot } from '../src/lock.js';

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

describe('acquireLock — dọn khoá treo (bot cũ còn sống nhưng đã đứng hình)', () => {
  const OLD = new Date(Date.now() - 60 * 60 * 1000).toISOString(); // 1 giờ trước

  it('cùng máy, còn sống nhưng nhịp tim cũ => dọn khoá và tắt tiến trình cũ', () => {
    const path = lockPath();
    writeFileSync(
      path,
      JSON.stringify({ pid: process.pid, hostname: 'may-nay', startedAt: OLD, heartbeatAt: OLD }),
      'utf8',
    );
    const killed = [];
    const lock = acquireLock(path, {
      pid: 5555,
      hostname: 'may-nay',
      isBot: () => true,
      kill: (target, signal) => killed.push(`${target}:${signal}`),
    });

    assert.equal(lock.ok, true, 'phải dọn được khoá treo để bot mới chạy');
    assert.equal(lock.tookOver.pid, process.pid);
    assert.deepEqual(killed, [`${process.pid}:SIGTERM`], 'phải tắt bot cũ để không chạy 2 tiến trình');
    assert.equal(lock.killedStale, true, 'báo cho log biết đã tắt được bot cũ');
    lock.release();
  });

  it('nhịp tim còn mới => vẫn chặn (bot thật đang chạy)', () => {
    const path = lockPath();
    writeFileSync(
      path,
      JSON.stringify({
        pid: process.pid,
        hostname: 'may-nay',
        startedAt: OLD,
        heartbeatAt: new Date().toISOString(),
      }),
      'utf8',
    );
    const lock = acquireLock(path, { pid: 7777, hostname: 'may-nay', isBot: () => true });
    assert.equal(lock.ok, false);
    assert.equal(lock.owner.pid, process.pid);
  });

  it('không tắt tiến trình lạ (không phải bot) dù khoá treo', () => {
    const path = lockPath();
    writeFileSync(
      path,
      JSON.stringify({ pid: process.pid, hostname: 'may-nay', startedAt: OLD, heartbeatAt: OLD }),
      'utf8',
    );
    const killed = [];
    const lock = acquireLock(path, {
      pid: 8888,
      hostname: 'may-nay',
      isBot: () => false,
      kill: (target) => killed.push(target),
    });
    assert.equal(lock.ok, true);
    assert.deepEqual(killed, [], 'không được kill tiến trình không rõ nguồn');
    lock.release();
  });

  it('BOT_FORCE_START (force) bỏ qua khoá đang sống', () => {
    const path = lockPath();
    acquireLock(path, { pid: process.pid, hostname: 'may-nay' });
    const forced = acquireLock(path, { pid: 9999, hostname: 'may-nay', force: true });
    assert.equal(forced.ok, true);
    assert.ok(forced.tookOver);
    forced.release();
  });

  it('touch cập nhật nhịp tim để tiến trình khác thấy bot còn sống', () => {
    const path = lockPath();
    const lock = acquireLock(path, { pid: process.pid, hostname: 'may-nay' });
    const before = JSON.parse(readFileSync(path, 'utf8')).heartbeatAt;
    lock.touch();
    const after = JSON.parse(readFileSync(path, 'utf8')).heartbeatAt;
    assert.ok(after >= before);
    // sau khi touch, tiến trình khác vẫn bị chặn (không coi là treo)
    const other = acquireLock(path, {
      pid: 4322,
      hostname: 'may-nay',
      isBot: () => true,
      kill: () => {},
    });
    assert.equal(other.ok, false);
    lock.release();
  });
});

describe('looksLikeNodeBot', () => {
  it('nhận ra tiến trình node', () => {
    assert.equal(looksLikeNodeBot(123, { readProc: () => 'node\0src/index.js\0' }), true);
  });

  it('không nhận tiến trình khác', () => {
    assert.equal(looksLikeNodeBot(123, { readProc: () => 'nginx\0-g\0daemon off;\0' }), false);
  });

  it('không đọc được /proc thì coi như không phải bot', () => {
    assert.equal(
      looksLikeNodeBot(123, {
        readProc: () => {
          throw new Error('ENOENT');
        },
      }),
      false,
    );
  });
});
