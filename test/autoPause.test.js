/**
 * Test chế độ "phòng vắng thì tự tạm dừng nhạc".
 *
 * Yêu cầu của sếp: chỉ còn mình bot trong kênh thoại => nhạc tự dừng; có người vào => tự chạy
 * tiếp; **không thông báo** gì ra kênh chat.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { countHumans, decideAutoPause } from '../src/autoPause.js';
import { MusicPlayer } from '../src/music.js';

function fakeChannel(members) {
  return { members: new Map(members.map((m) => [m.id, m])) };
}

describe('countHumans — đếm người thật trong kênh', () => {
  it('bỏ qua bot (kể cả chính bot)', () => {
    const channel = fakeChannel([
      { id: 'BOT', user: { bot: true } },
      { id: 'BOT2', user: { bot: true } },
      { id: 'U1', user: { bot: false } },
    ]);
    assert.equal(countHumans(channel, 'BOT'), 1);
  });

  it('chỉ có bot => 0 người', () => {
    const channel = fakeChannel([{ id: 'BOT', user: { bot: true } }]);
    assert.equal(countHumans(channel, 'BOT'), 0);
  });

  it('kênh không có dữ liệu thành viên => 0 (không làm sập)', () => {
    assert.equal(countHumans(null), 0);
    assert.equal(countHumans({}), 0);
  });
});

describe('decideAutoPause — quyết định dừng/chạy tiếp', () => {
  it('vắng người + đang có bài => tạm dừng', () => {
    assert.equal(decideAutoPause({ humans: 0, hasTrack: true, autoPaused: false }), 'pause');
  });

  it('đã tự tạm dừng rồi thì không làm gì nữa', () => {
    assert.equal(decideAutoPause({ humans: 0, hasTrack: true, autoPaused: true }), null);
  });

  it('có người vào lại + trước đó bot tự dừng => chạy tiếp', () => {
    assert.equal(decideAutoPause({ humans: 2, hasTrack: true, autoPaused: true }), 'resume');
  });

  it('người dùng TỰ bấm tạm dừng thì không tự chạy lại', () => {
    // autoPaused=false nghĩa là bot không tự dừng => dù có người vào cũng không đụng vào
    assert.equal(decideAutoPause({ humans: 3, hasTrack: true, autoPaused: false }), null);
  });

  it('không có bài nào => quên trạng thái, không nhớ dai sang bài sau', () => {
    assert.equal(decideAutoPause({ humans: 0, hasTrack: false, autoPaused: true }), 'forget');
    assert.equal(decideAutoPause({ humans: 0, hasTrack: false, autoPaused: false }), null);
  });
});

describe('MusicPlayer.pause / resume — im lặng, không thông báo', () => {
  it('chưa có bài nào thì pause()/resume() trả false, không ném lỗi', () => {
    const music = new MusicPlayer({});
    assert.equal(music.pause('G1'), false);
    assert.equal(music.resume('G1'), false);
    assert.equal(music.isPaused('G1'), false);
  });
});
