/**
 * Test ghi nhớ hành động /ngatketnoi, /chuyenkenh — để thông báo hiện đúng người dùng lệnh.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { PendingVoiceActions } from '../src/voiceActions.js';

function clock(start = 1_000_000) {
  let current = start;
  const now = () => current;
  now.advance = (ms) => {
    current += ms;
  };
  return now;
}

describe('PendingVoiceActions', () => {
  it('nhớ rồi lấy lại được đúng người + lý do', () => {
    const actions = new PendingVoiceActions();
    actions.remember({
      guildId: 'G1',
      userId: 'U1',
      action: 'disconnect',
      executorId: 'A1',
      executorName: 'Trung',
      reason: 'ồn quá',
    });

    const entry = actions.consume({ guildId: 'G1', userId: 'U1', action: 'disconnect' });
    assert.equal(entry.executorId, 'A1');
    assert.equal(entry.executorName, 'Trung');
    assert.equal(entry.reason, 'ồn quá');
  });

  it('mỗi hành động chỉ dùng một lần', () => {
    const actions = new PendingVoiceActions();
    actions.remember({ guildId: 'G1', userId: 'U1', action: 'disconnect', executorId: 'A1' });
    assert.ok(actions.consume({ guildId: 'G1', userId: 'U1', action: 'disconnect' }));
    assert.equal(actions.consume({ guildId: 'G1', userId: 'U1', action: 'disconnect' }), null);
  });

  it('không nhầm người hoặc nhầm guild', () => {
    const actions = new PendingVoiceActions();
    actions.remember({ guildId: 'G1', userId: 'U1', action: 'disconnect', executorId: 'A1' });
    assert.equal(actions.consume({ guildId: 'G2', userId: 'U1', action: 'disconnect' }), null);
    assert.equal(actions.consume({ guildId: 'G1', userId: 'U2', action: 'disconnect' }), null);
    assert.ok(actions.consume({ guildId: 'G1', userId: 'U1', action: 'disconnect' }));
  });

  it('phân biệt ngắt kết nối và chuyển kênh', () => {
    const actions = new PendingVoiceActions();
    actions.remember({ guildId: 'G1', userId: 'U1', action: 'move', executorId: 'A1' });
    assert.equal(actions.consume({ guildId: 'G1', userId: 'U1', action: 'disconnect' }), null);
    assert.ok(actions.consume({ guildId: 'G1', userId: 'U1', action: 'move' }));
  });

  it('quá hạn (mặc định 15 giây) thì bỏ', () => {
    const now = clock();
    const actions = new PendingVoiceActions({ now, ttlMs: 15000 });
    actions.remember({ guildId: 'G1', userId: 'U1', action: 'disconnect', executorId: 'A1' });
    now.advance(16000);
    assert.equal(actions.consume({ guildId: 'G1', userId: 'U1', action: 'disconnect' }), null);
    assert.equal(actions.size, 0);
  });

  it('lý do rỗng vẫn hợp lệ', () => {
    const actions = new PendingVoiceActions();
    const entry = actions.remember({
      guildId: 'G1',
      userId: 'U1',
      action: 'disconnect',
      executorId: 'A1',
      reason: null,
    });
    assert.equal(entry.reason, null);
  });

  it('thiếu userId thì không ghi', () => {
    const actions = new PendingVoiceActions();
    assert.equal(actions.remember({ guildId: 'G1', action: 'disconnect' }), null);
    assert.equal(actions.size, 0);
  });
});
