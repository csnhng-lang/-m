/**
 * Ghi nhận ra/vào kênh thoại và lưu mốc thời gian chi tiết (giờ Việt Nam).
 *
 * - Mỗi lần vào/rời/chuyển kênh tạo một "phiên" (session) có joinedAt / leftAt / durationSeconds.
 * - Ghi atomic (tmp + fsync + rename) nên mất điện giữa lúc ghi cũng không hỏng file.
 * - File hỏng => VoiceLogError, KHÔNG ghi đè dữ liệu cũ.
 * - Tự dọn phiên cũ hơn VOICE_LOG_MAX_DAYS ngày.
 */

import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';

export const VOICE_LOG_VERSION = 1;
export const VN_TIMEZONE = 'Asia/Ho_Chi_Minh';

export class VoiceLogError extends Error {
  constructor(message) {
    super(message);
    this.name = 'VoiceLogError';
  }
}

// --------------------------------------------------------------------------- //
// Định dạng thời gian kiểu Việt Nam
// --------------------------------------------------------------------------- //

const VN_FORMATTER = new Intl.DateTimeFormat('en-GB', {
  timeZone: VN_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
  weekday: 'short',
});

const WEEKDAY_VN = {
  Mon: 'Thứ Hai',
  Tue: 'Thứ Ba',
  Wed: 'Thứ Tư',
  Thu: 'Thứ Năm',
  Fri: 'Thứ Sáu',
  Sat: 'Thứ Bảy',
  Sun: 'Chủ Nhật',
};

/** Tách các thành phần thời gian theo giờ Việt Nam. */
export function vnParts(date = new Date()) {
  const value = date instanceof Date ? date : new Date(date);
  const parts = Object.fromEntries(VN_FORMATTER.formatToParts(value).map((p) => [p.type, p.value]));
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour) % 24,
    minute: Number(parts.minute),
    second: Number(parts.second),
    weekday: WEEKDAY_VN[parts.weekday] ?? parts.weekday,
  };
}

/** Buổi trong ngày: sáng / trưa / chiều / tối / đêm. */
export function timeOfDay(hour) {
  if (hour >= 5 && hour < 11) return 'sáng';
  if (hour >= 11 && hour < 13) return 'trưa';
  if (hour >= 13 && hour < 18) return 'chiều';
  if (hour >= 18 && hour < 23) return 'tối';
  return 'đêm';
}

function two(value) {
  return String(value).padStart(2, '0');
}

/** "21:35" */
export function formatClock(date) {
  const p = vnParts(date);
  return `${two(p.hour)}:${two(p.minute)}`;
}

/** "9 giờ 35 tối" — bỏ "00 phút" khi tròn giờ. */
export function formatSpokenTime(date) {
  const p = vnParts(date);
  const hour12 = p.hour % 12 === 0 ? 12 : p.hour % 12;
  const buổi = timeOfDay(p.hour);
  if (p.minute === 0) return `${hour12} giờ ${buổi}`;
  return `${hour12} giờ ${two(p.minute)} ${buổi}`;
}

/** "21:35 (9 giờ 35 tối)" */
export function formatVnTime(date) {
  return `${formatClock(date)} (${formatSpokenTime(date)})`;
}

/** "17/11/2026" */
export function formatVnDate(date) {
  const p = vnParts(date);
  return `${two(p.day)}/${two(p.month)}/${p.year}`;
}

/** "Thứ Hai, 17/11/2026" */
export function formatVnDateLong(date) {
  const p = vnParts(date);
  return `${p.weekday}, ${formatVnDate(date)}`;
}

/** "21:35 tối Thứ Hai 17/11/2026" */
export function formatVnDateTime(date) {
  const p = vnParts(date);
  return `${two(p.hour)}:${two(p.minute)} ${timeOfDay(p.hour)} ${p.weekday} ${two(p.day)}/${two(p.month)}/${p.year}`;
}

