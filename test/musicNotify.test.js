import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { sendWithFallback } from '../src/musicNotify.js';

function fakeChannel(behaviour = {}) {
  const calls = [];
  return {
    calls,
    async send(payload) {
      calls.push(payload);
      const handler = behaviour[calls.length - 1] ?? behaviour.default;
      if (handler instanceof Error) throw handler;
      return { id: `m${calls.length}` };
    },
  };
}

function fakeLogger() {
  const lines = [];
  return {
    lines,
    warning: (message) => lines.push(`W:${message}`),
    info: (message) => lines.push(`I:${message}`),
  };
}

const embeds = [{ title: 'Đang phát' }];
const components = [{ type: 1 }];

describe('sendWithFallback — gửi thẻ nhạc, có đường lui', () => {
  it('gửi được bình thường thì gửi đúng 1 lần, kèm nút', async () => {
    const channel = fakeChannel();
    const logger = fakeLogger();
    const sent = await sendWithFallback(channel, { embeds, components }, { logger });
    assert.equal(sent.id, 'm1');
    assert.equal(channel.calls.length, 1);
    assert.deepEqual(channel.calls[0].components, components);
    assert.equal(logger.lines.length, 0, 'không có gì phải cảnh báo');
  });

  it('Discord từ chối bản có nút => gửi lại chỉ phần chữ (thẻ vẫn hiện)', async () => {
    const channel = fakeChannel({ 0: new Error('Invalid Form Body'), default: null });
    const logger = fakeLogger();
    const sent = await sendWithFallback(channel, { embeds, components }, { logger });
    assert.equal(sent.id, 'm2', 'phải gửi lại được');
    assert.equal(channel.calls.length, 2);
    assert.equal(channel.calls[1].components, undefined, 'lần hai không kèm nút');
    assert.ok(logger.lines.some((line) => line.includes('Invalid Form Body')), 'phải ghi lý do');
    assert.ok(logger.lines.some((line) => line.includes('KHÔNG kèm nút')), 'phải nhắc kiểm tra quyền');
  });

  it('không có nút thì không gửi lại lần hai', async () => {
    const channel = fakeChannel({ 0: new Error('Missing Permissions') });
    const logger = fakeLogger();
    const sent = await sendWithFallback(channel, { embeds, components: [] }, { logger });
    assert.equal(sent, null);
    assert.equal(channel.calls.length, 1, 'không có nút thì gửi lại cũng vô ích');
    assert.ok(logger.lines.some((line) => line.includes('Missing Permissions')));
  });

  it('kênh không gửi được tin nhắn => trả null và ghi log', async () => {
    const logger = fakeLogger();
    const sent = await sendWithFallback(null, { embeds }, { logger });
    assert.equal(sent, null);
    assert.equal(logger.lines.length, 1);
  });

  it('cả hai lần đều hỏng => trả null (không ném lỗi ra ngoài)', async () => {
    const channel = fakeChannel({ default: new Error('Boom') });
    const logger = fakeLogger();
    const sent = await sendWithFallback(channel, { embeds, components }, { logger });
    assert.equal(sent, null);
    assert.equal(channel.calls.length, 2);
  });
});
