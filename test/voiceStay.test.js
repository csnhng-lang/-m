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

/** Đồng hồ giả để test khoảng "grace" sau khi bot tự vào kênh. */
function fakeClock(start = 1000000) {
  let current = start;
  return {
    now: () => current,
    advance(ms) {
      current += ms;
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

  it('mặc định: điếc nhưng KHÔNG tự tắt tiếng (để phát nhạc được)', async () => {
    const lib = fakeVoiceLib();
    const stay = new VoiceStay({
      client: fakeClient(),
      logger: fakeLogger(),
      getChannelId: () => 'C1',
      voiceLib: lib,
    });
    await stay.join('test');
    assert.equal(lib.calls[0].selfDeaf, true, 'vẫn điếc — không cần nghe');
    assert.equal(lib.calls[0].selfMute, false, 'không được tắt tiếng');
    assert.equal(stay.muted, false);
  });

  it('đặt VOICE_STAY_SELF_MUTE=true thì bot tự tắt tiếng khi treo', async () => {
    const lib = fakeVoiceLib();
    const stay = new VoiceStay({
      client: fakeClient(),
      logger: fakeLogger(),
      getChannelId: () => 'C1',
      voiceLib: lib,
      selfMute: true,
    });
    await stay.join('test');
    assert.equal(lib.calls[0].selfMute, true);
    assert.equal(stay.muted, true);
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
    assert.equal(lib.calls[0].selfMute, false);
    assert.equal(stay.joinedChannelId, 'C1');
    assert.match(logger.lines.join('\n'), /đã vào kênh #hi/);
  });

  it('mất kết nối => hẹn giờ vào lại, backoff tăng dần', async () => {
    const logger = fakeLogger();
    const timers = fakeTimers();
    const lib = fakeVoiceLib();
    const clock = fakeClock();
    const stay = new VoiceStay({
      client: fakeClient(),
      logger,
      getChannelId: () => 'C1',
      voiceLib: lib,
      timers,
      now: clock.now,
    });
    await stay.join();
    clock.advance(6000); // qua khoảng grace
    lib.connection.emit('stateChange', { status: 'connecting' }, { status: 'ready' });
    lib.connection.emit('stateChange', { status: 'ready' }, { status: 'disconnected' });
    assert.equal(stay.reconnecting, true);
    const retries = timers.pending.filter((timer) => timer.delay === RETRY_DELAYS_MS[0]);
    assert.equal(retries.length, 1);

    timers.runAll();
    await new Promise((resolve) => setImmediate(resolve));
    clock.advance(6000); // qua grace của lần vào lại
    // Lần vào lại thất bại/mất kết nối tiếp => chờ lâu hơn
    lib.connection.emit('stateChange', { status: 'ready' }, { status: 'disconnected' });
    const retries2 = timers.pending.filter((timer) => timer.delay === RETRY_DELAYS_MS[1]);
    assert.equal(retries2.length, 1, 'lần sau chờ lâu hơn');
  });

  it('không hẹn giờ trùng lặp khi mất kết nối nhiều lần', async () => {
    const timers = fakeTimers();
    const lib = fakeVoiceLib();
    const clock = fakeClock();
    const stay = new VoiceStay({
      client: fakeClient(),
      logger: fakeLogger(),
      getChannelId: () => 'C1',
      voiceLib: lib,
      timers,
      now: clock.now,
    });
    await stay.join();
    clock.advance(6000);
    lib.connection.emit('stateChange', {}, { status: 'disconnected' });
    lib.connection.emit('stateChange', {}, { status: 'disconnected' });
    const retries = timers.pending.filter((timer) => timer.delay === RETRY_DELAYS_MS[0]);
    assert.equal(retries.length, 1, 'chỉ một lịch hẹn vào lại');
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
    const clock = fakeClock();
    const stay = new VoiceStay({
      client: fakeClient(),
      logger: fakeLogger(),
      getChannelId: () => 'C1',
      voiceLib: lib,
      now: clock.now,
    });
    await stay.join();
    clock.advance(6000);

    assert.equal(await stay.handleSelfMove({ channelId: 'C1', guildId: 'G1' }), false);
    assert.equal(lib.calls.length, 1, 'không vào lại khi vẫn ở đúng kênh');

    const rejoined = await stay.handleSelfMove({ channelId: null, guildId: 'G1' });
    assert.equal(rejoined, true);
    assert.equal(lib.calls.length, 2, 'vào lại sau khi bị kéo ra');
  });

  it('bị chuyển sang kênh khác => vào lại kênh đã cấu hình', async () => {
    const lib = fakeVoiceLib();
    const clock = fakeClock();
    const stay = new VoiceStay({
      client: fakeClient(),
      logger: fakeLogger(),
      getChannelId: () => 'C1',
      voiceLib: lib,
      now: clock.now,
    });
    await stay.join();
    clock.advance(6000);
    assert.equal(await stay.handleSelfMove({ channelId: 'C9', guildId: 'G1' }), true);
    assert.equal(lib.calls.at(-1).channelId, 'C1');
  });

  it('stop(): huỷ hẹn giờ và ngắt kết nối, không vào lại nữa', async () => {
    const timers = fakeTimers();
    const lib = fakeVoiceLib();
    const clock = fakeClock();
    const stay = new VoiceStay({
      client: fakeClient(),
      logger: fakeLogger(),
      getChannelId: () => 'C1',
      voiceLib: lib,
      timers,
      now: clock.now,
    });
    await stay.join();
    stay.stop();
    assert.equal(stay.reconnecting, false);
    assert.equal(lib.connection.destroyed, true);
    assert.equal(stay.joinedChannelId, null);
  });
});

describe('VoiceStay — chống rời/vào liên tục', () => {
  it('voiceStateUpdate ngay sau khi bot tự vào kênh KHÔNG làm bot vào lại', async () => {
    const clock = fakeClock();
    const timers = fakeTimers();
    const lib = fakeVoiceLib();
    const stay = new VoiceStay({
      client: fakeClient(),
      logger: fakeLogger(),
      getChannelId: () => 'C1',
      voiceLib: lib,
      timers,
      now: clock.now,
    });

    await stay.join('phát nhạc');
    assert.equal(lib.calls.length, 1);

    // Discord bắn sự kiện "rời kênh cũ" ngay sau đó (channelId = null)
    assert.equal(await stay.handleSelfMove({ channelId: null, guildId: 'G1' }), false);
    assert.equal(lib.calls.length, 1, 'không được tạo kết nối thứ 2');

    // mất kết nối trong grace cũng không vào lại ngay
    lib.connection.emit('stateChange', {}, { status: 'disconnected' });
    assert.equal(stay.reconnecting, false);

    // KHÔNG được hẹn "kiểm tra lại" (chính nó từng gây rời/vào liên tục)
    assert.equal(stay.reconnecting, false);
  });

  it('mất kết nối ngay trong grace: chỉ kiểm tra lại SAU grace, kết nối chết thật thì vào lại', async () => {
    const timers = fakeTimers();
    const clock = fakeClock();
    const lib = fakeVoiceLib();
    const stay = new VoiceStay({
      client: fakeClient(),
      logger: fakeLogger(),
      getChannelId: () => 'C1',
      voiceLib: lib,
      timers,
      now: clock.now,
    });
    await stay.join();

    // Discord báo mất kết nối ngay sau khi vào (trong grace)
    lib.connection.emit('stateChange', { status: 'ready' }, { status: 'disconnected' });
    assert.equal(stay.reconnecting, false, 'không vào lại ngay (tránh vòng lặp cũ)');

    const check = timers.pending.find((timer) => timer.delay === 5500);
    assert.ok(check, 'phải hẹn kiểm tra lại sau khi hết grace');

    // kết nối vẫn chết => phải vào lại, không nằm ngoài kênh mãi
    lib.connection.status = 'disconnected';
    check.fn();
    assert.equal(stay.reconnecting, true, 'kết nối chết thật thì phải vào lại');
  });

  it('hết grace mà kết nối đã lên lại "ready" thì KHÔNG vào lại', async () => {
    const timers = fakeTimers();
    const clock = fakeClock();
    const lib = fakeVoiceLib();
    const stay = new VoiceStay({
      client: fakeClient(),
      logger: fakeLogger(),
      getChannelId: () => 'C1',
      voiceLib: lib,
      timers,
      now: clock.now,
    });
    await stay.join();

    lib.connection.emit('stateChange', { status: 'ready' }, { status: 'disconnected' });
    const check = timers.pending.find((timer) => timer.delay === 5500);
    lib.connection.status = 'ready'; // Discord tự nối lại được
    check.fn();

    assert.equal(stay.reconnecting, false, 'đã tự nối lại thì không vào lại');
    assert.equal(lib.calls.length, 1, 'không tạo kết nối mới');
  });

  it('kết nối kẹt ở "connecting" thì chỉ cảnh báo, KHÔNG vào lại (chống vòng lặp)', async () => {
    const clock = fakeClock();
    const timers = fakeTimers();
    const lib = fakeVoiceLib();
    const logger = fakeLogger();
    const stay = new VoiceStay({
      client: fakeClient(),
      logger,
      getChannelId: () => 'C1',
      voiceLib: lib,
      timers,
      now: clock.now,
    });

    lib.connection.status = 'connecting'; // kẹt ở connecting (UDP bị chặn)
    await stay.join();
    clock.advance(31000);
    timers.runAll(); // chạy watchdog 30 giây
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(lib.calls.length, 1, 'không được vào lại');
    assert.match(logger.lines.join('\n'), /chặn UDP/);
  });

  it('gọi join nhiều lần cùng lúc chỉ tạo MỘT kết nối', async () => {
    const lib = fakeVoiceLib();
    const stay = new VoiceStay({
      client: fakeClient(),
      logger: fakeLogger(),
      getChannelId: () => 'C1',
      voiceLib: lib,
      now: () => 1,
    });

    await Promise.all([stay.join('a'), stay.join('b'), stay.join('c')]);
    assert.equal(lib.calls.length, 1);
  });
});

describe('VoiceStay — giới hạn số lần vào kênh', () => {
  it('vào lại quá 3 lần trong 1 phút => tạm dừng 5 phút', async () => {
    const clock = fakeClock();
    const timers = fakeTimers();
    const lib = fakeVoiceLib();
    const logger = fakeLogger();
    const stay = new VoiceStay({
      client: fakeClient(),
      logger,
      getChannelId: () => 'C1',
      voiceLib: lib,
      timers,
      now: clock.now,
    });

    await stay.join('lần 1');
    clock.advance(6000);
    await stay.join('lần 2');
    clock.advance(6000);
    await stay.join('lần 3');
    clock.advance(6000);
    assert.equal(lib.calls.length, 3);

    // lần thứ 4 trong cùng 1 phút => bị chặn, KHÔNG tạo kết nối mới
    await stay.join('lần 4');
    assert.equal(lib.calls.length, 3, 'lần thứ 4 phải bị chặn');
    assert.match(logger.lines.join('\n'), /tạm dừng 5 phút/);

    // sau cooldown mới được vào lại
    clock.advance(300001);
    await stay.join('sau cooldown');
    assert.equal(lib.calls.length, 4);
  });

  it('hết 5 phút tạm dừng thì TỰ vào lại (không cần ai bấm)', async () => {
    const clock = fakeClock();
    const timers = fakeTimers();
    const lib = fakeVoiceLib();
    const logger = fakeLogger();
    const stay = new VoiceStay({
      client: fakeClient(),
      logger,
      getChannelId: () => 'C1',
      voiceLib: lib,
      timers,
      now: clock.now,
    });

    for (const label of ['lần 1', 'lần 2', 'lần 3']) {
      await stay.join(label);
      clock.advance(6000);
    }
    await stay.join('lần 4'); // bị chặn => hẹn tự thử lại
    assert.equal(lib.calls.length, 3);

    const retry = timers.pending.find((timer) => timer.delay === 300000);
    assert.ok(retry, 'phải có hẹn giờ tự vào lại sau khi hết tạm dừng');

    clock.advance(300001);
    retry.fn();
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(lib.calls.length, 4, 'phải tự vào lại sau khi hết tạm dừng');
    assert.match(logger.lines.join('\n'), /hết thời gian tạm dừng/);
  });

  it('join({force:true}) bỏ qua giới hạn (dùng cho lệnh của người dùng)', async () => {
    const clock = fakeClock();
    const timers = fakeTimers();
    const lib = fakeVoiceLib();
    const stay = new VoiceStay({
      client: fakeClient(),
      logger: fakeLogger(),
      getChannelId: () => 'C1',
      voiceLib: lib,
      timers,
      now: clock.now,
    });

    for (let index = 0; index < 3; index += 1) {
      await stay.join(`lần ${index}`);
      clock.advance(6000);
    }
    await stay.join('bị chặn');
    assert.equal(lib.calls.length, 3);

    await stay.join('do người dùng yêu cầu', { force: true });
    assert.equal(lib.calls.length, 4);
  });
});
