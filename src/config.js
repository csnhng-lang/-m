/**
 * Nạp cấu hình từ biến môi trường (kèm đọc .env khi chạy local).
 * Trên panel hosting (Botkeep…) thì biến môi trường do panel cấp, không cần .env.
 */

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export const DEFAULT_DATA_PATH = 'data/accounts.json';
export const MENTION_TRIGGERS = ['bot', 'any', 'off'];
export const LOG_LEVELS = ['CRITICAL', 'ERROR', 'WARNING', 'INFO', 'DEBUG'];

export class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ConfigError';
  }
}

/** Nạp file .env vào process.env (không ghi đè biến đã tồn tại). */
export function loadDotenv(path = '.env', env = process.env) {
  const loaded = [];
  const full = resolve(path);
  if (!existsSync(full)) return loaded;
  let text;
  try {
    text = readFileSync(full, 'utf8');
  } catch {
    return loaded;
  }
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || !line.includes('=')) continue;
    let [key, ...rest] = line.split('=');
    key = key.trim();
    if (key.startsWith('export ')) key = key.slice('export '.length).trim();
    if (!key || !/^[A-Za-z0-9_]+$/.test(key)) continue;
    let value = rest.join('=').trim();
    if (value.length >= 2 && value[0] === value.at(-1) && '"\''.includes(value[0])) {
      value = value.slice(1, -1);
    }
    if (!(key in env)) {
      env[key] = value;
      loaded.push(key);
    }
  }
  return loaded;
}

function getBool(env, key, fallback) {
  const raw = env[key];
  if (raw === undefined || String(raw).trim() === '') return fallback;
  const value = String(raw).trim().toLowerCase();
  if (['1', 'true', 'yes', 'y', 'on'].includes(value)) return true;
  if (['0', 'false', 'no', 'n', 'off'].includes(value)) return false;
  throw new ConfigError(`${key} phải là true/false, nhận "${raw}"`);
}

function getInt(env, key, fallback, { minimum = 1 } = {}) {
  const raw = env[key];
  if (raw === undefined || String(raw).trim() === '') return fallback;
  const value = Number(String(raw).trim());
  if (!Number.isInteger(value)) throw new ConfigError(`${key} phải là số nguyên, nhận "${raw}"`);
  if (value < minimum) throw new ConfigError(`${key} phải >= ${minimum}, nhận ${value}`);
  return value;
}

/**
 * Discord ID (snowflake) LUÔN đọc dạng CHUỖI.
 * Lý do: 1406151499066900652 > Number.MAX_SAFE_INTEGER (9007199254740991) nên Number() sẽ
 * làm sai số (…652 thành …700) => gửi thông báo vào nhầm kênh hoặc không tìm thấy kênh.
 */
function getSnowflake(env, key, fallback = null) {
  const raw = env[key];
  if (raw === undefined || String(raw).trim() === '') return fallback;
  const value = String(raw).trim();
  if (!/^\d{5,25}$/.test(value)) {
    throw new ConfigError(`${key} phải là ID số (snowflake) của Discord, nhận "${raw}"`);
  }
  return value;
}

function getFloat(env, key, fallback, { minimum = 0 } = {}) {
  const raw = env[key];
  if (raw === undefined || String(raw).trim() === '') return fallback;
  const value = Number(String(raw).trim());
  if (Number.isNaN(value)) throw new ConfigError(`${key} phải là số, nhận "${raw}"`);
  if (value < minimum) throw new ConfigError(`${key} phải >= ${minimum}, nhận ${value}`);
  return value;
}

/** Dựng cấu hình đã validate từ biến môi trường. */
export const TOKEN_KEYS = ['DISCORD_TOKEN', 'BOT_TOKEN', 'TOKEN'];

/**
 * Ai được dùng /thoigian. Mặc định chỉ chủ bot (ID bên dưới).
 * Ghi đè bằng THOIGIAN_ALLOWED_IDS (nhiều ID cách nhau bằng dấu phẩy); để trống hẳn = mọi người.
 */
export const DEFAULT_THOIGIAN_ALLOWED_IDS = ['1406151499066900652'];

function getIdList(env, key, fallback) {
  const raw = env[key];
  if (raw === undefined || String(raw).trim() === '') return fallback;
  if (String(raw).trim().toLowerCase() === 'all') return null; // null = mọi người
  const ids = String(raw)
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  for (const id of ids) {
    if (!/^\d{5,25}$/.test(id)) {
      throw new ConfigError(`${key} phải là danh sách ID số cách nhau bằng dấu phẩy, nhận "${id}"`);
    }
  }
  return ids;
}

