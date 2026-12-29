/**
 * Test "thẻ điều khiển" neo vào tin nhắn /nhac:
 *  - nhớ tin nhắn của từng server, tự quên khi quá hạn 15 phút của Discord
 *  - sửa tin nhắn đó thành thẻ, xoá khi hết nhạc; lỗi thì trả về null/false chứ không ném
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { MusicCardAnchors, deleteCardReply, editCardReply } from '../src/musicCard.js';

function fakeLogger() {
  const lines = [];
  return { lines, warning: (message) => lines.push(message), info() {}, error() {} };
}

describe('MusicCardAnchors — nhớ tin nhắn /nhac của từng server', () => {
  it('nhớ rồi lấy lại được', () => {
    const anchors = new MusicCardAnchors();
    const interaction = { id: 'i1' };
    anchors.remember('G1', interaction);
    assert.equal(anchors.get('G1'), interaction);
    assert.equal(anchors.get('G2'), null);
    assert.equal(anchors.size, 1);
  });

  it('quá 13 phút thì tự quên (token tương tác đã hết hạn)', () => {
    let now = 0;
    const anchors = new MusicCardAnchors({ ttlMs: 1000, now: () => now });
    anchors.remember('G1', { id: 'i1' });
    now = 900;
    assert.ok(anchors.get('G1'), 'còn hạn thì vẫn dùng');
    now = 1001;
    assert.equal(anchors.get('G1'), null, 'hết hạn thì không dùng nữa');
    assert.equal(anchors.size, 0, 'và dọn khỏi bộ nhớ');
  });

  it('forget xoá đúng server', () => {
    const anchors = new MusicCardAnchors();
    anchors.remember('G1', { id: 'i1' });
    anchors.remember('G2', { id: 'i2' });
    anchors.forget('G1');
    assert.equal(anchors.get('G1'), null);
    assert.ok(anchors.get('G2'));
  });
});

describe('editCardReply / deleteCardReply', () => {
  it('sửa tin nhắn /nhac thành thẻ, trả về tin nhắn sau khi sửa', async () => {
    const edits = [];
    const interaction = {
      id: 'i1',
      async editReply(payload) {
        edits.push(payload);
        return { id: 'msg-1', ...payload };
      },
    };
    const sent = await editCardReply(interaction, { embeds: [{ title: 'x' }], components: [{ type: 1 }] });
    assert.equal(sent.id, 'msg-1');
    assert.equal(edits.length, 1);
    assert.equal(edits[0].components.length, 1);
  });

  it('Discord từ chối thì trả null + ghi log, không ném lỗi', async () => {
    const logger = fakeLogger();
    const interaction = {
      async editReply() {
        throw new Error('Unknown interaction');
      },
    };
    const sent = await editCardReply(interaction, { embeds: [] }, { logger });
    assert.equal(sent, null);
    assert.ok(logger.lines.some((line) => line.includes('Unknown interaction')));
  });

  it('không có interaction thì bỏ qua an toàn', async () => {
    assert.equal(await editCardReply(null, { embeds: [] }), null);
    assert.equal(await deleteCardReply(null), false);
  });

  it('xoá được tin nhắn /nhac', async () => {
    let deleted = 0;
    const interaction = {
      async deleteReply() {
        deleted += 1;
      },
    };
    assert.equal(await deleteCardReply(interaction), true);
    assert.equal(deleted, 1);
  });
});