/** 3725 -> "1 giờ 2 phút"; 45 -> "45 giây"; 0 -> "0 giây". */
export function humanDurationSeconds(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hours) return minutes ? `${hours} giờ ${minutes} phút` : `${hours} giờ`;
  if (minutes) return secs && minutes < 10 ? `${minutes} phút ${secs} giây` : `${minutes} phút`;
  return `${secs} giây`;
}

/** Khoá ngày theo giờ VN: "2026-11-17". */
export function vnDayKey(date = new Date()) {
  const p = vnParts(date);
  return `${p.year}-${two(p.month)}-${two(p.day)}`;
}

/** Thời điểm bắt đầu "hôm nay" theo giờ VN, dạng number (ms) để so sánh. */
export function startOfVnDay(date = new Date(), dayOffset = 0) {
  const p = vnParts(date);
  // Việt Nam là UTC+7 cố định (không có DST) => lùi 7 giờ so với UTC là ra mốc ngày.
  const utcMidnight = Date.UTC(p.year, p.month - 1, p.day + dayOffset);
  return utcMidnight - 7 * 3600 * 1000;
}

/**
 * Liệt kê những người ĐANG ở trong kênh thoại mà kho chưa có phiên mở.
 * Dùng sau khi bot khởi động lại: bot không nhận được event join cũ, nên phải "nhận lại".
 *
 * @param {Iterable<object>} guilds  mỗi phần tử: {id, afkChannelId, voiceStates: {cache: Map}}
 * @param {VoiceTracker} tracker
 * @param {string|null} onlyGuildId
 */
export function planVoiceSync(guilds, tracker, onlyGuildId = null) {
  const plan = [];
  for (const guild of guilds ?? []) {
    if (!guild?.id) continue;
    if (onlyGuildId && String(guild.id) !== String(onlyGuildId)) continue;
    const states = guild.voiceStates?.cache;
    if (!states) continue;
    for (const state of states.values()) {
      const member = state?.member ?? null;
      if (!member?.id) continue;
      if (member.user?.bot) continue;
      if (!state.channelId) continue;
      if (guild.afkChannelId && state.channelId === guild.afkChannelId) continue;
      if (tracker.openSession(member.id, guild.id)) continue;
      plan.push({
        guildId: guild.id,
        userId: member.id,
        channelId: state.channelId,
        channelName: state.channel?.name ?? null,
      });
    }
  }
  return plan;
}

// --------------------------------------------------------------------------- //
// Kho phiên thoại
// --------------------------------------------------------------------------- //

function normalizeChannelName(name) {
  const text = String(name ?? '').trim();
  return text || null;
}

export class VoiceTracker {
  #sessions = [];
  #loaded = false;
  #queue = Promise.resolve();

  constructor({ path, maxDays = 90, now = () => new Date(), fs = null } = {}) {
    if (!path) throw new VoiceLogError('Thiếu đường dẫn file voice log');
    this.path = path;
    this.maxDays = Math.max(1, Number(maxDays) || 90);
    this.now = now;
    this.fs = fs ?? { mkdir, open, readFile, rename, unlink };
    this.lastError = null;
    this.startedAt = this.now().toISOString();
  }

  // --- nạp / ghi --------------------------------------------------------- //