/**
 * Đọc token từ file, dùng khi panel không cho đặt biến môi trường và hay "ẩn" file .env.
 * Thứ tự thử: token.txt, token, DISCORD_TOKEN.txt, data/token.txt (ở cwd rồi tới thư mục gốc).
 */
export function loadTokenFile(dirs = [process.cwd()], env = process.env) {
  if (TOKEN_KEYS.some((key) => String(env[key] ?? '').trim())) return null;
  const names = ['token.txt', 'token', 'DISCORD_TOKEN.txt', 'data/token.txt', 'data/token'];
  for (const dir of dirs) {
    for (const name of names) {
      const file = resolve(dir, name);
      let raw;
      try {
        if (!existsSync(file)) continue;
        raw = readFileSync(file, 'utf8');
      } catch {
        continue;
      }
      let value = String(raw).split('\n')[0].trim();
      if (!value) continue;
      if (value.includes('=')) value = value.slice(value.indexOf('=') + 1).trim();
      value = value.replace(/^["']|["']$/g, '').trim();
      if (!value) continue;
      env.DISCORD_TOKEN = value;
      return { file, key: 'DISCORD_TOKEN' };
    }
  }
  return null;
}

/** Tìm token trong các tên biến thường gặp (panel mỗi nơi đặt một kiểu). */
function pickToken(env) {
  for (const key of TOKEN_KEYS) {
    const value = String(env[key] ?? '').trim();
    if (value) return { token: value, key };
  }
  return { token: '', key: null };
}

export function fromEnv(env = process.env, { requireToken = true } = {}) {
  const { token, key: tokenKey } = pickToken(env);
  if (requireToken && !token) {
    // Gợi ý khi đặt sai tên biến (ví dụ DISCORD TOKEN, DISCORD_TOKEN_1…).
    const similar = Object.keys(env).filter(
      (key) => /token/i.test(key) && !TOKEN_KEYS.includes(key) && String(env[key] ?? '').trim(),
    );
    const hint = similar.length ? ` Phát hiện biến gần giống: ${similar.join(', ')} — kiểm tra lại tên biến.` : '';
    void hint;
    throw new ConfigError(
      'Thiếu DISCORD_TOKEN. Tạo bot tại https://discord.com/developers/applications → Bot → ' +
        'Reset Token, rồi đặt DISCORD_TOKEN theo một trong hai cách: ' +
        '(1) panel hosting: tab Startup → Environment Variables (hoặc mục Environment/Secrets) → ' +
        'thêm DISCORD_TOKEN; (2) tab Files → tạo file .env ở thư mục gốc của bot với dòng ' +
        'DISCORD_TOKEN=... (file .env KHÔNG được upload lên GitHub, đã nằm trong .gitignore).' +
        hint,
    );
  }

  const mentionTrigger = String(env.MENTION_TRIGGER ?? 'bot').trim().toLowerCase();
  if (!MENTION_TRIGGERS.includes(mentionTrigger)) {
    throw new ConfigError(
      `MENTION_TRIGGER phải là một trong ${MENTION_TRIGGERS.join(', ')}, nhận "${mentionTrigger}"`,
    );
  }

  const logLevel = String(env.LOG_LEVEL ?? 'INFO').trim().toUpperCase();
  if (!LOG_LEVELS.includes(logLevel)) {
    throw new ConfigError(`LOG_LEVEL phải là một trong ${LOG_LEVELS.join(', ')}, nhận "${logLevel}"`);
  }

  const commandPrefix = String(env.COMMAND_PREFIX ?? '!info').trim();
  if (!commandPrefix || commandPrefix.includes(' ') || commandPrefix.length > 16) {
    throw new ConfigError('COMMAND_PREFIX không hợp lệ (1-16 ký tự, không có khoảng trắng)');
  }

  // Lệnh nhạc gõ chữ: mặc định `P!` (không trùng bot nhạc khác trong server).
  // Đổi bằng `MUSIC_PREFIXES="P!,!nhac"`; đặt rỗng "" để tắt hẳn.
  const rawMusicPrefixes = env.MUSIC_PREFIXES ?? 'P!';
  const musicPrefixes = String(rawMusicPrefixes)
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  if (musicPrefixes.some((item) => item.includes(' ') || item.length > 16)) {
    throw new ConfigError('MUSIC_PREFIXES không hợp lệ (mỗi tiền tố 1-16 ký tự, cách nhau bằng dấu phẩy)');
  }

  return Object.freeze({
    tokenSource: tokenKey,
    token,
    guildId: getSnowflake(env, 'GUILD_ID'),
    mentionTrigger,
    commandPrefix,
    musicPrefixes,
    ephemeral: getBool(env, 'EPHEMERAL', false),
    cooldownSeconds: getFloat(env, 'COOLDOWN_SECONDS', 8),
    privacyRoleId: getSnowflake(env, 'PRIVACY_ROLE_ID'),
    githubToken: String(env.GITHUB_TOKEN ?? '').trim() || null,
    githubEnrich: getBool(env, 'GITHUB_ENRICH', false),
    dataPath: String(env.DATA_PATH ?? DEFAULT_DATA_PATH).trim(),
    logLevel,
    presenceIntent: getBool(env, 'PRESENCE_INTENT', false),
    // Kênh thoại — luôn ghi nhận; VOICE_LOG=false chỉ tắt phần thông báo ra kênh chat
    voiceLogEnabled: true,
    voiceNotifyEnabled: getBool(env, 'VOICE_LOG', true),
    voiceLogChannelId: getSnowflake(env, 'VOICE_LOG_CHANNEL_ID'),
    voiceLogPath: String(env.VOICE_LOG_PATH ?? 'data/voice-log.json').trim(),
    settingsPath: String(env.SETTINGS_PATH ?? 'data/settings.json').trim(),
    voiceLogMaxDays: getInt(env, 'VOICE_LOG_MAX_DAYS', 90),
    // Treo 24/7 trong kênh thoại
    voiceStayEnabled: getBool(env, 'VOICE_STAY_247', true),
    voiceStayChannelId: getSnowflake(env, 'VOICE_STAY_CHANNEL_ID'),
    // Bot có tự tắt tiếng / tự điếc khi treo 24/7 không (mặc định: KHÔNG tắt tiếng để phát nhạc được)
    voiceStaySelfMute: getBool(env, 'VOICE_STAY_SELF_MUTE', false),
    voiceStaySelfDeaf: getBool(env, 'VOICE_STAY_SELF_DEAF', true),
    // Phát nhạc trong kênh thoại (link YouTube/TikTok/SoundCloud… hoặc tên bài)
    musicEnabled: getBool(env, 'MUSIC_ENABLED', true),
    // 0 = KHÔNG giới hạn độ dài bài (mặc định: phát được cả video nhiều tiếng)
    musicMaxMinutes: getInt(env, 'MUSIC_MAX_MINUTES', 0, { minimum: 0 }),
    musicMaxQueue: getInt(env, 'MUSIC_MAX_QUEUE', 20),
    // Chỉ còn mình bot trong kênh thoại thì tự tạm dừng (có người vào tự chạy tiếp, im lặng)
    musicAutoPauseAlone: getBool(env, 'MUSIC_AUTO_PAUSE_ALONE', true),
    musicDir: String(env.MUSIC_DIR ?? 'data/music').trim(),
    musicLibraryDir: String(env.MUSIC_LIBRARY_DIR ?? 'data/music-library').trim(),
    musicLibraryMax: getInt(env, 'MUSIC_LIBRARY_MAX', 200),
    // Bao lâu cập nhật thanh tiến trình trên thẻ "đang phát" (giây). 0 = không tự cập nhật.
    // 3 giây: mức nhanh nhất Discord còn cho sửa tin nhắn thoải mái, thanh bám sát thời gian thật
    musicNowPlayingRefreshSeconds: getInt(env, 'MUSIC_NOWPLAYING_REFRESH', 3, { minimum: 0 }),
    // Kiểu thanh tiến trình: 'gif' = ảnh ĐỘNG (mượt thật), 'png' = ảnh tĩnh, 'text' = chỉ ký tự
    musicBarStyle: String(env.MUSIC_BAR_STYLE ?? 'png').trim().toLowerCase(),
    // GIF dài bao nhiêu giây (bot gửi lại ảnh mới khi sắp hết) và bao nhiêu hình/giây
    musicBarGifSeconds: getInt(env, 'MUSIC_BAR_GIF_SECONDS', 10, { minimum: 4 }),
    musicBarGifFps: getInt(env, 'MUSIC_BAR_GIF_FPS', 8, { minimum: 5, maximum: 12 }),
    // Nhịp (ms) tự kiểm tra "bài đã hết chưa" để sang bài kế — chốt chống đứng im hàng đợi
    // khi Discord không phát sự kiện 'idle'.
    musicAdvancePollMs: getInt(env, 'MUSIC_ADVANCE_POLL_MS', 1000, { minimum: 50 }),
    // Bài ngắn hơn mức này (phút) thì phát TRỰC TIẾP, không tải file. 0 = luôn tải file.
    musicStreamMaxMinutes: getInt(env, 'MUSIC_STREAM_MAX_MINUTES', 300, { minimum: 0 }),
    // Spotify không cho tải nhạc (DRM). Có 2 khoá này bot mới đọc được album/playlist Spotify.
    spotifyClientId: String(env.SPOTIFY_CLIENT_ID ?? '').trim() || null,
    spotifyClientSecret: String(env.SPOTIFY_CLIENT_SECRET ?? '').trim() || null,
    // Tự xoá thẻ nhạc khi bài hát kết thúc / bị dừng (KHÔNG xoá khi tạm dừng)
    musicCardAutoDelete: getBool(env, 'MUSIC_CARD_AUTO_DELETE', true),
    // Hết hàng đợi thì chờ bao nhiêu giây rồi xoá thẻ (0 = xoá ngay)
    musicCardDeleteDelaySeconds: getInt(env, 'MUSIC_CARD_DELETE_DELAY', 10, { minimum: 0 }),
    voiceNotifyJoin: getBool(env, 'VOICE_NOTIFY_JOIN', true),
    voiceNotifyLeave: getBool(env, 'VOICE_NOTIFY_LEAVE', true),
    voiceAllowedIds: getIdList(env, 'THOIGIAN_ALLOWED_IDS', DEFAULT_THOIGIAN_ALLOWED_IDS),
  });
}

/** Bản cấu hình an toàn để log (đã che token). */
export function redactConfig(config) {
  const mask = (value) => {
    if (!value) return null;
    return value.length > 8 ? `***${value.slice(-4)}` : '***';
  };
  return {
    guildId: config.guildId,
    mentionTrigger: config.mentionTrigger,
    commandPrefix: config.commandPrefix,
    musicPrefixes: config.musicPrefixes,
    ephemeral: config.ephemeral,
    cooldownSeconds: config.cooldownSeconds,
    privacyRoleId: config.privacyRoleId,
    githubEnrich: config.githubEnrich,
    githubToken: mask(config.githubToken),
    dataPath: config.dataPath,
    logLevel: config.logLevel,
    presenceIntent: config.presenceIntent,
    voiceLogEnabled: config.voiceLogEnabled,
    voiceNotifyEnabled: config.voiceNotifyEnabled,
    voiceAllowedIds: config.voiceAllowedIds,
    voiceStayEnabled: config.voiceStayEnabled,
    musicEnabled: config.musicEnabled,
    musicMaxMinutes: config.musicMaxMinutes,
    musicAutoPauseAlone: config.musicAutoPauseAlone,
    musicMaxQueue: config.musicMaxQueue,
    musicDir: config.musicDir,
    musicLibraryDir: config.musicLibraryDir,
    musicLibraryMax: config.musicLibraryMax,
    musicNowPlayingRefreshSeconds: config.musicNowPlayingRefreshSeconds,
    musicBarStyle: config.musicBarStyle,
    musicBarGifSeconds: config.musicBarGifSeconds,
    musicBarGifFps: config.musicBarGifFps,
    musicAdvancePollMs: config.musicAdvancePollMs,
    musicStreamMaxMinutes: config.musicStreamMaxMinutes,
    spotifyClientId: config.spotifyClientId,
    spotifyClientSecret: config.spotifyClientSecret,
    musicCardAutoDelete: config.musicCardAutoDelete,
    musicCardDeleteDelaySeconds: config.musicCardDeleteDelaySeconds,
    voiceStayChannelId: config.voiceStayChannelId,
    voiceStaySelfMute: config.voiceStaySelfMute,
    voiceStaySelfDeaf: config.voiceStaySelfDeaf,
    voiceLogChannelId: config.voiceLogChannelId,
    voiceLogPath: config.voiceLogPath,
    settingsPath: config.settingsPath,
    voiceLogMaxDays: config.voiceLogMaxDays,
    tokenSource: config.tokenSource ?? null,
    token: mask(config.token),
  };
}
