/**
 * Test dọn tin nhắn tạm "⏳ Vẫn đang tải nhạc".
 *
 * Lỗi thật gặp trên Discord: thẻ nhạc đã hiện (bài đang chạy) mà tin "vẫn đang tải" vẫn nằm dưới,
 * làm kênh có hai tin chồng nhau và sếp tưởng bot còn xử lý.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { MusicNotices } from '../src/musicNotice.js';

function fakeMessage(id = 'M1') {
  const msg = {
    id,
    inChannel: 'C1',
    deleted: false,
    delete: async () => {
      msg.deleted = true;
    },
  };
  return msg;
}

function makeLogger() {
  const lines = [];
  return {
    lines,
    info: (line) => lines.push(`INFO ${line}`),
    debug: (line) => lines.push(`DEBUG ${line}`),
  };
}

describe('MusicNotices — tin tạm tự biến mất', () => {
  it('nhớ rồi xoá được tin vừa gửi (đường nhanh, không cần mở kênh)', async () => {
    const logger = makeLogger();
    const notices = new MusicNotices({ logger });
    const message = fakeMessage();

    notices.remember('G1', { channelId: 'C1', messageId: message.id, message });
    assert.equal(notices.has('G1'), true);

    const ok = await notices.clear('G1');
    assert.equal(ok, true);
    assert.equal(message.deleted, true, 'tin "vẫn đang tải" phải bị xoá');
    assert.equal(notices.has('G1'), false, 'xoá xong phải quên');
    assert.ok(logger.lines.some((line) => line.includes('đã xoá tin tạm')));
  });

  it('chỉ còn mã tin nhắn thì mở kênh ra tìm rồi xoá', async () => {
    const message = fakeMessage('M9');
    const asked = [];
    const notices = new MusicNotices({
      fetchChannel: async (channelId) => {
        asked.push(channelId);
        return { id: channelId, messages: { fetch: async (id) => (id === 'M9' ? message : null) } };
      },
    });

    notices.remember('G1', { channelId: 'C1', messageId: 'M9' });
    assert.equal(await notices.clear('G1'), true);
    assert.deepEqual(asked, ['C1']);
    assert.equal(message.deleted, true);
  });

  it('không có tin tạm thì trả false (gọi bao nhiêu lần cũng an toàn)', async () => {
    const notices = new MusicNotices();
    assert.equal(await notices.clear('G1'), false);
    assert.equal(await notices.clear('G1'), false);
  });

  it('tin nhắn đã bị xoá tay / mất quyền thì không ném lỗi', async () => {
    const notices = new MusicNotices();
    notices.remember('G1', {
      message: {
        id: 'M1',
        delete: async () => {
          throw new Error('Unknown Message');
        },
      },
    });
    assert.equal(await notices.clear('G1'), false, 'không xoá được thì trả false, không sập bot');
    assert.equal(notices.has('G1'), false);
  });

  it('kênh không mở được cũng không ném lỗi', async () => {
    const notices = new MusicNotices({
      fetchChannel: async () => {
        throw new Error('Missing Access');
      },
    });
    notices.remember('G1', { channelId: 'C1', messageId: 'M1' });
    assert.equal(await notices.clear('G1'), false);
  });

  it('mỗi server một tin riêng — xoá server này không đụng server khác', async () => {
    const notices = new MusicNotices();
    const a = fakeMessage('A');
    const b = fakeMessage('B');
    notices.remember('G1', { message: a });
    notices.remember('G2', { message: b });

    await notices.clear('G1');
    assert.equal(a.deleted, true);
    assert.equal(b.deleted, false);
    assert.equal(notices.has('G2'), true);
    assert.equal(notices.size, 1);
  });
});