  async load({ createIfMissing = true } = {}) {
    let raw = null;
    try {
      raw = await this.fs.readFile(this.path, 'utf8');
    } catch (error) {
      if (error.code !== 'ENOENT') {
        throw new VoiceLogError(`Không đọc được ${this.path}: ${error.message}`);
      }
    }

    if (raw === null) {
      this.#sessions = [];
      this.#loaded = true;
      if (createIfMissing) await this.save();
      return this;
    }

    let document;
    try {
      document = JSON.parse(raw);
    } catch (error) {
      throw new VoiceLogError(`${this.path} không phải JSON hợp lệ: ${error.message}`);
    }
    if (!document || typeof document !== 'object' || !Array.isArray(document.sessions)) {
      throw new VoiceLogError(`${this.path} sai cấu trúc (thiếu mảng sessions)`);
    }

    this.#sessions = document.sessions
      .filter((item) => item && typeof item === 'object' && item.userId && item.joinedAt)
      .map((item) => ({
        id: String(item.id ?? `${item.userId}-${item.joinedAt}`),
        guildId: item.guildId ? String(item.guildId) : null,
        userId: String(item.userId),
        channelId: item.channelId ? String(item.channelId) : null,
        channelName: normalizeChannelName(item.channelName),
        joinedAt: String(item.joinedAt),
        leftAt: item.leftAt ? String(item.leftAt) : null,
        durationSeconds: Number.isFinite(item.durationSeconds) ? Number(item.durationSeconds) : null,
        leftReason: item.leftReason ?? null,
        startedBy: item.startedBy ?? null,
      }));

    // Phiên còn mở sau khi bot khởi động lại (mất event leave) => đóng lại, ghi rõ "không rõ giờ ra".
    let recovered = 0;
    for (const session of this.#sessions) {
      if (session.leftAt === null) {
        session.leftReason = 'restart';
        session.leftAt = null;
        session.durationSeconds = null;
        recovered += 1;
      }
    }
    if (recovered) this.lastError = `Đã đóng ${recovered} phiên bị bỏ dở do bot khởi động lại.`;

    this.#loaded = true;
    this.prune();
    return this;
  }

  async save() {
    this.#queue = this.#queue.then(() => this.#write());
    return this.#queue;
  }

