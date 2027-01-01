import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { ConfigError, fromEnv, loadDotenv, loadTokenFile, redactConfig } from '../src/config.js';

const TOKEN = 'a'.repeat(70);

describe('fromEnv — tự xoá thẻ nhạc', () => {
  it('mặc định: có tự xoá, chờ 10 giây khi hết hàng đợi', () => {
    const config = fromEnv({ DISCORD_TOKEN: TOKEN });
    assert.equal(config.musicCardAutoDelete, true);
    assert.equal(config.musicCardDeleteDelaySeconds, 10);
    assert.equal(config.musicNowPlayingRefreshSeconds, 3); // thanh tiến trình nhích mỗi 3 giây (sát giờ thật)
    assert.equal(config.musicMaxMinutes, 0, 'mặc định không giới hạn độ dài bài');
    assert.equal(config.musicAutoPauseAlone, true, 'mặc định tự tạm dừng khi phòng vắng');
  });

  it('tắt được bằng MUSIC_CARD_AUTO_DELETE=false', () => {
    const config = fromEnv({ DISCORD_TOKEN: TOKEN, MUSIC_CARD_AUTO_DELETE: 'false' });
    assert.equal(config.musicCardAutoDelete, false);
  });

  it('đổi được số giây chờ (0 = xoá ngay)', () => {
    const config = fromEnv({ DISCORD_TOKEN: TOKEN, MUSIC_CARD_DELETE_DELAY: '0' });
    assert.equal(config.musicCardDeleteDelaySeconds, 0);
  });
});

describe('fromEnv', () => {
  it('cấu hình tối thiểu', () => {
    const config = fromEnv({ DISCORD_TOKEN: TOKEN });
    assert.equal(config.guildId, null);
    assert.equal(config.mentionTrigger, 'bot');
    assert.equal(config.cooldownSeconds, 8);
    assert.equal(config.githubEnrich, false);
  });

  it('thiếu token thì báo lỗi rõ ràng', () => {
    assert.throws(() => fromEnv({}), ConfigError);
  });

  it('cho phép thiếu token khi requireToken=false', () => {
    assert.equal(fromEnv({}, { requireToken: false }).token, '');
  });

  for (const value of ['true', '1', 'yes', 'ON']) {
    it(`nhận boolean true: ${value}`, () => {
      assert.equal(fromEnv({ DISCORD_TOKEN: TOKEN, EPHEMERAL: value }).ephemeral, true);
    });
  }

  for (const value of ['false', '0', 'no', 'OFF']) {
    it(`nhận boolean false: ${value}`, () => {
      assert.equal(fromEnv({ DISCORD_TOKEN: TOKEN, EPHEMERAL: value }).ephemeral, false);
    });
  }

  it('từ chối boolean sai', () => {
    assert.throws(() => fromEnv({ DISCORD_TOKEN: TOKEN, EPHEMERAL: 'maybe' }), ConfigError);
  });

  for (const value of ['0', '-5', 'abc']) {
    it(`từ chối GUILD_ID: ${value}`, () => {
      assert.throws(() => fromEnv({ DISCORD_TOKEN: TOKEN, GUILD_ID: value }), ConfigError);
    });
  }

  it('GUILD_ID rỗng nghĩa là không đặt', () => {
    assert.equal(fromEnv({ DISCORD_TOKEN: TOKEN, GUILD_ID: '' }).guildId, null);
  });

  it('từ chối MENTION_TRIGGER lạ', () => {
    assert.throws(() => fromEnv({ DISCORD_TOKEN: TOKEN, MENTION_TRIGGER: 'x' }), ConfigError);
  });

  it('từ chối COMMAND_PREFIX có khoảng trắng', () => {
    assert.throws(() => fromEnv({ DISCORD_TOKEN: TOKEN, COMMAND_PREFIX: 'hai tu' }), ConfigError);
  });

  it('từ chối COOLDOWN_SECONDS âm', () => {
    assert.throws(() => fromEnv({ DISCORD_TOKEN: TOKEN, COOLDOWN_SECONDS: '-1' }), ConfigError);
  });

  it('đối tượng cấu hình là bất biến', () => {
    const config = fromEnv({ DISCORD_TOKEN: TOKEN });
    assert.throws(() => {
      config.token = 'khac';
    }, TypeError);
  });
});

describe('redactConfig', () => {
  it('che token', () => {
    const redacted = redactConfig(
      fromEnv({ DISCORD_TOKEN: TOKEN, GITHUB_TOKEN: 'github_pat_1234567890abcdef' }),
    );
    assert.equal(redacted.token, '***' + TOKEN.slice(-4));
    assert.ok(redacted.githubToken.startsWith('***'));
    assert.ok(!JSON.stringify(redacted).includes('github_pat_1234567890'));
  });
});

