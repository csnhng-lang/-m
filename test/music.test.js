/**
 * Test phần phát nhạc TikTok: kiểm tra link, hàng đợi, giới hạn thời lượng.
 * Tất cả dùng giả lập — không gọi mạng, không cần Discord thật.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { MusicPlayer, formatDuration, parseMusicUrl } from '../src/music.js';
import { describeYtDlpError, ytdlpUrlFor } from '../src/media.js';

function fakeLogger() {
  const lines = [];
  return {
    lines,
    info: (m) => lines.push(`INFO ${m}`),
    warning: (m) => lines.push(`WARN ${m}`),
    error: (m) => lines.push(`ERROR ${m}`),
  };
}

/** VoiceStay giả: theo dõi số lần join (để phát hiện rời/vào liên tục). */
function fakeStay({ joinedChannelId = '999', muted = true, connection = null } = {}) {
  const calls = [];
  const state = { joinedChannelId, muted, connection };
  return {
    calls,
    state,
    getChannelId: () => '999',
    get enabled() {
      return true;
    },
    get muted() {
      return state.muted;
    },
    get joinedChannelId() {
      return state.joinedChannelId;
    },
    get connection() {
      return state.connection;
    },
    async join(reason, options = {}) {
      calls.push({ reason, options });
      state.muted = options.selfMute ?? true;
      state.connection = state.connection ?? { state: { status: 'ready' }, subscribe: () => {}, destroy: () => {} };
      return state.connection;
    },
  };
}

function fakeVoiceLib() {
  const played = [];
  const connection = {
    subscribe: () => {},
    destroy: () => {},
    joinConfig: {},
  };
  return {
    played,
    connection,
    StreamType: { OggOpus: 'ogg/opus' },
    NoSubscriberBehavior: { Play: 'play' },
    getVoiceConnection: () => null,
    joinVoiceChannel: () => connection,
    createAudioResource: (stream, options) => ({ stream, options }),
    createAudioPlayer: () => {
      const player = {
        handlers: {},
        on(event, handler) {
          (this.handlers[event] ??= []).push(handler);
        },
        off(event, handler) {
          this.handlers[event] = (this.handlers[event] ?? []).filter((item) => item !== handler);
        },
        play(resource) {
          played.push(resource);
          // phát xong ngay để hàng đợi chạy tiếp
          setImmediate(() => (this.handlers.idle ?? []).forEach((handler) => handler()));
        },
        stop() {
          (this.handlers.idle ?? []).forEach((handler) => handler());
        },
        pause() {
          this.paused = true;
        },
        unpause() {
          this.paused = false;
        },
      };
      return player;
    },
  };
}

function makePlayer(overrides = {}) {
  const {
    config: configOverride = {},
    voiceLib = fakeVoiceLib(),
    media: mediaOverride = {},
    voiceStay = null,
    ...rest
  } = overrides;
  const events = [];
  const media = {
    ensureYtDlp: async () => 'yt-dlp',
    ensureFfmpeg: async () => 'ffmpeg',
    fetchInfo: async () => ({ id: '1', title: 'Bài test', duration: 30, uploader: 'ai đó', webpageUrl: 'x' }),
    downloadAudio: async () => '/tmp/fake.mp4',
    transcodeToOgg: async () => '/tmp/fake.ogg',
    removeQuietly: async () => {},
    openStream: () => ({ fake: 'stream', destroy: () => {} }),
    openOpusStream: () => ({ stream: { fake: 'opus-stream', destroy: () => {} }, kill: () => {} }),
    ...mediaOverride,
  };
  const player = new MusicPlayer({
    logger: fakeLogger(),
    voiceLib,
    config: {
      musicEnabled: true,
      musicMaxQueue: 3,
      musicMaxMinutes: 120,
      musicDir: 'data/music',
      ...configOverride,
    },
    notify: (type, payload) => events.push({ type, payload }),
    media,
    voiceStay,
    ...rest,
  });
  player.__fake = { events, media, voiceLib };
  return player;
}

const GUILD = '123456789012345678';