  async #write() {
    const document = {
      version: VOICE_LOG_VERSION,
      updated_at: this.now().toISOString(),
      sessions: this.#sessions,
    };
    const payload = `${JSON.stringify(document, null, 2)}\n`;
    const dir = dirname(this.path);
    await this.fs.mkdir(dir, { recursive: true });
    const tmpPath = `${dir}/.${this.path.split('/').pop()}.${process.pid}.${Date.now()}.tmp`;
    let handle = null;
    try {
      handle = await this.fs.open(tmpPath, 'w');
      await handle.writeFile(payload, 'utf8');
      await handle.sync();
      await handle.close();
      handle = null;
      await this.fs.rename(tmpPath, this.path);
    } catch (error) {
      if (handle) await handle.close().catch(() => {});
      await this.fs.unlink(tmpPath).catch(() => {});
      throw new VoiceLogError(`Không ghi được ${this.path}: ${error.message}`);
    }
  }

  // --- ghi nhận ---------------------------------------------------------- //

  get loaded() {
    return this.#loaded;
  }

  get size() {
    return this.#sessions.length;
  }

  /** Phiên đang mở của một người trong guild (nếu có). */
  openSession(userId, guildId = null) {
    const id = String(userId);
    for (let i = this.#sessions.length - 1; i >= 0; i -= 1) {
      const session = this.#sessions[i];
      // leftReason='restart' nghĩa là phiên bị bỏ dở khi bot khởi động lại => không còn "đang mở".
      if (session.userId !== id || session.leftAt !== null || session.leftReason) continue;
      if (guildId && session.guildId !== String(guildId)) continue;
      return session;
    }
    return null;
  }

  async recordJoin({ guildId, userId, channelId, channelName, reason = null }) {
    const now = this.now();
    const session = {
      id: `${userId}-${now.getTime()}`,
      guildId: guildId ? String(guildId) : null,
      userId: String(userId),
      channelId: channelId ? String(channelId) : null,
      channelName: normalizeChannelName(channelName),
      joinedAt: now.toISOString(),
      leftAt: null,
      durationSeconds: null,
      leftReason: null,
      startedBy: reason,
    };
    this.#sessions.push(session);
    this.prune();
    await this.save();
    return session;
  }

  async recordLeave({ guildId, userId, reason = 'left' }) {
    const session = this.openSession(userId, guildId);
    if (!session) return null;
    const now = this.now();
    session.leftAt = now.toISOString();
    session.durationSeconds = Math.max(
      0,
      Math.round((now.getTime() - new Date(session.joinedAt).getTime()) / 1000),
    );
    session.leftReason = reason;
    this.prune();
    await this.save();
    return session;
  }

  /**
   * Xử lý một sự kiện voiceStateUpdate (object thuần: {channelId, channelName, member}).
   * Trả về { type: 'join'|'leave'|'move'|null, session, previous }.
   */
  async handleUpdate(before, after) {
    const beforeChannel = before?.channelId ?? null;
    const afterChannel = after?.channelId ?? null;
    const member = after?.member ?? before?.member ?? null;
    const userId = member?.id ?? after?.userId ?? before?.userId ?? null;
    if (!userId || !after?.guildId) return { type: null, session: null, previous: null };
    if (member?.bot) return { type: null, session: null, previous: null };
    // AFK channel không tính là hoạt động.
    if (after?.isAfk ?? before?.isAfk ?? false) return { type: null, session: null, previous: null };

    if (!beforeChannel && afterChannel) {
      const session = await this.recordJoin({
        guildId: after.guildId,
        userId,
        channelId: afterChannel,
        channelName: after.channelName,
      });
      return { type: 'join', session, previous: null };
    }

    if (beforeChannel && !afterChannel) {
      const session = await this.recordLeave({ guildId: after.guildId, userId, reason: 'left' });
      return { type: 'leave', session, previous: null };
    }

    if (beforeChannel && afterChannel && beforeChannel !== afterChannel) {
      const previous = await this.recordLeave({ guildId: after.guildId, userId, reason: 'moved' });
      const session = await this.recordJoin({
        guildId: after.guildId,
        userId,
        channelId: afterChannel,
        channelName: after.channelName,
      });
      return { type: 'move', session, previous };
    }

    return { type: null, session: null, previous: null };
  }

  // --- truy vấn / dọn dẹp ------------------------------------------------ //

  prune() {
    const cutoff = this.now().getTime() - this.maxDays * 24 * 3600 * 1000;
    const before = this.#sessions.length;
    this.#sessions = this.#sessions.filter((session) => {
      const time = new Date(session.joinedAt).getTime();
      return Number.isFinite(time) ? time >= cutoff : false;
    });
    const removed = before - this.#sessions.length;
    if (removed > 0) {
      this.lastError = `Đã dọn ${removed} phiên cũ hơn ${this.maxDays} ngày.`;
    }
    return removed;
  }

  /** Các phiên của một người, mới nhất trước. */
  sessionsFor(userId, { limit = 10, since = null, guildId = null } = {}) {
    const id = String(userId);
    const sinceTime = since ? new Date(since).getTime() : null;
    return this.#sessions
      .filter((session) => {
        if (session.userId !== id) return false;
        if (guildId && session.guildId !== String(guildId)) return false;
        if (sinceTime !== null && new Date(session.joinedAt).getTime() < sinceTime) return false;
        return true;
      })
      .sort((a, b) => new Date(b.joinedAt) - new Date(a.joinedAt))
      .slice(0, limit);
  }

  /** Tổng thời gian trong khoảng thời gian (ms) và số phiên. */
  totalFor(userId, { since = null, guildId = null } = {}) {
    const sessions = this.sessionsFor(userId, { limit: Number.MAX_SAFE_INTEGER, since, guildId });
    let seconds = 0;
    let counted = 0;
    for (const session of sessions) {
      if (session.durationSeconds === null) continue;
      seconds += session.durationSeconds;
      counted += 1;
    }
    return { seconds, sessions: counted, all: sessions.length };
  }

  /** Thống kê: hôm nay, 7 ngày, toàn bộ + phiên đang mở. */
  summary(userId, { guildId = null } = {}) {
    const now = this.now();
    const todayStart = startOfVnDay(now);
    const weekStart = startOfVnDay(now, -6);
    const open = this.openSession(userId, guildId);
    return {
      today: this.totalFor(userId, { since: new Date(todayStart), guildId }),
      week: this.totalFor(userId, { since: new Date(weekStart), guildId }),
      all: this.totalFor(userId, { guildId }),
      recent: this.sessionsFor(userId, { limit: 8, guildId }),
      open,
      startedAt: this.startedAt,
      now: now.toISOString(),
    };
  }
}
