/**
 * Test treo 24/7 trong kênh thoại (dùng voiceLib giả — không cần Discord thật).
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { RETRY_DELAYS_MS, VoiceStay, needsRejoin, retryDelay } from '../src/voiceStay.js';

function fakeLogger() {
  const lines = [];
  return {
    lines,
    info: (m) => lines.push(`INFO ${m}`),
    warning: (m) => lines.push(`WARN ${m}`),
    error: (m) => lines.push(`ERROR ${m}`),
  };
}

function fakeTimers() {
  const pending = [];
  return {
    pending,
    setTimeout(fn, delay) {
      pending.push({ fn, delay });
      return { unref() {} };
    },
    clearTimeout() {},
    runAll() {
      const items = [...pending];
      pending.length = 0;
      for (const item of items) item.fn();
      return items;
    },
  };
}

function fakeConnection(status = 'ready') {
  const listeners = {};
  return {
    joinConfig: { guildId: 'G1', channelId: 'C1' },
    on(event, handler) {
      listeners[event] = handler;
    },
    emit(event, ...args) {
      listeners[event]?.(...args);
    },
    removeAllListeners() {
      for (const key of Object.keys(listeners)) delete listeners[key];
    },
    destroyed: false,
    destroy() {
      this.destroyed = true;
    },
    status,
  };
}

function fakeVoiceLib() {
  const calls = [];
  const connection = fakeConnection();
  return {
    calls,
    connection,
    getVoiceConnection: () => null,
    joinVoiceChannel: (options) => {
      calls.push(options);
      return connection;
    },
  };
}

function fakeClient({ channelType = 2 } = {}) {
  return {
    channels: {
      fetch: async (id) => ({
        id,
        name: 'hi',
        type: channelType,
        guild: { id: 'G1', voiceAdapterCreator: () => {} },
      }),
    },
  };
}

describe('retryDelay / needsRejoin', () => {
  it('backoff tăng dần rồi dừng ở mức cuối', () => {
    assert.equal(retryDelay(0), RETRY_DELAYS_MS[0]);
    assert.equal(retryDelay(1), RETRY_DELAYS_MS[1]);
    assert.equal(retryDelay(99), RETRY_DELAYS_MS.at(-1));
    assert.equal(retryDelay(-5), RETRY_DELAYS_MS[0]);
    assert.equal(retryDelay('abc'), RETRY_DELAYS_MS[0]);
  });

  it('chỉ vào lại khi disconnected/destroyed', () => {
    assert.equal(needsRejoin('disconnected'), true);
    assert.equal(needsRejoin('destroyed'), true);
    assert.equal(needsRejoin('ready'), false);
    assert.equal(needsRejoin('connecting'), false);
    assert.equal(needsRejoin(undefined), false);
  });
});

describe('VoiceStay', () => {
  it('không có kênh cấu hình thì không làm gì', async () => {
    const logger = fakeLogger();
    const stay = new VoiceStay({ client: fakeClient(), logger, getChannelId: () => null });
    assert.equal(stay.enabled, false);
    assert.equal(await stay.join(), null);
    assert.match(logger.lines.join('\n'), /chưa cấu hình kênh thoại/);
  });

  it('vào kênh với selfDeaf + selfMute', async () => {
    const logger = fakeLogger();
    const lib = fakeVoiceLib();
    const stay = new VoiceStay({
      client: fakeClient(),
      logger,
      getChannelId: () => 'C1',
      voiceLib: lib,
    });
    const connection = await stay.join('test');
    assert.ok(connection);
    assert.equal(lib.calls.length, 1);
    assert.equal(lib.calls[0].channelId, 'C1');
    assert.equal(lib.calls[0].selfDeaf, true);
    assert.equal(lib.calls[0].selfMute, true);
    assert.equal(stay.joinedChannelId, 'C1');
    assert.match(logger.lines.join('\n'), /đã vào kênh #hi/);
  });

  it('mất kết nối => hẹn giờ vào lại, backoff tăng dần', async () => {
    const logger = fakeLogger();
    const timers = fakeTimers();
    const lib = fakeVoiceLib();
    const stay = new VoiceStay({
      client: fakeClient(),
      logger,
      getChannelId: () => 'C1',
      voiceLib: lib,
      timers,
    });
    await stay.join();
    lib.connection.emit('stateChange', { status: 'connecting' }, { status: 'ready' });
    lib.connection.emit('stateChange', { status: 'ready' }, { status: 'disconnected' });
    assert.equal(stay.reconnecting, true);
    assert.equal(timers.pending.length, 1);
    assert.equal(timers.pending[0].delay, RETRY_DELAYS_MS[0]);

    timers.runAll();
    await new Promise((resolve) => setImmediate(resolve));
    // Lần vào lại thất bại/mất kết nối tiếp => chờ lâu hơn
    lib.connection.emit('stateChange', { status: 'ready' }, { status: 'disconnected' });
    assert.equal(timers.pending.at(-1).delay, RETRY_DELAYS_MS[1]);
  });

  it('không hẹn giờ trùng lặp khi mất kết nối nhiều lần', async () => {
    const timers = fakeTimers();
    const lib = fakeVoiceLib();
    const stay = new VoiceStay({
      client: fakeClient(),
      logger: fakeLogger(),
      getChannelId: () => 'C1',
      voiceLib: lib,
      timers,
    });
    await stay.join();
    lib.connection.emit('stateChange', {}, { status: 'disconnected' });
    lib.connection.emit('stateChange', {}, { status: 'disconnected' });
    assert.equal(timers.pending.length, 1);
  });

  it('kênh không phải kênh thoại thì báo lỗi', async () => {
    const logger = fakeLogger();
    const stay = new VoiceStay({
      client: fakeClient({ channelType: 0 }),
      logger,
      getChannelId: () => 'C1',
      voiceLib: fakeVoiceLib(),
    });
    assert.equal(await stay.join(), null);
    assert.match(logger.lines.join('\n'), /không phải kênh thoại/);
  });

  it('bị kéo ra khỏi kênh => vào lại; vẫn ở đúng kênh thì bỏ qua', async () => {
    const lib = fakeVoiceLib();
    const stay = new VoiceStay({
      client: fakeClient(),
      logger: fakeLogger(),
      getChannelId: () => 'C1',
      voiceLib: lib,
    });
    await stay.join();

    assert.equal(await stay.handleSelfMove({ channelId: 'C1', guildId: 'G1' }), false);
    assert.equal(lib.calls.length, 1, 'không vào lại khi vẫn ở đúng kênh');

    const rejoined = await stay.handleSelfMove({ channelId: null, guildId: 'G1' });
    assert.equal(rejoined, true);
    assert.equal(lib.calls.length, 2, 'vào lại sau khi bị kéo ra');
  });

  it('bị chuyển sang kênh khác => vào lại kênh đã cấu hình', async () => {
    const lib = fakeVoiceLib();
    const stay = new VoiceStay({
      client: fakeClient(),
      logger: fakeLogger(),
      getChannelId: () => 'C1',
      voiceLib: lib,
    });
    await stay.join();
    assert.equal(await stay.handleSelfMove({ channelId: 'C9', guildId: 'G1' }), true);
    assert.equal(lib.calls.at(-1).channelId, 'C1');
  });

  it('stop(): huỷ hẹn giờ và ngắt kết nối, không vào lại nữa', async () => {
    const timers = fakeTimers();
    const lib = fakeVoiceLib();
    const stay = new VoiceStay({
      client: fakeClient(),
      logger: fakeLogger(),
      getChannelId: () => 'C1',
      voiceLib: lib,
      timers,
    });
    await stay.join();
    stay.stop();
    assert.equal(stay.reconnecting, false);
    assert.equal(lib.connection.destroyed, true);
    assert.equal(stay.joinedChannelId, null);
  });
});