describe('loadDotenv', () => {
  it('đọc file .env và không ghi đè biến đã có', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dotenv-'));
    const file = join(dir, '.env');
    writeFileSync(
      file,
      ['# comment', '', "DISCORD_TOKEN='abc'", 'GUILD_ID="123"', 'export LOG_LEVEL=DEBUG', 'DISCORD_TOKEN=ghi-de'].join('\n'),
      'utf8',
    );
    const env = {};
    const loaded = loadDotenv(file, env);
    assert.equal(env.DISCORD_TOKEN, 'abc');
    assert.equal(env.GUILD_ID, '123');
    assert.equal(env.LOG_LEVEL, 'DEBUG');
    assert.deepEqual(loaded.sort(), ['DISCORD_TOKEN', 'GUILD_ID', 'LOG_LEVEL']);
  });

  it('file không tồn tại thì bỏ qua', () => {
    assert.deepEqual(loadDotenv('/khong/co/file/.env', {}), []);
  });
});

describe('cấu hình kênh thoại', () => {
  it('mặc định bật, chưa có kênh thông báo', () => {
    const config = fromEnv({ DISCORD_TOKEN: TOKEN });
    assert.equal(config.voiceLogEnabled, true);
    assert.equal(config.voiceLogChannelId, null);
    assert.equal(config.voiceLogPath, 'data/voice-log.json');
    assert.equal(config.voiceLogMaxDays, 90);
  });

  it('ID lớn giữ nguyên từng chữ số (không bị làm tròn)', () => {
    const config = fromEnv({
      DISCORD_TOKEN: TOKEN,
      VOICE_LOG_CHANNEL_ID: '1406151499066900652',
      GUILD_ID: '1406151499066900652',
      PRIVACY_ROLE_ID: '1406151499066900653',
    });
    assert.equal(config.voiceLogChannelId, '1406151499066900652');
    assert.equal(config.guildId, '1406151499066900652');
    assert.equal(config.privacyRoleId, '1406151499066900653');
    assert.ok(!String(config.voiceLogChannelId).endsWith('700'), 'không được làm tròn số');
  });

  it('đọc VOICE_LOG_CHANNEL_ID và đường dẫn riêng', () => {
    const config = fromEnv({
      DISCORD_TOKEN: TOKEN,
      VOICE_LOG_CHANNEL_ID: '123456789012345678',
      VOICE_LOG_PATH: '/data/voice.json',
      VOICE_LOG_MAX_DAYS: '30',
      VOICE_NOTIFY_JOIN: 'false',
    });
    assert.equal(config.voiceLogChannelId, '123456789012345678');
    assert.equal(config.voiceLogPath, '/data/voice.json');
    assert.equal(config.voiceLogMaxDays, 30);
    assert.equal(config.voiceNotifyJoin, false);
    assert.equal(config.voiceNotifyLeave, true);
  });

  it('VOICE_LOG=false chỉ tắt thông báo, việc ghi dữ liệu luôn bật', () => {
    const config = fromEnv({ DISCORD_TOKEN: TOKEN, VOICE_LOG: 'false' });
    assert.equal(config.voiceLogEnabled, true, 'luôn ghi nhận');
    assert.equal(config.voiceNotifyEnabled, false, 'không gửi thông báo');
  });

  it('/thoigian mặc định chỉ cho ID chủ bot', () => {
    const config = fromEnv({ DISCORD_TOKEN: TOKEN });
    assert.deepEqual(config.voiceAllowedIds, ['1406151499066900652']);
  });

  it('THOIGIAN_ALLOWED_IDS cho phép nhiều ID hoặc mở cho mọi người', () => {
    const two = fromEnv({ DISCORD_TOKEN: TOKEN, THOIGIAN_ALLOWED_IDS: '111111111111111111, 222222222222222222' });
    assert.deepEqual(two.voiceAllowedIds, ['111111111111111111', '222222222222222222']);

    const everyone = fromEnv({ DISCORD_TOKEN: TOKEN, THOIGIAN_ALLOWED_IDS: 'all' });
    assert.equal(everyone.voiceAllowedIds, null);

    assert.throws(
      () => fromEnv({ DISCORD_TOKEN: TOKEN, THOIGIAN_ALLOWED_IDS: 'abc' }),
      ConfigError,
    );
  });

  it('VOICE_LOG_CHANNEL_ID không phải số thì báo lỗi', () => {
    assert.throws(() => fromEnv({ DISCORD_TOKEN: TOKEN, VOICE_LOG_CHANNEL_ID: 'abc' }), ConfigError);
  });
});

describe('loadTokenFile', () => {
  it('đọc token từ token.txt khi không có biến môi trường', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tok-'));
    writeFileSync(join(dir, 'token.txt'), 'abc.def.ghi\n', 'utf8');
    const env = {};
    const result = loadTokenFile([dir], env);
    assert.ok(result);
    assert.equal(env.DISCORD_TOKEN, 'abc.def.ghi');
  });

  it('chấp nhận dòng kiểu DISCORD_TOKEN=... và bỏ ngoặc kép', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tok-'));
    writeFileSync(join(dir, 'token.txt'), 'DISCORD_TOKEN="abc.def.ghi"\n', 'utf8');
    const env = {};
    loadTokenFile([dir], env);
    assert.equal(env.DISCORD_TOKEN, 'abc.def.ghi');
  });

  it('không ghi đè khi đã có biến môi trường', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tok-'));
    writeFileSync(join(dir, 'token.txt'), 'tu-file\n', 'utf8');
    const env = { DISCORD_TOKEN: 'tu-env' };
    assert.equal(loadTokenFile([dir], env), null);
    assert.equal(env.DISCORD_TOKEN, 'tu-env');
  });
});