describe('parseMusicUrl', () => {
  it('nhận link TikTok đầy đủ', () => {
    const result = parseMusicUrl('https://www.tiktok.com/@user/video/7234567890123456789');
    assert.equal(result.ok, true);
    assert.match(result.url, /^https:\/\/www\.tiktok\.com\/@user\/video\//);
  });

  it('nhận link rút gọn và tự thêm https', () => {
    assert.equal(parseMusicUrl('vm.tiktok.com/ZMabc123/').ok, true);
    assert.equal(parseMusicUrl('http://tiktok.com/@a/video/1').ok, true);
  });

  it('nhận link YouTube (đã bật lại)', () => {
    const result = parseMusicUrl('https://www.youtube.com/watch?v=abc');
    assert.equal(result.ok, true);
    assert.equal(result.source, 'youtube');
  });

  it('từ chối chuỗi rỗng, còn chữ thường thì coi là tên bài', () => {
    assert.equal(parseMusicUrl('').ok, false);
    const named = parseMusicUrl('không phải link');
    assert.equal(named.ok, true);
    assert.equal(named.kind, 'search');
  });
});

describe('formatDuration / lỗi yt-dlp', () => {
  it('đổi giây sang câu tiếng Việt', () => {
    assert.equal(formatDuration(45), '45 giây');
    assert.equal(formatDuration(60), '1 phút');
    assert.equal(formatDuration(192), '3 phút 12 giây');
    assert.equal(formatDuration(0), '0 giây');
  });

  it('dịch lỗi hay gặp', () => {
    assert.match(describeYtDlpError({ stderr: 'ERROR: Your IP address is blocked from accessing this post' }), /chặn IP/);
    assert.match(describeYtDlpError({ stderr: 'ERROR: Unsupported URL: https://x' }), /Link này không được hỗ trợ/);
    assert.match(describeYtDlpError({ stderr: '', timedOut: true }), /quá lâu/);
  });

  it('chọn đúng binary yt-dlp theo kiến trúc', () => {
    assert.match(ytdlpUrlFor('x64'), /yt-dlp_linux$/);
    assert.match(ytdlpUrlFor('arm64'), /aarch64$/);
    assert.match(ytdlpUrlFor('mips'), /yt-dlp_linux$/);
  });
});

describe('MusicPlayer', () => {
  it('mặc định KHÔNG giới hạn độ dài (phát được video 5 tiếng trở lên)', () => {
    const player = new MusicPlayer({});
    assert.equal(player.maxSeconds, 0, '0 = không giới hạn');
    assert.equal(player.streamMaxSeconds, 300 * 60, 'phát trực tiếp cho bài tới 5 giờ');
  });

  it('video 152 phút (vượt mốc 2 giờ cũ) được nhận với cấu hình mặc định', async () => {
    const player = makePlayer({
      config: { musicMaxMinutes: 0 },
      media: {
        fetchInfo: async () => ({
          id: '1',
          title: 'Mix 2 tiếng rưỡi',
          duration: 152 * 60,
          uploader: null,
          webpageUrl: 'x',
        }),
      },
    });
    const { position } = await player.enqueue({
      guildId: GUILD,
      guild: { voiceAdapterCreator: () => {} },
      channelId: '999',
      url: 'https://youtu.be/zh2gszQwZT0',
    });
    assert.equal(position, 1, 'phải xếp được bài dài 2,5 giờ');
    await new Promise((resolve) => setTimeout(resolve, 50));
    const types = player.__fake.events.map((event) => event.type);
    assert.ok(types.includes('start'), `sự kiện: ${types.join(',')}`);
    assert.ok(!types.includes('error'), 'không được báo "vượt giới hạn"');
  });

  it('vẫn chặn được nếu sếp tự đặt MUSIC_MAX_MINUTES', async () => {
    const player = makePlayer({
      config: { musicMaxMinutes: 60 },
      media: {
        fetchInfo: async () => ({ id: '1', title: 'Dài', duration: 152 * 60, uploader: null, webpageUrl: 'x' }),
      },
    });
    assert.equal(player.maxSeconds, 3600);
    await player.enqueue({
      guildId: GUILD,
      guild: { voiceAdapterCreator: () => {} },
      channelId: '999',
      textChannelId: '777',
      url: 'https://youtu.be/zh2gszQwZT0',
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const errorEvent = player.__fake.events.find((event) => event.type === 'error');
    assert.ok(errorEvent, 'phải báo lỗi ra kênh chat');
    assert.match(errorEvent.payload.message, /vượt giới hạn 60 phút/);
  });

  it('thêm bài vào hàng đợi và phát', async () => {
    const player = makePlayer();
    const { position } = await player.enqueue({
      guildId: GUILD,
      guild: { voiceAdapterCreator: () => {} },
      channelId: '999',
      url: 'https://www.tiktok.com/@a/video/1',
    });
    assert.equal(position, 1);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const types = player.__fake.events.map((event) => event.type);
    assert.ok(types.includes('start'), `sự kiện: ${types.join(',')}`);
  });

  it('nhận link ngoài TikTok (YouTube, Facebook…) — không từ chối nguồn nào', async () => {
    const player = makePlayer();
    const { position } = await player.enqueue({
      guildId: GUILD,
      channelId: '1',
      guild: { voiceAdapterCreator: () => {} },
      url: 'https://www.youtube.com/watch?v=abc',
    });
    assert.equal(position, 1);
  });

  it('chặn khi hàng đợi đầy', async () => {
    const player = makePlayer({
      media: {
        fetchInfo: () => new Promise(() => {}), // treo để không phát xong
      },
    });
    await player.enqueue({ guildId: GUILD, channelId: '1', url: 'https://tiktok.com/@a/video/1' });
    await new Promise((resolve) => setImmediate(resolve));
    await player.enqueue({ guildId: GUILD, channelId: '1', url: 'https://tiktok.com/@a/video/2' });
    await player.enqueue({ guildId: GUILD, channelId: '1', url: 'https://tiktok.com/@a/video/3' });
    await assert.rejects(
      player.enqueue({ guildId: GUILD, channelId: '1', url: 'https://tiktok.com/@a/video/4' }),
      /đủ 3 bài/,
    );
  });

  it('mặc định cho phép video tới 2 giờ', () => {
    const player = makePlayer();
    assert.equal(player.maxSeconds, 7200);
  });

  it('video 58 phút được chấp nhận với giới hạn 2 giờ', async () => {
    const player = makePlayer({
      media: {
        fetchInfo: async () => ({ id: '1', title: 'Dài', duration: 3522, uploader: null, webpageUrl: 'x' }),
      },
    });
    await player.enqueue({
      guildId: GUILD,
      guild: { voiceAdapterCreator: () => {} },
      channelId: '1',
      textChannelId: '777',
      url: 'https://tiktok.com/@a/video/1',
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const types = player.__fake.events.map((event) => event.type);
    assert.ok(types.includes('start'), `phải phát được, sự kiện: ${types.join(',')}`);
  });

  it('bỏ bài quá dài và báo lỗi ra kênh chat', async () => {
    const player = makePlayer({
      config: { musicMaxMinutes: 10 },
      media: {
        fetchInfo: async () => ({ id: '1', title: 'Dài', duration: 3600, uploader: null, webpageUrl: 'x' }),
      },
    });
    await player.enqueue({
      guildId: GUILD,
      guild: { voiceAdapterCreator: () => {} },
      channelId: '1',
      textChannelId: '777',
      url: 'https://tiktok.com/@a/video/1',
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const errorEvent = player.__fake.events.find((event) => event.type === 'error');
    assert.ok(errorEvent);
    assert.match(errorEvent.payload.message, /vượt giới hạn/);
    assert.equal(errorEvent.payload.textChannelId, '777');
  });

  it('tắt tính năng thì không nhận bài', async () => {
    const player = makePlayer({ config: { musicEnabled: false } });
    await assert.rejects(
      player.enqueue({ guildId: GUILD, channelId: '1', url: 'https://tiktok.com/@a/video/1' }),
      /đang tắt/,
    );
  });

  it('status trả về hàng đợi hiện tại, skip/stop/leave hoạt động', async () => {
    const player = makePlayer({ media: { fetchInfo: () => new Promise(() => {}) } });
    await player.enqueue({ guildId: GUILD, channelId: '1', url: 'https://tiktok.com/@a/video/1' });
    await player.enqueue({ guildId: GUILD, channelId: '1', url: 'https://tiktok.com/@a/video/2' });

    const status = player.status(GUILD);
    assert.equal(status.tracks.length >= 1, true);
    assert.equal(player.status('không có').current, null);

    assert.equal(await player.leave(GUILD), true);
    assert.equal(player.status(GUILD).current, null);
    assert.equal(player.skip(GUILD), false);
    assert.equal(await player.stop(GUILD), false);
  });
});

describe('MusicPlayer — không rời/vào kênh thoại liên tục', () => {
  it('bot đã ở đúng kênh và đang mở tiếng => dùng lại kết nối, KHÔNG join lại', async () => {
    const stay = fakeStay({ joinedChannelId: '999', muted: false });
    stay.state.connection = { state: { status: 'ready' }, subscribe: () => {}, destroy: () => {} };
    const player = makePlayer({ voiceStay: stay });

    await player.enqueue({
      guildId: GUILD,
      guild: { voiceAdapterCreator: () => {} },
      channelId: '999',
      url: 'https://tiktok.com/@a/video/1',
    });
    await new Promise((resolve) => setTimeout(resolve, 60));

    assert.equal(stay.calls.length, 0, 'không được gọi join() khi đã sẵn sàng');
    assert.ok(player.__fake.events.some((event) => event.type === 'start'));
  });

  it('đang tự-tắt-tiếng => chỉ join lại MỘT lần', async () => {
    const stay = fakeStay({ joinedChannelId: '999', muted: true });
    const player = makePlayer({ voiceStay: stay });

    await player.enqueue({
      guildId: GUILD,
      guild: { voiceAdapterCreator: () => {} },
      channelId: '999',
      url: 'https://tiktok.com/@a/video/1',
    });
    await player.enqueue({
      guildId: GUILD,
      guild: { voiceAdapterCreator: () => {} },
      channelId: '999',
      url: 'https://tiktok.com/@a/video/2',
    });
    await new Promise((resolve) => setTimeout(resolve, 120));

    assert.equal(stay.calls.length, 1, 'hai bài cũng chỉ vào lại một lần');
    assert.equal(stay.calls[0].options.selfMute, false);
  });

  it('hết nhạc vẫn KHÔNG rời kênh (giữ nguyên kết nối treo 24/7)', async () => {
    const stay = fakeStay({ joinedChannelId: '999', muted: true });
    const player = makePlayer({ voiceStay: stay });

    await player.enqueue({
      guildId: GUILD,
      guild: { voiceAdapterCreator: () => {} },
      channelId: '999',
      url: 'https://tiktok.com/@a/video/1',
    });
    await new Promise((resolve) => setTimeout(resolve, 100));

    assert.equal(stay.calls.length, 1, 'không join thêm khi hết nhạc');
    assert.ok(player.__fake.events.some((event) => event.type === 'queueEnd'));
  });
});

describe('MusicPlayer — tự tạm dừng khi phòng vắng (pause/resume)', () => {
  function pausablePlayer() {
    const calls = { paused: 0, unpaused: 0 };
    const voiceLib = fakeVoiceLib();
    voiceLib.createAudioPlayer = () => ({
      on: () => {},
      off: () => {},
      play: (resource) => voiceLib.played.push(resource),
      stop: () => {},
      pause() {
        calls.paused += 1;
        this.pausedState = true;
      },
      unpause() {
        calls.unpaused += 1;
        this.pausedState = false;
      },
    });
    const player = makePlayer({
      voiceLib,
      media: {
        fetchInfo: async () => ({ id: '1', title: 'Bài test', duration: 90, uploader: null, webpageUrl: 'x' }),
        resolveStreamSource: async () => ({
          streamUrl: 'https://cdn.tiktok.com/a.mp4',
          info: { id: '1', title: 'Bài test', duration: 90, uploader: null, webpageUrl: 'x' },
        }),
        openOpusStreamFromUrl: async () => ({
          stream: { fake: 'net-opus', destroy: () => {} },
          kill: () => {},
          fromNetwork: true,
        }),
      },
    });
    return { player, calls };
  }

  it('pause() rồi resume() gọi đúng lệnh của trình phát', async () => {
    const { player, calls } = pausablePlayer();
    await player.enqueue({
      guildId: GUILD,
      guild: { voiceAdapterCreator: () => {} },
      channelId: '999',
      url: 'https://tiktok.com/@a/video/1',
    });
    await new Promise((resolve) => setTimeout(resolve, 40));

    assert.equal(player.pause(GUILD), true);
    assert.equal(player.isPaused(GUILD), true);
    assert.equal(calls.paused, 1);

    assert.equal(player.pause(GUILD), false, 'đang dừng rồi thì thôi');
    assert.equal(calls.paused, 1);

    assert.equal(player.resume(GUILD), true);
    assert.equal(player.isPaused(GUILD), false);
    assert.equal(calls.unpaused, 1);
    assert.equal(player.resume(GUILD), false, 'đang chạy rồi thì thôi');
  });

  it('playbackState() cho biết có bài, đang tạm dừng hay không, vị trí bao nhiêu', async () => {
    const { player } = pausablePlayer();
    assert.equal(player.playbackState(GUILD), null, 'chưa có bài thì null');

    await player.enqueue({
      guildId: GUILD,
      guild: { voiceAdapterCreator: () => {} },
      channelId: '999',
      url: 'https://tiktok.com/@a/video/1',
    });
    await new Promise((resolve) => setTimeout(resolve, 40));

    const playing = player.playbackState(GUILD);
    assert.equal(playing.paused, false);
    assert.equal(typeof playing.position, 'number');

    player.pause(GUILD);
    assert.equal(player.playbackState(GUILD).paused, true, 'dùng để phát hiện trình phát đứng im');
  });

  it('tự tạm dừng KHÔNG gửi thông báo nào ra kênh chat', async () => {
    const { player } = pausablePlayer();
    await player.enqueue({
      guildId: GUILD,
      guild: { voiceAdapterCreator: () => {} },
      channelId: '999',
      textChannelId: '777',
      url: 'https://tiktok.com/@a/video/1',
    });
    await new Promise((resolve) => setTimeout(resolve, 40));
    const before = player.__fake.events.length;

    player.pause(GUILD);
    player.resume(GUILD);
    await new Promise((resolve) => setTimeout(resolve, 30));

    assert.equal(player.__fake.events.length, before, 'không có sự kiện/thông báo mới');
  });
});

describe('MusicPlayer — hàng đợi không được "dính" cờ tạm dừng (lỗi mất tiếng bài 2)', () => {
  /** Trình phát giả: KHÔNG tự kết thúc bài, để test tự bắn sự kiện 'idle'. */
  function stickyPlayer() {
    const played = [];
    const lib = fakeVoiceLib();
    const connection = lib.connection;
    lib.createAudioPlayer = () => {
      const player = {
        handlers: {},
        paused: false,
        on(event, handler) {
          (this.handlers[event] ??= []).push(handler);
        },
        off(event, handler) {
          this.handlers[event] = (this.handlers[event] ?? []).filter((item) => item !== handler);
        },
        play(resource) {
          played.push(resource);
          this.paused = false;
        },
        stop() {
          // bài bị bỏ: báo hết để hàng đợi chạy tiếp
          setImmediate(() => (this.handlers.idle ?? []).forEach((handler) => handler()));
        },
        pause() {
          this.paused = true;
        },
        unpause() {
          this.paused = false;
        },
        state: { playbackDuration: 0, status: 'playing' },
      };
      lib.player = player;
      return player;
    };
    const player = makePlayer({
      voiceLib: lib,
      media: {
        fetchInfo: async () => ({ id: '1', title: 'Bài test', duration: 90, uploader: null, webpageUrl: 'x' }),
        resolveStreamSource: async () => ({
          streamUrl: 'https://cdn.tiktok.com/a.mp4',
          info: { id: '1', title: 'Bài test', duration: 90, uploader: null, webpageUrl: 'x' },
        }),
        openOpusStreamFromUrl: async () => ({
          stream: { fake: 'net-opus', destroy: () => {} },
          kill: () => {},
          fromNetwork: true,
        }),
      },
    });
    void connection;
    return { player, played, lib };
  }

  const enqueue = (player, url) =>
    player.enqueue({
      guildId: GUILD,
      guild: { voiceAdapterCreator: () => {} },
      channelId: '999',
      url,
    });

  const tick = (ms = 60) => new Promise((resolve) => setTimeout(resolve, ms));

  it('bài kế tiếp phát THẬT dù bài trước đã bị tạm dừng (không im tiếng dây chuyền)', async () => {
    const { player, played, lib } = stickyPlayer();
    await enqueue(player, 'https://tiktok.com/@a/video/1');
    await tick();
    assert.equal(played.length, 1, 'bài 1 phải phát');
    assert.equal(player.pause(GUILD), true, 'giả lập tạm dừng (kể cả tạm dừng oan do phòng vắng)');
    assert.equal(player.isPaused(GUILD), true);

    await enqueue(player, 'https://tiktok.com/@a/video/2');
    assert.equal(player.pause(GUILD), false, 'đang dừng rồi thì không pause lần nữa');

    // Bài 1 hết (hoặc bị bỏ) => hàng đợi sang bài 2
    lib.player.handlers.idle.forEach((handler) => handler());
    await tick(120);

    assert.equal(played.length, 2, 'bài 2 phải được phát');
    assert.equal(lib.player.paused, false, 'bài 2 KHÔNG được ở trạng thái tạm dừng');
    assert.equal(player.isPaused(GUILD), false, 'cờ tạm dừng phải được xoá khi sang bài mới');
  });

  it('bỏ bài (skip) khi đang tạm dừng thì cờ tạm dừng được xoá luôn', async () => {
    const { player } = stickyPlayer();
    await enqueue(player, 'https://tiktok.com/@a/video/1');
    await tick();
    player.pause(GUILD);
    assert.equal(player.isPaused(GUILD), true);

    assert.equal(player.skip(GUILD), true);
    assert.equal(player.isPaused(GUILD), false, 'sau khi bỏ bài, bài sau phải phát bình thường');
  });
});

describe('MusicPlayer — tự sang bài kế tiếp (không phải bấm Tạm dừng)', () => {
  /**
   * Trình phát giả "im lặng": KHÔNG bao giờ tự bắn sự kiện 'idle' — đúng như Discord lúc
   * luồng mạng đứt lặng lẽ. Test tự đổi `state` để mô phỏng bài đã hết.
   */
  function silentPlayer({ pollMs = 10, duration = 60 } = {}) {
    const played = [];
    const lib = fakeVoiceLib();
    lib.createAudioPlayer = () => {
      const player = {
        state: { status: 'playing', playbackDuration: 0 },
        on() {},
        off() {},
        play(resource) {
          played.push(resource);
          this.state = { status: 'playing', playbackDuration: 0 };
        },
        stop() {
          this.state.status = 'idle';
        },
        pause() {
          this.state.status = 'paused';
        },
        unpause() {
          this.state.status = 'playing';
        },
      };
      lib.player = player;
      return player;
    };
    const info = { id: '1', title: 'Bài test', duration, uploader: null, webpageUrl: 'x' };
    const player = makePlayer({
      config: { musicAdvancePollMs: pollMs },
      voiceLib: lib,
      media: {
        fetchInfo: async () => info,
        resolveStreamSource: async () => ({ streamUrl: 'https://cdn.tiktok.com/a.mp4', info }),
        openOpusStreamFromUrl: async () => ({
          stream: { fake: 'net-opus', destroy: () => {} },
          kill: () => {},
          fromNetwork: true,
        }),
      },
    });
    return { player, played, lib };
  }

  const enqueue = (player, url) =>
    player.enqueue({
      guildId: GUILD,
      guild: { voiceAdapterCreator: () => {} },
      channelId: '999',
      url,
    });
  const tick = (ms = 120) => new Promise((resolve) => setTimeout(resolve, ms));

  it('Discord im lặng (không có sự kiện idle) nhưng player báo idle => vẫn sang bài kế', async () => {
    const { player, played, lib } = silentPlayer();
    await enqueue(player, 'https://tiktok.com/@a/video/1');
    await enqueue(player, 'https://tiktok.com/@a/video/2');
    await tick(80);
    assert.equal(played.length, 1, 'bài 1 đang phát, bài 2 xếp hàng');

    lib.player.state.status = 'idle'; // bài 1 hết, KHÔNG có sự kiện nào được bắn
    await tick(150);
    assert.equal(played.length, 2, 'bài 2 phải tự phát, không cần bấm Tạm dừng/Chạy tiếp');
  });

  it('player báo đã phát đủ số giây của bài => cũng tự sang bài kế', async () => {
    const { player, played, lib } = silentPlayer({ duration: 60 });
    await enqueue(player, 'https://tiktok.com/@a/video/1');
    await enqueue(player, 'https://tiktok.com/@a/video/2');
    await tick(80);

    lib.player.state.playbackDuration = 61_000; // 61 giây ≥ 60 giây của bài
    await tick(150);
    assert.equal(played.length, 2);
  });

  it('bài được thêm ĐÚNG lúc bot vừa báo hết hàng đợi vẫn phát (không bị mất)', async () => {
    const played = [];
    const lib = fakeVoiceLib();
    const playerState = { status: 'playing', playbackDuration: 0 };
    lib.createAudioPlayer = () => ({
      state: playerState,
      on() {},
      off() {},
      play(resource) {
        played.push(resource);
        playerState.status = 'playing';
        playerState.playbackDuration = 0;
      },
      stop() {},
      pause() {},
      unpause() {},
    });
    const info = { id: '1', title: 'Bài test', duration: 300, uploader: null, webpageUrl: 'x' };
    const player = makePlayer({
      config: { musicAdvancePollMs: 10 },
      voiceLib: lib,
      media: {
        fetchInfo: async () => info,
        resolveStreamSource: async () => ({ streamUrl: 'https://cdn.tiktok.com/a.mp4', info }),
        openOpusStreamFromUrl: async () => ({
          stream: { fake: 'net-opus', destroy: () => {} },
          kill: () => {},
          fromNetwork: true,
        }),
      },
    });

    // Thêm bài ngay trong lúc bot đang báo "hết hàng đợi" — khe thời gian từng làm mất bài.
    let added = false;
    player.notify = (type, payload) => {
      if (type === 'queueEnd' && !added) {
        added = true;
        void player.enqueue({
          guildId: GUILD,
          guild: { voiceAdapterCreator: () => {} },
          channelId: '999',
          url: 'https://tiktok.com/@a/video/late',
        });
      }
      void payload;
    };

    await enqueue(player, 'https://tiktok.com/@a/video/1');
    await tick(80);
    // bài 1 "hết" (đổi trạng thái trình phát, không bắn sự kiện nào)
    playerState.status = 'idle';
    await tick(400);

    assert.equal(added, true, 'phải có lúc bot báo hết hàng đợi');
    assert.equal(played.length, 2, 'bài thêm vào phút chót vẫn phải được phát');
  });
});

describe('MusicPlayer — luồng nguồn đứt giữa bài thì NỐI LẠI từ chỗ đang phát', () => {
  /**
   * Đúng lỗi sếp báo qua log: "đang phát trực tiếp … (59:23)" rồi 61 giây sau bot báo
   * "đã phát hết hàng đợi" — nguồn (TikTok) cắt luồng sau ~1 phút, bot tưởng hết bài.
   */
  function cutPlayer({ duration = 600 } = {}) {
    const played = [];
    const starts = [];
    const events = [];
    const downloads = [];
    const lib = fakeVoiceLib();
    const playerState = { status: 'playing', playbackDuration: 0 };
    lib.createAudioPlayer = () => ({
      state: playerState,
      on() {},
      off() {},
      play(resource) {
        played.push(resource);
        playerState.status = 'playing';
        playerState.playbackDuration = 0;
      },
      stop() {
        playerState.status = 'idle';
      },
      pause() {
        playerState.status = 'paused';
      },
      unpause() {
        playerState.status = 'playing';
      },
    });
    const info = { id: '1', title: 'Nhạc Miền Tây Remix', duration, uploader: null, webpageUrl: 'x' };
    const player = makePlayer({
      config: { musicAdvancePollMs: 10 },
      voiceLib: lib,
      media: {
        fetchInfo: async () => info,
        resolveStreamSource: async () => ({ streamUrl: 'https://cdn.tiktok.com/a.mp4', info }),
        openOpusStreamFromUrl: async (_ffmpeg, _url, options = {}) => {
          starts.push(Number(options.startSeconds) || 0);
          return { stream: { fake: 'net-opus', destroy: () => {} }, kill: () => {}, fromNetwork: true };
        },
        downloadAudio: async (_ytdlp, url) => {
          downloads.push(url);
          return '/tmp/fake-downloaded.mp4';
        },
        openOpusStream: (_ffmpeg, input, options = {}) => {
          starts.push(Number(options.startSeconds) || 0);
          return { stream: { fake: 'disk-opus', destroy: () => {} }, kill: () => {} };
        },
      },
    });
    player.notify = (type) => events.push(type);
    return { player, played, starts, events, playerState, downloads };
  }

  const enqueue = (player) =>
    player.enqueue({
      guildId: GUILD,
      guild: { voiceAdapterCreator: () => {} },
      channelId: '999',
      url: 'https://tiktok.com/@a/video/1',
    });
  const tick = (ms = 150) => new Promise((resolve) => setTimeout(resolve, ms));

  it('nguồn cắt luồng ở giây 60 của bài 10 phút => tự nối lại từ giây 60, KHÔNG báo hết hàng đợi', async () => {
    const { player, played, starts, events, playerState } = cutPlayer({ duration: 600 });
    await enqueue(player);
    await tick(120);
    assert.deepEqual(starts, [0], 'lần đầu phát từ đầu');
    assert.equal(played.length, 1);

    // "Đứt" ở giây 60: player về idle, số giây đã phát dừng ở 60.
    playerState.playbackDuration = 60_000;
    playerState.status = 'idle';
    await tick(200);

    assert.equal(played.length, 2, 'phải nối lại luồng, không coi là hết bài');
    assert.deepEqual(starts, [0, 60], 'nối lại ĐÚNG chỗ đang phát (giây 60)');
    assert.ok(!events.includes('queueEnd'), 'không được báo hết hàng đợi');
  });

  it('đứt liên tục: nối lại vài lần rồi chuyển sang tải file, cuối cùng bỏ bài (không treo vô hạn)', async () => {
    const { player, played, events, playerState, downloads } = cutPlayer({ duration: 600 });
    await enqueue(player);
    await tick(120);

    for (let i = 0; i < 8; i += 1) {
      playerState.playbackDuration = 60_000 + i * 1000;
      playerState.status = 'idle';
      await tick(120);
    }

    assert.ok(played.length <= 8, `số lần phát phải có hạn (thực tế ${played.length})`);
    assert.ok(downloads.length >= 1, 'nguồn chập chờn => phải chuyển sang TẢI FILE để phát cho chắc');
    assert.ok(events.includes('queueEnd'), 'sau khi hết lượt nối lại thì mới coi như hết');
  });
});

describe('MusicPlayer — phát trực tiếp (không tải file)', () => {
  function streamingPlayer({ duration = 90, config = {}, calls = {}, streamThrows = false } = {}) {
    const voiceLib = fakeVoiceLib();
    // trình phát "chạy mãi" (không tự kết thúc) để còn kiểm tra tua / hàng đợi
    voiceLib.createAudioPlayer = () => ({
      on: () => {},
      off: () => {},
      play: (resource) => voiceLib.played.push(resource),
      stop: () => {},
      pause: () => {},
      unpause: () => {},
    });
    const player = makePlayer({
      voiceLib,
      config,
      media: {
        fetchInfo: async () => {
          calls.info = (calls.info ?? 0) + 1;
          return { id: '1', title: 'Bài ngắn', duration, uploader: null, webpageUrl: 'x' };
        },
        // 1 lần gọi lo yt-dlp: vừa có thông tin bài, vừa có link CDN
        resolveStreamSource: async () => {
          calls.resolve = (calls.resolve ?? 0) + 1;
          return {
            streamUrl: 'https://cdn.tiktok.com/a.mp4',
            info: { id: '1', title: 'Bài ngắn', duration, uploader: null, webpageUrl: 'x' },
          };
        },
        resolveStreamUrl: async () => {
          calls.resolveUrl = (calls.resolveUrl ?? 0) + 1;
          return 'https://cdn.tiktok.com/a.mp4';
        },
        openOpusStreamFromUrl: async (ffmpeg, url, options = {}) => {
          if (streamThrows) throw new Error('TikTok CDN trả về HTTP 403.');
          calls.opened = (calls.opened ?? 0) + 1;
          calls.lastStart = options.startSeconds ?? 0;
          calls.lastUrl = url;
          return { stream: { fake: 'net-opus', destroy: () => {} }, kill: () => {}, fromNetwork: true };
        },
        downloadAudio: async () => {
          calls.download = (calls.download ?? 0) + 1;
          return '/tmp/x.mp4';
        },
      },
    });
    return player;
  }

  it('bài ngắn: phát trực tiếp, KHÔNG tải file', async () => {
    const calls = {};
    const player = streamingPlayer({ calls });
    await player.enqueue({
      guildId: GUILD,
      guild: { voiceAdapterCreator: () => {} },
      channelId: '1',
      url: 'https://tiktok.com/@a/video/1',
    });
    await new Promise((resolve) => setTimeout(resolve, 40));

    assert.equal(calls.resolve, 1, 'phải lấy link CDN');
    assert.equal(calls.info, undefined, 'KHÔNG dò TikTok lần hai chỉ để lấy thông tin bài');
    assert.equal(calls.opened, 1, 'phải mở luồng phát trực tiếp');
    assert.equal(calls.download, undefined, 'KHÔNG được tải file');
    assert.equal(player.__fake.voiceLib.played.at(-1).stream.fake, 'net-opus');
  });

  it('bài dài (58 phút) mặc định CŨNG phát trực tiếp — không chờ tải', async () => {
    const calls = {};
    const player = streamingPlayer({ duration: 58 * 60, calls });
    await player.enqueue({
      guildId: GUILD,
      guild: { voiceAdapterCreator: () => {} },
      channelId: '1',
      url: 'https://tiktok.com/@a/video/2',
    });
    await new Promise((resolve) => setTimeout(resolve, 40));

    assert.equal(calls.opened, 1, 'mặc định (120 phút) thì bài 58 phút vẫn phát trực tiếp');
    assert.equal(calls.download, undefined, 'không tải file');
  });

  it('hạ MUSIC_STREAM_MAX_MINUTES=15 => bài dài quay về tải file để tua mượt', async () => {
    const calls = {};
    const player = streamingPlayer({ duration: 58 * 60, config: { musicStreamMaxMinutes: 15 }, calls });
    await player.enqueue({
      guildId: GUILD,
      guild: { voiceAdapterCreator: () => {} },
      channelId: '1',
      url: 'https://tiktok.com/@a/video/2b',
    });
    await new Promise((resolve) => setTimeout(resolve, 40));

    assert.equal(calls.opened, undefined, 'vượt mức thì không mở luồng trực tiếp');
    assert.equal(calls.download, 1, 'phải tải file');
  });

  it('MUSIC_STREAM_MAX_MINUTES=0 => luôn tải file', async () => {
    const calls = {};
    const player = streamingPlayer({ duration: 30, config: { musicStreamMaxMinutes: 0 }, calls });
    await player.enqueue({
      guildId: GUILD,
      guild: { voiceAdapterCreator: () => {} },
      channelId: '1',
      url: 'https://tiktok.com/@a/video/3',
    });
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(calls.download, 1);
    assert.equal(calls.resolve, undefined, 'tắt phát trực tiếp thì không dò link CDN');
    assert.equal(calls.info, 1, 'chỉ dò thông tin bài như cũ');
  });

  it('phát trực tiếp lỗi (CDN chặn) => tự chuyển sang tải file', async () => {
    const calls = {};
    const player = streamingPlayer({ calls, streamThrows: true });
    await player.enqueue({
      guildId: GUILD,
      guild: { voiceAdapterCreator: () => {} },
      channelId: '1',
      url: 'https://tiktok.com/@a/video/4',
    });
    await new Promise((resolve) => setTimeout(resolve, 60));

    assert.equal(calls.download, 1, 'phải quay lại cách tải file');
  });

  it('tua khi đang phát trực tiếp: mở lại luồng từ mốc mới', async () => {
    const calls = {};
    const player = streamingPlayer({ duration: 300, calls });
    await player.enqueue({
      guildId: GUILD,
      guild: { voiceAdapterCreator: () => {} },
      channelId: '1',
      url: 'https://tiktok.com/@a/video/5',
    });
    await new Promise((resolve) => setTimeout(resolve, 40));

    const moved = await player.seek(GUILD, 60);
    assert.equal(moved, 60);
    assert.equal(calls.lastStart, 60, 'mở lại luồng với -ss 60');
    assert.equal(calls.lastUrl, 'https://cdn.tiktok.com/a.mp4');
  });
});

describe('MusicPlayer — tốc độ bắt nhạc', () => {
  it('phát ngay bằng luồng Opus, KHÔNG chờ chuyển mã cả bài', async () => {
    const calls = { transcode: 0, stream: 0, download: 0 };
    const player = makePlayer({
      media: {
        downloadAudio: async () => (calls.download++, '/tmp/dl.mp4'),
        transcodeToOgg: async () => (calls.transcode++, '/tmp/dl.ogg'),
        openOpusStream: () => {
          calls.stream++;
          return { stream: { fake: 'opus-stream', destroy: () => {} }, kill: () => {} };
        },
      },
    });

    await player.enqueue({
      guildId: GUILD,
      guild: { voiceAdapterCreator: () => {} },
      channelId: '1',
      url: 'https://tiktok.com/@a/video/1',
    });
    await new Promise((resolve) => setTimeout(resolve, 60));

    assert.equal(calls.download, 1);
    assert.equal(calls.stream, 1, 'phải mở luồng opus để phát ngay');
    assert.equal(calls.transcode, 0, 'không được chuyển mã cả bài trước khi phát');
    const played = player.__fake.voiceLib.played.at(-1);
    assert.equal(played.stream.fake, 'opus-stream');
    assert.equal(played.options.inputType, 'ogg/opus');
  });

  it('bài xong thì tắt luồng ffmpeg (không để tiến trình chạy hoang)', async () => {
    let killed = 0;
    const player = makePlayer({
      media: {
        openOpusStream: () => ({
          stream: { fake: 'opus-stream', destroy: () => {} },
          kill: () => (killed += 1),
        }),
      },
    });

    await player.enqueue({
      guildId: GUILD,
      guild: { voiceAdapterCreator: () => {} },
      channelId: '1',
      url: 'https://tiktok.com/@a/video/2',
    });
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.ok(killed >= 1, 'phải kill ffmpeg sau khi phát xong');
  });

  it('bấm bỏ bài (/nhac bo) thì luồng ffmpeg bị tắt ngay', async () => {
    let killed = 0;
    // trình phát "chạy mãi" để còn bấm bỏ bài (trình giả mặc định kết thúc ngay)
    const voiceLib = fakeVoiceLib();
    voiceLib.createAudioPlayer = () => ({ on: () => {}, off: () => {}, play: () => {}, stop: () => {} });
    const player = makePlayer({
      voiceLib,
      media: {
        openOpusStream: () => ({
          stream: { fake: 'opus-stream', destroy: () => {} },
          kill: () => (killed += 1),
        }),
      },
    });

    await player.enqueue({
      guildId: GUILD,
      guild: { voiceAdapterCreator: () => {} },
      channelId: '1',
      url: 'https://tiktok.com/@a/video/3',
    });
    // chờ vào tới lúc phát rồi mới bỏ bài
    await new Promise((resolve) => setTimeout(resolve, 30));
    const kBefore = killed;
    player.skip(GUILD);
    assert.ok(killed > kBefore, 'bỏ bài phải tắt tiến trình ffmpeg');
  });
});

describe('MusicPlayer — media thật (chống lỗi "is not a function")', () => {
  // Lỗi thật gặp trên bot: `this.media.searchSoundCloud is not a function` vì `this.media` chỉ chứa
  // danh sách hàm CHỌN LỌC, còn test thì tự tiêm media giả nên không phát hiện được.
  it('mọi media.<hàm> mà music.js gọi đều có thật trên module media.js', async () => {
    const { readFileSync } = await import('node:fs');
    const player = new MusicPlayer({});
    const source = readFileSync(new URL('../src/music.js', import.meta.url), 'utf8');
    const used = [...new Set([...source.matchAll(/this\.media\.([A-Za-z0-9_]+)/g)].map((m) => m[1]))];
    assert.ok(used.length > 10, 'phải quét được danh sách hàm đang dùng');
    for (const name of used) {
      assert.equal(
        typeof player.media[name],
        'function',
        `music.js gọi this.media.${name} nhưng chưa khai báo trong constructor — lúc chạy thật sẽ nổ`,
      );
    }
  });

  it('tạo player kiểu index.js thì có kho nhạc (library) để /luunhac dùng', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
    assert.match(src, /new MusicPlayer\(\{[\s\S]{0,600}?library: this\.musicLibrary/, 'index.js phải truyền `library:` chứ không phải `musicLibrary:`');
  });
});

describe('MusicPlayer — nhận nhiều nguồn nhạc', () => {
  function sourcesPlayer(mediaOverride = {}) {
    const calls = { enqueued: [] };
    const base = {
        spotifyTrackName: async (url) => {
          calls.spotifyUrl = url;
          return 'Chờ Đợi Có Đáng Sợ by Andiez';
        },
        searchSoundCloud: async (ytdlp, query) => {
          calls.query = query;
          return { url: 'https://soundcloud.com/a/cho-doi', title: 'Chờ Đợi Có Đáng Sợ' };
        },
        expandPlaylistUrls: async (ytdlp, url, { limit }) => {
          calls.expand = { url, limit };
          // chỉ link dạng /sets/ mới là danh sách nhiều bài
          return url.includes('/sets/') ? ['https://soundcloud.com/a/1', 'https://soundcloud.com/a/2'] : [url];
        },
        downloadDirectFile: async (url, options) => {
          calls.download = { url, outDir: options?.outDir };
          return { path: '/tmp/bai-hat.mp3', sizeBytes: 1024 };
        },
        probeDurationSeconds: async (ffmpeg, file) => {
          calls.probed = file;
          return 192;
        },
        searchYouTube: async (ytdlp, query) => {
          calls.youtubeQuery = query;
          return [{ url: 'https://www.youtube.com/watch?v=yt1', title: 'Chờ Đợi Có Đáng Sợ', duration: 210 }];
        },
    };
    const media = { ...base, ...mediaOverride };
    // Bot thật tìm bằng `searchSoundCloudCandidates`; test nào chỉ giả `searchSoundCloud` thì dựng
    // cầu nối để hành vi vẫn đúng như trước.
    if (!mediaOverride.spotifyTracks) {
      media.spotifyTracks = async (url) => {
        const title = await media.spotifyTrackName(url);
        return [{ title, artist: null, duration: 0, thumbnail: null }];
      };
    }
    if (!mediaOverride.searchSoundCloudCandidates) {
      media.searchSoundCloudCandidates = async (ytdlp, query, options) => {
        const single = await media.searchSoundCloud(ytdlp, query, options);
        return single ? [single] : [];
      };
    }
    const player = makePlayer({ media });
    return { player, calls };
  }

  it('gõ TÊN BÀI: tìm SoundCloud trước, thấy thì phát bản SoundCloud', async () => {
    const { player, calls } = sourcesPlayer();
    const inputs = await player.resolveInputs(parseMusicUrl('Chờ Đợi Có Đáng Sợ'));
    assert.equal(calls.query, 'Chờ Đợi Có Đáng Sợ');
    assert.equal(inputs[0].url, 'https://soundcloud.com/a/cho-doi');
    assert.equal(inputs[0].source, 'soundcloud');
    assert.equal(calls.youtubeQuery, undefined, 'SoundCloud có rồi thì khỏi gọi YouTube');
  });

  it('gõ TÊN BÀI: SoundCloud không có thì tìm tiếp YouTube (phát trực tiếp)', async () => {
    const { player, calls } = sourcesPlayer({ searchSoundCloud: async () => null, fetchInfo: async () => { throw new Error('x'); } });
    const inputs = await player.resolveInputs(parseMusicUrl('Chờ Đợi Có Đáng Sợ'));
    assert.equal(calls.youtubeQuery, 'Chờ Đợi Có Đáng Sợ');
    assert.equal(inputs[0].url, 'https://www.youtube.com/watch?v=yt1');
    assert.equal(inputs[0].source, 'youtube');
    assert.equal(inputs[0].kind, 'stream');
  });

  it('gõ TÊN BÀI: không nguồn nào có thì báo rõ tên đã tìm', async () => {
    const { player } = sourcesPlayer({
      searchSoundCloud: async () => null,
      fetchInfo: async () => { throw new Error('x'); },
      searchYouTube: async () => [],
    });
    await assert.rejects(
      player.resolveInputs(parseMusicUrl('Bài Không Tồn Tại')),
      /Không tìm thấy bài nào khớp "Bài Không Tồn Tại"/,
    );
  });

  it('link YouTube: giữ nguyên link, phát trực tiếp', async () => {
    const { player } = sourcesPlayer();
    const inputs = await player.resolveInputs(parseMusicUrl('https://youtu.be/abc'));
    assert.equal(inputs[0].url, 'https://youtu.be/abc');
    assert.equal(inputs[0].source, 'youtube');
    assert.equal(inputs[0].kind, 'stream');
  });

  it('link SoundCloud thường: trả về 1 bài, nguồn soundcloud', async () => {
    const { player } = sourcesPlayer();
    const inputs = await player.resolveInputs(parseMusicUrl('https://soundcloud.com/a/b'));
    assert.equal(inputs.length, 1);
    assert.equal(inputs[0].source, 'soundcloud');
    assert.match(inputs[0].url, /soundcloud\.com\/a\/b/);
  });

  it('link Spotify: lấy tên bài rồi tìm bản trên SoundCloud', async () => {
    const { player, calls } = sourcesPlayer();
    const inputs = await player.resolveInputs(parseMusicUrl('https://open.spotify.com/track/abc'));
    assert.equal(calls.spotifyUrl, 'https://open.spotify.com/track/abc');
    assert.equal(calls.query, 'Chờ Đợi Có Đáng Sợ by Andiez');
    assert.equal(inputs[0].url, 'https://soundcloud.com/a/cho-doi');
    assert.equal(inputs[0].source, 'soundcloud');
    assert.ok(player.logger.lines.some((line) => line.includes('Spotify') && line.includes('SoundCloud')));
  });

  it('Spotify mà SoundCloud không có bài đó thì báo lỗi dễ hiểu', async () => {
    const { player } = sourcesPlayer({ searchSoundCloud: async () => null });
    await assert.rejects(
      player.resolveInputs(parseMusicUrl('https://open.spotify.com/track/abc')),
      /không tìm được bản này trên SoundCloud/i,
    );
  });

  it('Spotify: bản SoundCloud đầu bị DRM thì tự thử bản kế tiếp', async () => {
    const tried = [];
    const { player } = sourcesPlayer({
      searchSoundCloudCandidates: async () => [
        { url: 'https://soundcloud.com/a/drm', title: 'Chờ Đợi Có Đáng Sợ', duration: 200 },
        { url: 'https://soundcloud.com/a/ok', title: 'Chờ Đợi Có Đáng Sợ (bản gốc)', duration: 210 },
      ],
      fetchInfo: async (ytdlp, url) => {
        tried.push(url);
        if (url.includes('drm')) throw new Error('This video is DRM protected');
        return { id: 'x', title: 'Chờ Đợi Có Đáng Sợ (bản gốc)', duration: 210, uploader: null, webpageUrl: url };
      },
    });

    const inputs = await player.resolveInputs(parseMusicUrl('https://open.spotify.com/track/abc'));

    assert.deepEqual(tried, ['https://soundcloud.com/a/drm', 'https://soundcloud.com/a/ok'], 'phải thử lần lượt');
    assert.equal(inputs[0].url, 'https://soundcloud.com/a/ok', 'phát bản không DRM');
    assert.equal(inputs[0].source, 'soundcloud');
    assert.ok(
      player.logger.lines.some((line) => line.includes('DRM')),
      'phải ghi log vì sao bỏ bản đó',
    );
  });

  it('Spotify: mọi bản tìm được đều hỏng thì báo lỗi rõ', async () => {
    const { player } = sourcesPlayer({
      searchSoundCloudCandidates: async () => [
        { url: 'https://soundcloud.com/a/1', title: 'X', duration: 200 },
      ],
      fetchInfo: async () => {
        throw new Error('This video is DRM protected');
      },
    });
    await assert.rejects(
      player.resolveInputs(parseMusicUrl('https://open.spotify.com/track/abc')),
      /đều không phát được/i,
    );
  });

  it('link set SoundCloud: mở thành nhiều bài để xếp hàng loạt', async () => {
    const { player, calls } = sourcesPlayer();
    const inputs = await player.resolveInputs(parseMusicUrl('https://soundcloud.com/a/sets/x'));
    assert.equal(inputs.length, 2);
    assert.equal(calls.expand.limit, 25, 'tối đa 25 bài mỗi lần');
  });

  it('link .mp3 trực tiếp: tải về máy rồi phát file (không cần yt-dlp)', async () => {
    const { player, calls } = sourcesPlayer();
    const inputs = await player.resolveInputs(parseMusicUrl('https://cdn.example.com/Bai%20Hat.mp3'));
    assert.equal(calls.download.url, 'https://cdn.example.com/Bai%20Hat.mp3');
    assert.equal(inputs[0].localFile, '/tmp/bai-hat.mp3');
    assert.equal(inputs[0].duration, 192);
    assert.equal(inputs[0].source, 'file');
  });

  it('file đính kèm: tải về, đọc thời lượng, xếp vào hàng đợi', async () => {
    const { player, calls } = sourcesPlayer();
    const result = await player.enqueueAttachment({
      attachment: { url: 'https://cdn.discordapp.com/x/bai.mp3', name: 'Bai Hat.mp3', size: 2048 },
      guildId: GUILD,
      guild: { voiceAdapterCreator: () => {} },
      channelId: '1',
    });
    assert.equal(calls.download.url, 'https://cdn.discordapp.com/x/bai.mp3');
    assert.equal(calls.probed, '/tmp/bai-hat.mp3');
    assert.equal(result.track.title, 'Bai Hat', 'bỏ đuôi .mp3 khỏi tên');
    assert.equal(result.track.localRaw, true, 'đánh dấu là file thô cần chuyển mã');
    assert.equal(result.track.duration, 192);
    assert.deepEqual(result.track.files, ['/tmp/bai-hat.mp3'], 'file tạm phải được dọn sau khi phát');
  });

  it('file đính kèm quá 25 MB thì từ chối', async () => {
    const { player } = sourcesPlayer();
    await assert.rejects(
      player.enqueueAttachment({
        attachment: { url: 'https://x/y.mp3', name: 'to.mp3', size: 30 * 1024 * 1024 },
        guildId: GUILD,
        guild: {},
        channelId: '1',
      }),
      /tối đa 25 MB/,
    );
  });
});

describe('MusicPlayer — thanh tiến trình chạy đúng theo thời lượng bài', () => {
  function timedPlayer({ duration = 200 } = {}) {
    const voiceLib = fakeVoiceLib();
    const audio = {
      on: () => {},
      off: () => {},
      play: () => {},
      stop: () => {},
      pause() {},
      unpause() {},
      state: { status: 'playing', playbackDuration: 0 },
    };
    voiceLib.createAudioPlayer = () => audio;
    const player = makePlayer({
      voiceLib,
      media: {
        fetchInfo: async () => ({ id: '1', title: 'Bài test', duration, uploader: null, webpageUrl: 'x' }),
        openOpusStream: () => ({ stream: { fake: 'opus', destroy: () => {} }, kill: () => {} }),
      },
    });
    return { player, audio };
  }

  async function start(player) {
    await player.enqueue({
      guildId: GUILD,
      guild: { voiceAdapterCreator: () => {} },
      channelId: '1',
      url: 'https://tiktok.com/@a/video/9',
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
  }

  it('bài 200 giây: 0s → 0%, 50s → 25%, 150s → 75%, hết bài → 100%', async () => {
    const { player, audio } = timedPlayer({ duration: 200 });
    await start(player);

    const ratioAt = (playedSeconds) => {
      audio.state.playbackDuration = playedSeconds * 1000;
      return player.position(GUILD) / 200;
    };

    assert.ok(ratioAt(0) < 0.001, 'lúc bắt đầu thanh gần như rỗng');
    assert.ok(Math.abs(ratioAt(50) - 0.25) < 0.001, '50 giây = 1/4 bài');
    assert.ok(Math.abs(ratioAt(150) - 0.75) < 0.001, '150 giây = 3/4 bài');
    assert.ok(Math.abs(ratioAt(200) - 1) < 0.001, 'hết bài = 100%');
  });

  it('âm thanh báo chậm hơn đồng hồ thì thanh theo âm thanh (không chạy vượt bài)', async () => {
    const { player, audio } = timedPlayer({ duration: 200 });
    await start(player);
    audio.state.playbackDuration = 12000; // máy đã phát 12 giây
    const position = player.position(GUILD);
    assert.ok(Math.abs(position - 12) < 1.5, `phải theo âm thanh (~12s), nhận ${position}`);
  });

  it('audio dài hơn metadata vài giây thì tự nới thời lượng (thanh không kịch trần giữa bài)', async () => {
    const { player, audio } = timedPlayer({ duration: 200 });
    await start(player);
    audio.state.playbackDuration = 205000; // thật ra bài dài 205 giây
    const position = player.position(GUILD);
    assert.ok(Math.abs(position - 205) < 0.5, `phải báo đúng 205s, nhận ${position}`);
    assert.equal(player.status(GUILD).current.duration, 205, 'thời lượng trên thẻ được chỉnh theo thật');
  });

  it('không bao giờ vượt quá thời lượng bài', async () => {
    const { player, audio } = timedPlayer({ duration: 60 });
    await start(player);
    audio.state.playbackDuration = 999000; // báo sai/ảo
    assert.ok(player.position(GUILD) <= 60, 'kẹp ở 100% thay vì vượt');
  });
});

describe('MusicPlayer — tua bài (thanh tiến trình)', () => {
  it('không có bài nào thì seek trả về null', async () => {
    const player = makePlayer();
    assert.equal(await player.seek(GUILD, 30), null);
    assert.equal(player.position(GUILD), 0);
  });

  it('seek mở lại luồng ffmpeg từ đúng vị trí mới', async () => {
    const opened = [];
    const voiceLib = fakeVoiceLib();
    voiceLib.createAudioPlayer = () => ({
      on: () => {},
      off: () => {},
      play: () => {},
      stop: () => {},
      pause() {},
      unpause() {},
    });
    const player = makePlayer({
      voiceLib,
      media: {
        fetchInfo: async () => ({ id: '1', title: 'Bài test', duration: 300, uploader: null, webpageUrl: 'x' }),
        openOpusStream: (ffmpeg, file, options = {}) => {
          opened.push({ file, startSeconds: options.startSeconds ?? 0 });
          return { stream: { fake: 'opus', destroy: () => {} }, kill: () => {} };
        },
      },
    });

    await player.enqueue({
      guildId: GUILD,
      guild: { voiceAdapterCreator: () => {} },
      channelId: '1',
      url: 'https://tiktok.com/@a/video/7',
    });
    await new Promise((resolve) => setTimeout(resolve, 30));

    assert.equal(opened.at(-1).startSeconds, 0, 'lần đầu phát từ đầu');

    const moved = await player.seek(GUILD, 75);
    assert.equal(moved, 75);
    assert.equal(opened.at(-1).startSeconds, 75, 'lần sau mở luồng từ 1:15');
    assert.ok(player.position(GUILD) >= 74, 'vị trí báo về đúng chỗ vừa tua');
    // bài vẫn là bài đó, hàng đợi không bị nhảy sang bài khác
    assert.equal(player.status(GUILD).current.title, 'Bài test');
  });

  it('vị trí lấy theo âm thanh ĐÃ PHÁT (playbackDuration), không phải đồng hồ', async () => {
    const voiceLib = fakeVoiceLib();
    voiceLib.createAudioPlayer = () => ({
      on: () => {},
      off: () => {},
      play: () => {},
      stop: () => {},
      pause() {},
      unpause() {},
      // thư viện voice báo đã phát 42,5 giây
      state: { status: 'playing', playbackDuration: 42500 },
    });
    const player = makePlayer({
      voiceLib,
      media: {
        fetchInfo: async () => ({ id: '1', title: 'Bài test', duration: 300, uploader: null, webpageUrl: 'x' }),
        openOpusStream: () => ({ stream: { fake: 'opus', destroy: () => {} }, kill: () => {} }),
      },
    });

    await player.enqueue({
      guildId: GUILD,
      guild: { voiceAdapterCreator: () => {} },
      channelId: '1',
      url: 'https://tiktok.com/@a/video/8',
    });
    await new Promise((resolve) => setTimeout(resolve, 30));

    const position = player.position(GUILD);
    assert.ok(
      Math.abs(position - 42.5) < 2,
      `vị trí phải theo âm thanh thật (~42,5s), nhận được ${position}`,
    );
  });

  it('tua quá thời lượng thì kẹp lại trước điểm kết thúc', async () => {
    const voiceLib = fakeVoiceLib();
    voiceLib.createAudioPlayer = () => ({ on: () => {}, off: () => {}, play: () => {}, stop: () => {}, pause: () => {}, unpause: () => {} });
    const player = makePlayer({
      voiceLib,
      media: {
        fetchInfo: async () => ({ id: '1', title: 'Ngắn', duration: 100, uploader: null, webpageUrl: 'x' }),
        openOpusStream: () => ({ stream: { fake: 'opus', destroy: () => {} }, kill: () => {} }),
      },
    });
    await player.enqueue({
      guildId: GUILD,
      guild: { voiceAdapterCreator: () => {} },
      channelId: '1',
      url: 'https://tiktok.com/@a/video/8',
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    const moved = await player.seek(GUILD, 9999);
    assert.equal(moved, 98, 'giữ lại 2 giây cuối');
  });
});

describe('MusicPlayer — tạm dừng / tiếp tục', () => {
  it('không có bài nào đang phát thì không làm gì', () => {
    const player = makePlayer();
    assert.equal(player.togglePause(GUILD), null);
    assert.equal(player.isPaused(GUILD), false);
  });

  it('bấm một lần thì dừng, bấm lần nữa thì phát tiếp', async () => {
    // trình phát "chạy mãi" để còn tạm dừng được
    const voiceLib = fakeVoiceLib();
    voiceLib.createAudioPlayer = () => ({
      on: () => {},
      off: () => {},
      play: () => {},
      stop: () => {},
      pause() {
        this.paused = true;
      },
      unpause() {
        this.paused = false;
      },
    });
    const player = makePlayer({ voiceLib });

    await player.enqueue({
      guildId: GUILD,
      guild: { voiceAdapterCreator: () => {} },
      channelId: '1',
      url: 'https://tiktok.com/@a/video/9',
    });
    await new Promise((resolve) => setTimeout(resolve, 30));

    assert.equal(player.togglePause(GUILD), 'paused');
    assert.equal(player.isPaused(GUILD), true);
    assert.equal(player.togglePause(GUILD), 'resumed');
    assert.equal(player.isPaused(GUILD), false);
  });
});

describe('MusicPlayer — kho nhạc đã lưu', () => {
  it('phát bài đã lưu thì không tải lại từ TikTok', async () => {
    const calls = { fetch: 0, download: 0, transcode: 0 };
    const savedItem = { id: 'abc123', title: 'Bài cũ', duration: 120, uploader: null, sourceUrl: null };
    const library = { filePath: () => '/data/music-library/bai-cu.ogg' };
    const player = makePlayer({
      library,
      media: {
        fetchInfo: async () => (calls.fetch++, {}),
        downloadAudio: async () => (calls.download++, '/tmp/x.mp4'),
        transcodeToOgg: async () => (calls.transcode++, '/tmp/x.ogg'),
      },
    });

    await player.enqueue({
      guildId: GUILD,
      guild: { voiceAdapterCreator: () => {} },
      channelId: '1',
      savedItem,
    });
    await new Promise((resolve) => setTimeout(resolve, 60));

    assert.deepEqual(calls, { fetch: 0, download: 0, transcode: 0 }, 'không được tải lại');
    assert.ok(player.__fake.events.some((event) => event.type === 'start'));
  });

  it('saveToLibrary: tải, chuyển Opus rồi lưu vào kho', async () => {
    const saved = [];
    const library = {
      save: async (input) => {
        saved.push(input);
        return { id: 'm1', title: input.title, sizeBytes: 1024, ...input };
      },
      filePath: () => '/tmp/x.ogg',
    };
    const player = makePlayer({
      library,
      media: {
        fetchInfo: async () => ({ id: '1', title: 'Ca khúc', duration: 90, uploader: 'ai đó', webpageUrl: 'x' }),
        downloadAudio: async () => '/tmp/dl.mp4',
        transcodeToOgg: async () => '/tmp/dl.ogg',
      },
    });

    const item = await player.saveToLibrary({ url: 'https://tiktok.com/@a/video/1', savedBy: 'u1' });
    assert.equal(item.id, 'm1');
    assert.equal(saved.length, 1);
    assert.equal(saved[0].title, 'Ca khúc');
    assert.equal(saved[0].duration, 90);
    assert.equal(saved[0].savedBy, 'u1');
  });

  it('saveToLibrary từ chối link mạng nội bộ và video quá dài', async () => {
    const library = { save: async () => ({}), filePath: () => '/tmp/x.ogg' };
    const player = makePlayer({ library });
    await assert.rejects(player.saveToLibrary({ url: 'http://192.168.1.5/a.mp3' }), /mạng nội bộ/);

    const longPlayer = makePlayer({
      library,
      media: {
        fetchInfo: async () => ({ id: '1', title: 'Dài', duration: 99999, uploader: null, webpageUrl: 'x' }),
      },
    });
    await assert.rejects(
      longPlayer.saveToLibrary({ url: 'https://tiktok.com/@a/video/1' }),
      /vượt giới hạn/,
    );
  });
});
