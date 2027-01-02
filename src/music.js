/**
 * Phát nhạc trong kênh thoại từ link TikTok.
 *
 * Luồng: `/nhac link:…` → tải audio bằng yt-dlp → chuyển sang Ogg/Opus bằng ffmpeg → phát qua
 * AudioPlayer của @discordjs/voice. Có hàng đợi, bỏ bài, dừng, rời kênh.
 *
 * Nếu đang bật treo 24/7 thì nhạc phát ngay trong kênh treo (bot tự bỏ tự-tắt-tiếng khi phát,
 * treo lại như cũ khi hết nhạc). Nếu không treo thì bot vào kênh của người gõ lệnh rồi rời đi khi hết nhạc.
 */

import { createReadStream } from 'node:fs';
import { promises as fsp } from 'node:fs';
import path from 'node:path';

import { MusicLibrary, formatBytes } from './musicLibrary.js';
import { isPrivateHost } from './media.js';

import {
  deezerTracks,
  downloadAudio,
  downloadDirectFile,
  expandPlaylistUrls,
  probeDurationSeconds,
  searchSoundCloud,
  searchSoundCloudCandidates,
  searchYouTube,
  spotifyTrackName,
  spotifyTracks,
  ensureFfmpeg,
  ensureYtDlp,
  fetchInfo,
  openOpusStream,
  openOpusStreamFromUrl,
  removeQuietly,
  resolveStreamSource,
  resolveStreamUrl,
  transcodeToOgg,
} from './media.js';

export const MUSIC_VERSION = 1;

/** Link TikTok (kể cả link rút gọn). */
export const TIKTOK_HOSTS = [
  'tiktok.com',
  'www.tiktok.com',
  'm.tiktok.com',
  'vm.tiktok.com',
  'vt.tiktok.com',
  'v.tiktok.com',
];

/** Nguồn nhạc bot phát được (YouTube bị CHẶN theo yêu cầu). */
export const MUSIC_SOURCES = {
  tiktok: TIKTOK_HOSTS,
  soundcloud: ['soundcloud.com', 'm.soundcloud.com', 'on.soundcloud.com', 'soundcloud.app.goo.gl'],
  bandcamp: ['bandcamp.com'],
  mixcloud: ['mixcloud.com', 'www.mixcloud.com'],
  audiomack: ['audiomack.com', 'www.audiomack.com'],
  spotify: ['open.spotify.com', 'play.spotify.com', 'spotify.link'],
  deezer: ['deezer.com', 'www.deezer.com', 'link.deezer.com'],
  // YouTube bật lại theo yêu cầu: phát trực tiếp như TikTok (có sẵn đường lui là tải file).
  youtube: ['youtube.com', 'youtu.be', 'youtube-nocookie.com'],
};

/** Nguồn phát **trực tiếp** được (không cần tải cả file về đĩa). */
export const STREAMING_SOURCES = new Set(['tiktok', 'youtube']);

/**
 * Trang KHÔNG phát.
 *
 * Trước đây YouTube nằm ở đây (theo yêu cầu cũ). Giờ chủ bot muốn **toàn diện** nên danh sách
 * này để trống: bot nhận mọi link http(s) mà yt-dlp đọc được (1.800+ trang), trừ mạng nội bộ.
 */
export const BLOCKED_HOSTS = [];

const FILE_EXTENSIONS = ['mp3', 'm4a', 'aac', 'ogg', 'opus', 'wav', 'flac', 'webm'];

function hostMatches(host, list) {
  return list.some((item) => (item.includes('*') ? false : host === item || host.endsWith(`.${item}`)));
}

function detectSource(host) {
  for (const [source, hosts] of Object.entries(MUSIC_SOURCES)) {
    if (hostMatches(host, hosts)) return source;
  }
  return null;
}

/**
 * Kiểm tra link người dùng dán.
 *
 * Nhận: YouTube (kể cả youtu.be / music.youtube.com), TikTok, SoundCloud, Spotify, Deezer,
 * Bandcamp, Mixcloud, Audiomack, link file nhạc trực tiếp (.mp3/.m4a/.wav/.ogg/.flac…),
 * trang lạ (để yt-dlp thử) và **tên bài** (không phải link) để tự tìm giúp.
 *
 * @returns {{ok: true, url: string|null, source: string, kind: 'page'|'file'|'stream'|'search'}
 *   | {ok: false, reason: string}}
 */
export function parseMusicUrl(input) {
  const raw = String(input ?? '').trim();
  if (!raw) return { ok: false, reason: 'Sếp chưa dán link hoặc tên bài.' };

  // Không phải link => coi là TÊN BÀI cần tìm (SoundCloud trước, không có thì YouTube).
  const looksLikeUrl = /^https?:\/\//i.test(raw) || /^[\w-]+(\.[\w-]+)+(\/|$)/.test(raw);
  if (!looksLikeUrl) {
    return { ok: true, url: null, query: raw.slice(0, 200), source: 'search', kind: 'search' };
  }

  let url;
  try {
    url = new URL(raw.startsWith('http') ? raw : `https://${raw}`);
  } catch {
    return { ok: false, reason: 'Link không hợp lệ.' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, reason: 'Chỉ nhận link http/https.' };
  }

  const host = url.hostname.toLowerCase();
  if (isPrivateHost(host)) {
    return { ok: false, reason: 'Không nhận link trỏ vào mạng nội bộ (localhost, 192.168…).' };
  }
  if (BLOCKED_HOSTS.length && hostMatches(host, BLOCKED_HOSTS)) {
    return { ok: false, reason: 'Trang này đang bị chặn theo cấu hình của bot.' };
  }

  const clean = url.toString().replace(/^http:/, 'https:');
  const pathname = url.pathname.toLowerCase();
  const isFile = FILE_EXTENSIONS.some((ext) => pathname.endsWith(`.${ext}`));
  if (isFile) return { ok: true, url: clean, source: 'file', kind: 'file' };

  const source = detectSource(host);
  if (!source) {
    // Trang lạ: vẫn đưa cho yt-dlp thử (hỗ trợ 1.800+ trang).
    return { ok: true, url: clean, source: 'other', kind: 'page' };
  }
  return { ok: true, url: clean, source, kind: STREAMING_SOURCES.has(source) ? 'stream' : 'page' };
}

/** "3 phút 12 giây" — để hiện trong thông báo. */
export function formatDuration(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  if (!minutes) return `${rest} giây`;
  return rest ? `${minutes} phút ${rest} giây` : `${minutes} phút`;
}

export class MusicDisabledError extends Error {}

/** Dịch lỗi khi phát nhạc sang câu dễ hiểu. */
export function translateMusicError(message) {
  const text = String(message ?? '');
  if (/missing permissions|50013/i.test(text)) {
    return 'Bot thiếu quyền **Kết nối** hoặc **Nói** trong kênh thoại đó — cấp quyền cho bot rồi thử lại.';
  }
  if (/missing access|50001/i.test(text)) {
    return 'Bot không thấy kênh thoại đó — kiểm tra quyền **Xem kênh** cho bot.';
  }
  if (/not connected|voice connection/i.test(text)) {
    return 'Bot chưa vào được kênh thoại.';
  }
  return text || 'Lỗi không rõ.';
}

/** Bỏ dấu tiếng Việt + ký tự lạ để so khớp tên bài. */
export function normalizeTrackName(text) {
  return String(text ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Xếp hạng các bản SoundCloud tìm được so với tên bài cần phát.
 *
 * Nhờ vậy bot thử bản khớp nhất trước (và bỏ qua bản remix nếu người dùng không xin remix).
 */
export function rankSoundCloudCandidates(candidates, wantedTitle) {
  const wanted = normalizeTrackName(wantedTitle);
  const tokens = wanted.split(' ').filter((token) => token.length > 1);
  const asksRemix = /\b(remix|mix|live|cover)\b/.test(wanted);
  const list = Array.isArray(candidates) ? candidates.filter((item) => item?.url) : [];

  return list
    .map((item, index) => {
      const name = normalizeTrackName(item.title);
      let score = 0;
      for (const token of tokens) if (name.includes(token)) score += 3;
      if (name === wanted) score += 10;
      if (!asksRemix && /\b(remix|cover|live)\b/.test(name)) score -= 4;
      if (item.duration && item.duration < 20) score -= 3;
      return { ...item, score, index };
    })
    .sort((a, b) => b.score - a.score || a.index - b.index);
}

/** Số lần tối đa nối lại luồng khi nguồn đứt giữa bài (trước khi coi như hết bài). */
export const MAX_STREAM_REJOINS = 3;

export class MusicPlayer {
  #sessions = new Map();
  #resumePoint = 0;
  #voiceLib = null;
  #ytdlp = null;
  #ffmpeg = null;

  constructor({
    client = null,
    logger = null,
    config = {},
    voiceLib = null,
    voiceStay = null,
    notify = null,
    library = null,
    media = {},
    timers = { setTimeout, clearTimeout },
  } = {}) {
    this.client = client;
    this.logger = logger;
    this.config = config;
    this.voiceStay = voiceStay;
    this.notify = notify;
    this.library = library;
    this.timers = timers;
    // Mốc để nối lại luồng khi nguồn đứt giữa bài (xem #runQueue).
    this.#resumePoint = 0;
    // LƯU Ý: `this.media` là danh sách **chọn lọc** — hàm nào không có trong đây thì lúc chạy thật sẽ
    // nổ `is not a function` (test lại qua được vì test tự tiêm media giả).
    // Thêm hàm mới vào media.js thì phải thêm vào đây; có test quét chính file này để bắt lỗi đó.
    this.media = {
      ensureYtDlp,
      ensureFfmpeg,
      fetchInfo,
      downloadAudio,
      downloadDirectFile,
      probeDurationSeconds,
      transcodeToOgg,
      removeQuietly,
      expandPlaylistUrls,
      searchSoundCloud,
      searchSoundCloudCandidates,
      searchYouTube,
      spotifyTrackName,
      spotifyTracks,
      deezerTracks,
      openStream: (file) => createReadStream(file),
      openOpusStream,
      openOpusStreamFromUrl,
      resolveStreamUrl,
      resolveStreamSource,
      ...media,
    };
    this.musicDir = config.musicDir ?? 'data/music';
    if (voiceLib) this.#voiceLib = voiceLib;
  }

  get enabled() {
    return this.config.musicEnabled !== false;
  }

  get maxQueue() {
    return Number(this.config.musicMaxQueue ?? 20);
  }

  /**
   * Bài ngắn hơn mức này thì phát **trực tiếp** từ link CDN (không tải file).
   * Mặc định **300 phút (5 giờ)** — bài dài hơn thì tải file rồi phát (an toàn hơn: link CDN của
   * YouTube chỉ sống ~6 giờ, stream quá lâu dễ đứt giữa bài). `0` = luôn tải file.
   */
  get streamMaxSeconds() {
    const minutes = Number(this.config.musicStreamMaxMinutes ?? 300);
    if (!Number.isFinite(minutes) || minutes <= 0) return 0;
    return minutes * 60;
  }

  /**
   * Độ dài tối đa của một bài (giây).
   *
   * **`0` = KHÔNG GIỚI HẠN** (mặc định) — sếp muốn phát cả video 5 tiếng, thậm chí dài hơn, đều
   * được. Mọi chỗ kiểm tra đều theo mẫu `maxSeconds > 0 && …` nên số 0 tự động là "không chặn".
   * Muốn chặn lại thì đặt `MUSIC_MAX_MINUTES` (VD `120`).
   */
  get maxSeconds() {
    const minutes = Number(this.config.musicMaxMinutes ?? 0);
    if (!Number.isFinite(minutes) || minutes <= 0) return 0;
    return minutes * 60;
  }

  /**
   * Nhịp (mili giây) tự kiểm tra "bài đã hết chưa" để sang bài kế tiếp.
   *
   * Vì sao cần: Discord **có lúc không phát sự kiện `idle`** (luồng mạng đứt lặng lẽ, hoặc
   * player đã idle trước khi kịp gắn handler) ⇒ hàng đợi đứng im, phải bấm Tạm dừng rồi Chạy tiếp
   * mới sang bài mới (đúng lỗi sếp báo). Quét trạng thái trình phát mỗi giây là chốt chắc chắn.
   */
  get advancePollMs() {
    const ms = Number(this.config.musicAdvancePollMs ?? 1000);
    if (!Number.isFinite(ms) || ms <= 0) return 1000;
    return Math.max(50, ms);
  }

  async #lib() {
    if (this.#voiceLib) return this.#voiceLib;
    this.#voiceLib = await import('@discordjs/voice');
    return this.#voiceLib;
  }

  status(guildId) {
    const session = this.#sessions.get(String(guildId));
    if (!session) return { current: null, tracks: [], channelId: null };
    return {
      current: session.current,
      tracks: session.tracks.map((track) => ({ ...track })),
      channelId: session.channelId,
    };
  }

  /**
   * Thêm một bài vào hàng đợi (và tự phát nếu đang rảnh).
   * @returns {Promise<{track: object, position: number}>}
   */
  async enqueue({
    guildId,
    guild,
    channelId,
    adapterCreator = null,
    textChannelId = null,
    url = null,
    savedItem = null,
    localFile = null,
    title = null,
    duration = 0,
    source = null,
    requesterId = null,
    requesterName = null,
  }) {
    if (!this.enabled) throw new MusicDisabledError('Tính năng phát nhạc đang tắt (`MUSIC_ENABLED=false`).');

    const parsed = localFile
      ? { ok: true, url: null, source: source ?? 'file' }
      : savedItem
        ? { ok: true, url: savedItem.sourceUrl ?? null, source: source ?? null }
        : parseMusicUrl(url);
    if (!parsed.ok) throw new Error(parsed.reason);

    const key = String(guildId);
    let session = this.#sessions.get(key);
    if (!session) {
      session = {
        guildId: key,
        guild,
        channelId: null,
        textChannelId: null,
        tracks: [],
        current: null,
        player: null,
        usingStay: false,
        stopped: false,
        playing: false,
        paused: false,
        offsetSeconds: 0,   // đã phát được bao nhiêu giây (mốc của lần play gần nhất)
        startedAt: null,    // lúc bắt đầu play (null khi tạm dừng)
        sourceFile: null,   // file gốc để tua
        playSeq: 0,         // tăng mỗi lần play lại => bỏ qua sự kiện 'idle' của bài cũ
      };
      this.#sessions.set(key, session);
    }

    const inQueue = session.tracks.length + (session.current ? 1 : 0);
    if (inQueue >= this.maxQueue) {
      throw new Error(`Hàng đợi đã đủ ${this.maxQueue} bài — chờ phát bớt rồi thêm.`);
    }

    const track = {
      url: parsed.url,
      source: source ?? parsed.source ?? null,
      title: title ?? savedItem?.title ?? null,
      duration: duration || savedItem?.duration || 0,
      uploader: savedItem?.uploader ?? null,
      // localRaw = file người dùng đưa (mp3/m4a…), chưa phải Ogg trong kho
      localPath: localFile ?? (savedItem ? this.library?.filePath(savedItem) ?? null : null),
      localRaw: Boolean(localFile),
      savedId: savedItem?.id ?? null,
      keepFile: Boolean(savedItem),
      requesterId,
      requesterName,
      textChannelId: textChannelId ?? session.textChannelId,
      // File người dùng đưa (đính kèm / link .mp3) là file tạm — phát xong phải xoá, đừng để đầy đĩa.
      files: localFile ? [localFile] : [],
    };
    session.tracks.push(track);
    session.textChannelId = track.textChannelId ?? session.textChannelId;

    if (!session.channelId) {
      session.channelId = String(channelId);
      session.adapterCreator = adapterCreator;
    }

    const position = session.tracks.length + (session.current ? 1 : 0);
    if (!session.playing) void this.#runQueue(session);
    return { track, position };
  }

  /** Bảo đảm đã có yt-dlp + ffmpeg (tải lần đầu nếu chưa). */
  async #ensureTools() {
    this.#ytdlp ??= await this.media.ensureYtDlp({
      binDir: path.join(path.dirname(this.musicDir), 'bin'),
      logger: this.logger,
    });
    this.#ffmpeg ??= await this.media.ensureFfmpeg({});
    return { ytdlp: this.#ytdlp, ffmpeg: this.#ffmpeg };
  }

  /**
   * Biến một link người dùng dán thành **danh sách** bài phát được.
   *
   * - Link file trực tiếp (.mp3/.m4a/…): tải về máy rồi phát.
   * - Spotify: chỉ lấy được **tên bài** (DRM) → tìm bản tương ứng trên SoundCloud.
   * - SoundCloud / Bandcamp: link playlist/set thì mở thành nhiều bài (tối đa 25).
   * - TikTok / Mixcloud / Audiomack: dùng nguyên link.
   *
   * @returns {Promise<Array<object>>} tham số để đưa vào `enqueue`
   */
  async resolveInputs(parsed, { limit = 25 } = {}) {
    if (!parsed?.ok) throw new Error(parsed?.reason ?? 'Link không hợp lệ.');
    const { ytdlp, ffmpeg } = await this.#ensureTools();

    // Người dùng gõ TÊN BÀI (không phải link): tìm trên SoundCloud, không có thì tìm YouTube.
    if (parsed.kind === 'search') {
      const query = String(parsed.query ?? '').trim();
      if (!query) throw new Error('Sếp chưa nhập tên bài.');

      const scResult = await this.#findOnSoundCloud(query, { ytdlp });
      if (scResult.hit) {
        this.logger?.info?.(`Nhạc: tìm "${query}" → SoundCloud: ${scResult.hit.candidate.url}`);
        return [
          {
            url: scResult.hit.candidate.url,
            source: 'soundcloud',
            title: scResult.hit.info?.title ?? scResult.hit.candidate.title ?? query,
          },
        ];
      }

      const found = await this.media.searchYouTube(ytdlp, query, { limit: 3 });
      const first = found[0] ?? null;
      if (!first) throw new Error(`Không tìm thấy bài nào khớp "${query}".`);
      this.logger?.info?.(`Nhạc: tìm "${query}" → YouTube: ${first.url}`);
      return [{ url: first.url, source: 'youtube', title: first.title ?? query, kind: 'stream' }];
    }

    if (parsed.kind === 'file') {
      const downloaded = await this.media.downloadDirectFile(parsed.url, { outDir: this.musicDir });
      const duration = await this.media.probeDurationSeconds(ffmpeg, downloaded.path).catch(() => 0);
      if (this.maxSeconds > 0 && duration > this.maxSeconds) {
        await removeQuietly(downloaded.path);
        throw new Error(`Bài dài ${formatDuration(duration)} — vượt giới hạn ${Math.round(this.maxSeconds / 60)} phút.`);
      }
      const name = decodeURIComponent(new URL(parsed.url).pathname.split('/').pop() || 'File nhạc');
      return [{ localFile: downloaded.path, title: name, duration, source: 'file' }];
    }

    if (parsed.source === 'spotify' || parsed.source === 'deezer') {
      const label = parsed.source === 'spotify' ? 'Spotify' : 'Deezer';
      let items;
      if (parsed.source === 'spotify') {
        if (typeof this.media.spotifyTracks === 'function') {
          items = await this.media.spotifyTracks(parsed.url, {
            clientId: this.config.spotifyClientId ?? null,
            clientSecret: this.config.spotifyClientSecret ?? null,
            maxTracks: limit,
          });
        } else {
          // Bản cũ chỉ đọc được tên bài đơn lẻ.
          const title = await this.media.spotifyTrackName(parsed.url);
          items = [{ title, artist: null, duration: 0, thumbnail: null }];
        }
      } else {
        items = await this.media.deezerTracks(parsed.url, { maxTracks: limit });
      }

      const inputs = [];
      const missing = [];
      let sawCandidates = false;
      for (const item of items.slice(0, limit)) {
        const query = [item.title, item.artist].filter(Boolean).join(' ');
        const result = await this.#findOnSoundCloud(query, { ytdlp });
        if (result.candidates > 0) sawCandidates = true;
        const hit = result.hit;
        if (!hit) {
          missing.push(query);
          continue;
        }
        inputs.push({
          url: hit.candidate.url,
          source: 'soundcloud',
          title: hit.info?.title ?? item.title,
          sourceLabel: label,
          thumbnail: item.thumbnail ?? null,
        });
        if (inputs.length >= limit) break;
      }

      if (!inputs.length) {
        const reason = sawCandidates
          ? 'các bản tìm được trên SoundCloud đều không phát được'
          : 'bot không tìm được bản này trên SoundCloud';
        throw new Error(
          `${label} chỉ cho lấy tên bài (DRM) — ${reason}` +
            (missing.length ? ` (đã thử: ${missing.slice(0, 3).join('; ')})` : '') +
            '. Sếp thử dán link SoundCloud của bài đó.',
        );
      }
      this.logger?.info?.(
        `Nhạc: ${label} → ${inputs.length} bài phát qua SoundCloud` +
          (missing.length ? ` (không tìm thấy ${missing.length} bài)` : '') +
          '.',
      );
      return inputs;
    }

    // Link danh sách (SoundCloud set, album Bandcamp, playlist YouTube…): xếp từng bài.
    if (['soundcloud', 'bandcamp', 'youtube', 'mixcloud', 'other'].includes(parsed.source)) {
      const looksLikeList = /\/(sets|album|playlist)\b|list=|[?&]list=/i.test(parsed.url);
      if (looksLikeList) {
        const urls = await this.media.expandPlaylistUrls(ytdlp, parsed.url, { limit });
        if (urls.length > 1) {
          this.logger?.info?.(`Nhạc: link danh sách → xếp ${urls.length} bài.`);
          return urls.map((url) => ({ url, source: parsed.source }));
        }
      }
    }

    return [{ url: parsed.url, source: parsed.source, kind: parsed.kind }];
  }

  /**
   * Tìm bản nhạc phát được trên SoundCloud cho một tên bài.
   * Thử lần lượt các bản khớp nhất — bản đầu có thể là DRM/preview nên tải lỗi.
   *
   * @returns {Promise<{candidate: object, info: object|null}|null>}
   */
  async #findOnSoundCloud(name, { ytdlp } = {}) {
    if (!name) return { hit: null, candidates: 0 };
    const search =
      this.media.searchSoundCloudCandidates ??
      (async (...args) => {
        const single = await this.media.searchSoundCloud(...args);
        return single ? [single] : [];
      });
    const ranked = rankSoundCloudCandidates(await search(ytdlp, name, { limit: 5 }), name);

    for (const candidate of ranked) {
      try {
        const info = await this.media.fetchInfo(ytdlp, candidate.url);
        return { hit: { candidate, info }, candidates: ranked.length };
      } catch (error) {
        this.logger?.warning?.(
          `Nhạc: bản SoundCloud "${candidate.title ?? candidate.url}" không phát được (${
            error?.message ?? error
          }) — thử bản khác.`,
        );
      }
    }
    return { hit: null, candidates: ranked.length };
  }

  /**
   * Nhận file nhạc người dùng đính kèm vào lệnh (`/nhac file:…`).
   * Tải về máy, đọc thời lượng rồi xếp vào hàng đợi như bài thường.
   */
  async enqueueAttachment({ attachment, ...rest }) {
    if (!attachment?.url) throw new Error('Không đọc được file đính kèm.');
    const size = Number(attachment.size ?? 0);
    if (size > 25 * 1024 * 1024) {
      throw new Error(`File ${(size / 1024 / 1024).toFixed(1)} MB — chỉ nhận tối đa 25 MB.`);
    }
    const { ffmpeg } = await this.#ensureTools();
    const downloaded = await this.media.downloadDirectFile(attachment.url, {
      outDir: this.musicDir,
      maxBytes: 25 * 1024 * 1024,
    });
    const duration = await this.media.probeDurationSeconds(ffmpeg, downloaded.path).catch(() => 0);
    if (this.maxSeconds > 0 && duration > this.maxSeconds) {
      await removeQuietly(downloaded.path);
      throw new Error(`File dài ${formatDuration(duration)} — vượt giới hạn ${Math.round(this.maxSeconds / 60)} phút.`);
    }
    const title = String(attachment.name ?? 'File nhạc').replace(/\.[a-z0-9]{1,5}$/i, '').slice(0, 200);
    return this.enqueue({
      ...rest,
      localFile: downloaded.path,
      title,
      duration,
      source: 'file',
    });
  }

  /** Danh sách bài đã lưu (mới nhất trước). */
  listSaved({ limit = 20 } = {}) {
    return this.library?.list({ limit }) ?? [];
  }

  /** Xoá một bài đã lưu. */
  async removeSaved(id) {
    if (!this.library) return null;
    return this.library.remove(id);
  }

  /**
   * Tải một link bài (YouTube, TikTok, SoundCloud…) và lưu vào kho nhạc (phát lại nhanh, không cần mạng).
   * @returns {Promise<object>} bản ghi bài đã lưu
   */
  async saveToLibrary({ url, savedBy = null }) {
    if (!this.enabled) throw new MusicDisabledError('Tính năng phát nhạc đang tắt (`MUSIC_ENABLED=false`).');
    if (!this.library) throw new Error('Kho nhạc chưa bật.');
    const parsed = parseMusicUrl(url);
    if (!parsed.ok) throw new Error(parsed.reason);

    this.#ytdlp ??= await this.media.ensureYtDlp({
      binDir: path.join(path.dirname(this.musicDir), 'bin'),
      logger: this.logger,
    });
    this.#ffmpeg ??= await this.media.ensureFfmpeg({});

    const info = await this.media.fetchInfo(this.#ytdlp, parsed.url);
    if (this.maxSeconds > 0 && info.duration > this.maxSeconds) {
      throw new Error(
        `Video dài ${formatDuration(info.duration)} — vượt giới hạn ${Math.round(this.maxSeconds / 60)} phút.`,
      );
    }

    const base = `lib-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const downloaded = await this.media.downloadAudio(this.#ytdlp, parsed.url, {
      outDir: this.musicDir,
      id: base,
    });
    const oggPath = path.join(this.musicDir, `${base}.ogg`);
    try {
      await this.media.transcodeToOgg(this.#ffmpeg, downloaded, oggPath);
      const item = await this.library.save({
        oggPath,
        title: info.title,
        uploader: info.uploader,
        duration: info.duration,
        sourceUrl: parsed.url,
        savedBy,
      });
      this.logger?.info?.(
        `Nhạc: đã lưu "${item.title}" (${item.id}, ${formatBytes(item.sizeBytes)}) vào kho.`,
      );
      return item;
    } finally {
      await this.media.removeQuietly?.(downloaded, oggPath);
    }
  }

  /** Vị trí đang phát (giây) của bài hiện tại. */
  position(guildId) {
    const session = this.#sessions.get(String(guildId));
    if (!session?.current) return 0;
    return this.#positionOf(session);
  }

  /**
   * Vị trí đang phát (giây).
   *
   * Ưu tiên `player.state.playbackDuration` — số giây **âm thanh đã thực sự phát** do thư viện
   * voice đếm. Đồng hồ treo tường chỉ là phương án dự phòng: nó tính cả lúc mạng/ffmpeg còn đang
   * đệm nên thanh tiến trình chạy nhanh hơn bài hát, càng về sau càng lệch.
   */
  #positionOf(session) {
    const base = Number(session.offsetSeconds) || 0;
    const duration = Number(session.current?.duration) || 0;
    const clamp = (value) => (duration > 0 ? Math.min(value, duration) : value);
    if (!session.startedAt || session.paused) return clamp(base);
    const playedMs = Number(session.player?.state?.playbackDuration) || 0;
    const reached = playedMs > 0 ? base + playedMs / 1000 : base + (Date.now() - session.startedAt) / 1000;

    // Âm thanh thật dài hơn thông tin bài (metadata hay bị thiếu vài giây) => nới thời lượng ra
    // cho khớp, để thanh tiến trình không "kịch trần" giữa bài.
    // Chỉ nới khi lệch ÍT (dưới 20% + 30 giây): lệch quá nhiều là số báo sai => kẹp lại như cũ.
    const believable = duration > 0 && reached > duration + 3 && reached <= duration * 1.2 + 30;
    if (believable) {
      const fixed = Math.ceil(reached);
      session.current.duration = fixed;
      this.logger?.info?.(
        `Nhạc: thời lượng thật dài hơn thông tin bài (${formatDuration(duration)} → ${formatDuration(fixed)}) — đã chỉnh để thanh tiến trình khớp.`,
      );
      return reached;
    }
    return clamp(reached);
  }

  /**
   * Tua tới một vị trí trong bài đang phát (thay cho thanh kéo của trình phát thật).
   * @returns {Promise<number|null>} vị trí mới (giây), hoặc null nếu không có bài nào.
   */
  async seek(guildId, seconds) {
    const session = this.#sessions.get(String(guildId));
    const track = session?.current;
    if (!track || !session.player) return null;
    if (!session.sourceFile && !session.sourceUrl) return null;

    const duration = Math.max(0, Number(track.duration) || 0);
    const wanted = Math.max(0, Math.round(Number(seconds) || 0));
    const target = duration ? Math.min(wanted, Math.max(0, duration - 2)) : wanted;

    await this.#startPlayback(session, track, target);
    this.logger?.info?.(`Nhạc: tua tới ${target}s bài "${track.title}" (${session.guildId}).`);
    return target;
  }

  /**
   * Tình trạng phát thật của server — dùng để phát hiện "trình phát đứng im".
   * @returns {{paused: boolean, position: number, status: string|null}|null} `null` nếu không có bài
   */
  playbackState(guildId) {
    const session = this.#sessions.get(String(guildId));
    if (!session?.current) return null;
    return {
      paused: Boolean(session.paused),
      position: this.#positionOf(session),
      status: session.player?.state?.status ?? null,
    };
  }

  /** Bài đang phát có đang tạm dừng không. */
  isPaused(guildId) {
    return Boolean(this.#sessions.get(String(guildId))?.paused);
  }

  /**
   * Tạm dừng bài đang phát (không đổi gì nếu đang dừng rồi).
   * Dùng cho chế độ tự dừng khi phòng vắng người — im lặng, không thông báo ra kênh chat.
   * @returns {boolean} vừa tạm dừng hay không
   */
  pause(guildId) {
    const session = this.#sessions.get(String(guildId));
    if (!session?.current || !session.player || session.paused) return false;
    session.offsetSeconds = this.#positionOf(session);
    session.startedAt = null;
    session.player.pause();
    session.paused = true;
    return true;
  }

  /**
   * Chạy tiếp bài đang tạm dừng (không đổi gì nếu đang chạy rồi).
   * @returns {boolean} vừa chạy tiếp hay không
   */
  resume(guildId) {
    const session = this.#sessions.get(String(guildId));
    if (!session?.current || !session.player || !session.paused) return false;
    session.player.unpause();
    session.paused = false;
    session.startedAt = Date.now();
    return true;
  }

  /**
   * Tạm dừng / tiếp tục bài đang phát.
   * @returns {'paused'|'resumed'|null} `null` nếu không có bài nào đang phát.
   */
  togglePause(guildId) {
    const session = this.#sessions.get(String(guildId));
    if (!session?.current || !session.player) return null;
    if (session.paused) {
      session.player.unpause();
      session.paused = false;
      session.startedAt = Date.now();
      return 'resumed';
    }
    session.offsetSeconds = this.#positionOf(session);
    session.startedAt = null;
    session.player.pause();
    session.paused = true;
    return 'paused';
  }

  /** Bỏ bài đang phát. */
  skip(guildId) {
    const session = this.#sessions.get(String(guildId));
    if (!session?.current) return false;
    // Bỏ bài khi đang tạm dừng thì bài kế tiếp phải phát thật, không được "dính" cờ tạm dừng.
    this.#clearStalePause(session);
    session.player?.stop(true);
    session.stream?.kill?.();
    session.stream = null;
    return true;
  }

  /** Dừng và xoá hàng đợi (vẫn ở trong kênh nếu đang treo 24/7). */
  async stop(guildId) {
    const key = String(guildId);
    const session = this.#sessions.get(key);
    if (!session) return false;
    session.stopped = true;
    session.tracks.length = 0;
    session.player?.stop(true);
    session.stream?.kill?.();
    session.stream = null;
    await this.#cleanupFiles(session);
    await this.#releaseVoice(session);
    this.#sessions.delete(key);
    return true;
  }

  /** Rời kênh thoại hoàn toàn (dùng cho `/nhac roi:true`). */
  async leave(guildId) {
    const key = String(guildId);
    const session = this.#sessions.get(key);
    await this.stop(guildId);
    return Boolean(session);
  }

  async destroyAll() {
    for (const key of [...this.#sessions.keys()]) {
      await this.stop(key).catch(() => {});
    }
  }

  // --- nội bộ ----------------------------------------------------------- //

  async #emit(type, payload = {}) {
    try {
      await this.notify?.(type, payload);
    } catch (error) {
      this.logger?.error?.(`Nhạc: không gửi được thông báo (${error?.message ?? error}).`);
    }
  }

  async #cleanupFiles(session, track = null) {
    if (track?.keepFile) {
      track.files = [];
      return;
    }
    const files = track
      ? [...(track.files ?? [])]
      : [...session.tracks.flatMap((item) => item.files ?? []), ...(session.current?.files ?? [])];
    if (track) track.files = [];
    await this.media.removeQuietly?.(...files);
  }

  async #ensureVoice(session) {
    const voice = await this.#lib();
    const stayChannel = this.voiceStay?.getChannelId?.() ?? null;

    if (stayChannel && this.voiceStay?.enabled) {
      // Đang treo 24/7: phát luôn trong kênh treo. QUAN TRỌNG: nếu bot đã ở đúng kênh và
      // đang không tự-tắt-tiếng thì dùng lại kết nối cũ — rời/vào lại mỗi bài sẽ khiến bot
      // nhảy ra vào liên tục.
      const existing = this.voiceStay.connection;
      const sameChannel = existing && String(this.voiceStay.joinedChannelId ?? '') === String(stayChannel);
      const status = existing?.state?.status ?? existing?.status ?? 'ready';
      // Dùng lại cả khi đang 'connecting' (Discord đã thấy bot trong kênh) — chỉ bỏ khi kết nối chết.
      const ready = Boolean(existing) && status !== 'destroyed' && status !== 'disconnected';
      if (sameChannel && ready && this.voiceStay.muted === false) {
        session.usingStay = true;
        return existing;
      }

      // Cần bỏ tự-tắt-tiếng (hoặc chưa ở trong kênh) => vào lại đúng MỘT lần.
      let connection = await this.voiceStay.join('phát nhạc', { selfDeaf: true, selfMute: false });
      if (connection && this.voiceStay.muted !== false) {
        // Có một lần vào kênh khác đang chạy song song (vd. bot vừa vào kênh treo) —
        // thử lại một lần để chắc chắn mic đã mở, nếu không nhạc sẽ không phát ra.
        connection = await this.voiceStay.join('phát nhạc (mở tiếng)', { selfDeaf: true, selfMute: false });
      }
      if (!connection) throw new Error('Bot chưa vào được kênh thoại để phát nhạc.');
      session.usingStay = true;
      return connection;
    }

    const existing = voice.getVoiceConnection?.(session.guildId);
    const currentChannel = existing?.joinConfig?.channelId;
    if (existing && String(currentChannel) === String(session.channelId)) {
      session.usingStay = false;
      return existing;
    }
    existing?.destroy?.();

    const connection = voice.joinVoiceChannel({
      channelId: String(session.channelId),
      guildId: session.guildId,
      adapterCreator: session.adapterCreator ?? session.guild?.voiceAdapterCreator,
      selfDeaf: true,
      selfMute: false,
      group: session.guildId,
    });
    session.usingStay = false;
    return connection;
  }

  async #releaseVoice(session) {
    if (session.usingStay) {
      // KHÔNG rời/vào lại: giữ nguyên kết nối (mic vẫn mở nhưng im lặng) để bot không
      // nhảy ra vào liên tục. Muốn tắt tiếng lại thì dùng `/treothoat` hoặc khởi động lại bot.
      this.logger?.info?.('Nhạc: hết hàng đợi — giữ nguyên kết nối treo 24/7.');
      return;
    }
    const voice = await this.#lib().catch(() => null);
    const connection = voice?.getVoiceConnection?.(session.guildId);
    connection?.destroy?.();
  }

  async #runQueue(session) {
    if (session.playing) return;
    session.playing = true;
    session.stopped = false;

    try {
      // Vòng ngoài: bài có thể được thêm ĐÚNG lúc hàng đợi vừa hết. Trước đây rơi vào khe này
      // là bài bị mất (phiên bị xoá) ⇒ bot "không tự phát bài trong hàng chờ".
      while (!session.stopped) {
        while (session.tracks.length && !session.stopped) {
          const track = session.tracks.shift();
          session.current = track;

          // Thi thoảng luồng mạng của nguồn (TikTok/YouTube) **đứt giữa bài** — thường sau
          // khoảng 1 phút: bài vẫn còn hàng chục phút mà bot coi như hết bài, hàng đợi báo
          // "hết" và im luôn (đúng lỗi sếp báo). Nên: đứt giữa bài thì NỐI LẠI từ đúng chỗ
          // đang phát, tối đa 3 lần; hết lượt mới bỏ bài.
          let attempt = 0;
          let finished = false;
          while (!session.stopped && !finished) {
            try {
              if (attempt === 0) {
                await this.#playTrack(session, track);
              } else if (attempt < MAX_STREAM_REJOINS - 1) {
                // Nối lại từ vị trí đã phát (mở luồng mới kèm mốc tua).
                session.sourceFile = session.sourceFile ?? track.localPath ?? null;
                await this.#startPlayback(session, track, this.#resumePoint);
              } else {
                // Đứt lần thứ 3: nguồn quá chập chờn ⇒ tải hẳn file rồi phát từ đĩa cho chắc,
                // vẫn vào đúng chỗ đang phát.
                track.forceDownload = true;
                this.logger?.warning?.(
                  `Nhạc: nguồn cắt luồng nhiều lần — tải hẳn file rồi phát tiếp từ ${formatDuration(
                    this.#resumePoint,
                  )}: "${track.title ?? ''}"`,
                );
                await this.#playTrack(session, track);
                await this.#startPlayback(session, track, this.#resumePoint);
              }
            } catch (error) {
              this.logger?.warning?.(`Nhạc: bỏ qua bài ${track.url} — ${error?.message ?? error}`);
              await this.#emit('error', {
                guildId: session.guildId,
                textChannelId: track.textChannelId,
                track,
                message: translateMusicError(error?.message ?? String(error)),
              });
              await this.#cleanupFiles(session, track);
              session.current = null;
              finished = true;
              break;
            }

            await this.#waitUntilFinished(session);

            const position = this.position(session.guildId);
            const duration = Number(track.duration) || 0;
            const cutShort =
              !session.paused && duration > 0 && position > 5 && position < duration - 10;
            if (!cutShort || attempt >= MAX_STREAM_REJOINS || session.stopped) {
              finished = true;
              break;
            }
            attempt += 1;
            this.#resumePoint = position;
            const why = session.stream?.stderrTail?.() ?? '';
            this.logger?.warning?.(
              `Nhạc: luồng đứt ở ${formatDuration(position)} / ${formatDuration(duration)} — ` +
                `nối lại từ chỗ đó (lần ${attempt}/${MAX_STREAM_REJOINS}): "${track.title ?? ''}"`,
              (why ? ` · lỗi nguồn: ${why.split('\n').slice(-2).join(' | ')}` : ''),
            );
            session.stream?.kill?.();
            session.stream = null;
          }

          session.stream?.kill?.();
          session.stream = null;
          await this.#cleanupFiles(session, track);
          session.current = null;
        }

        if (session.stopped) break;
        if (session.tracks.length) continue; // vừa có bài mới trong lúc chuyển bài

        await this.#emit('queueEnd', {
          guildId: session.guildId,
          textChannelId: session.textChannelId,
        });

        // Ai đó thêm bài ngay lúc bot vừa báo "hết hàng đợi" => phát luôn, đừng xoá phiên.
        if (session.stopped) break;
        if (session.tracks.length) continue;

        await this.#releaseVoice(session);
        // Chỉ xoá phiên khi chắc chắn không còn bài nào chờ.
        if (!session.stopped && !session.tracks.length) this.#sessions.delete(session.guildId);
        break;
      }
    } finally {
      session.playing = false;
    }
  }

  /**
   * Xoá cờ tạm dừng "dính" khi bắt đầu bài MỚI.
   *
   * Vì sao: cờ `session.paused` được giữ qua các bài. Một lần tạm dừng (kể cả tạm dừng oan do
   * phòng vắng) là mọi bài sau đều `play()` rồi `pause()` ngay ⇒ **im tiếng toàn bộ hàng đợi**
   * (lỗi thật đã xảy ra: gõ P! bài 1 rồi bài 2, cả hai bài không bài nào kêu).
   * Bài mới bắt đầu nghĩa là người dùng muốn nghe ⇒ luôn phát.
   */
  #clearStalePause(session) {
    if (!session?.paused) return false;
    session.paused = false;
    session.player?.unpause?.();
    return true;
  }

  async #playTrack(session, track) {
    const voice = await this.#lib();
    this.#clearStalePause(session);

    // File nhạc người dùng đưa (đính kèm hoặc link .mp3…): chuyển mã ngay sang Opus rồi phát.
    if (track.localPath && track.localRaw) {
      await this.#ensureVoice(session);
      track.title ??= path.basename(track.localPath);
      session.sourceUrl = null;
      session.sourceFile = track.localPath;
      if (!track.duration) {
        try {
          this.#ffmpeg ??= await this.media.ensureFfmpeg({});
          track.duration = await this.media.probeDurationSeconds(this.#ffmpeg, track.localPath);
        } catch {
          track.duration = 0;
        }
      }
      await this.#startPlayback(session, track, 0);
      this.logger?.info?.(
        `Nhạc: phát file \"${track.title}\" (${session.guildId}, ${formatDuration(track.duration)}).`,
      );
      await this.#emit('start', {
        guildId: session.guildId,
        textChannelId: track.textChannelId,
        track,
        queueLength: session.tracks.length,
        voiceChannelId: session.channelId,
      });
      return;
    }

    // Bài đã lưu trong kho => phát file có sẵn, không tải lại.
    if (track.localPath) {
      const connection = await this.#ensureVoice(session);
      session.player ??= voice.createAudioPlayer({
        behaviors: { noSubscriber: voice.NoSubscriberBehavior.Play },
      });
      const resource = voice.createAudioResource(this.media.openStream(track.localPath), {
        inputType: voice.StreamType.OggOpus,
      });
      connection.subscribe(session.player);
      session.player.play(resource);
      this.logger?.info?.(`Nhạc: phát bài đã lưu "${track.title}" (${session.guildId}).`);
      await this.#emit('start', {
        guildId: session.guildId,
        textChannelId: track.textChannelId,
        track,
        queueLength: session.tracks.length,
        voiceChannelId: session.channelId,
      });
      return;
    }
    this.#ytdlp ??= await this.media.ensureYtDlp({ binDir: path.join(path.dirname(this.musicDir), 'bin'), logger: this.logger });
    this.#ffmpeg ??= await this.media.ensureFfmpeg({});

    const startedAt = Date.now();
    // Dò 1 lần lấy CẢ thông tin bài + link CDN (thay vì 2 lần: info rồi link => chậm gấp đôi).
    const canStream =
      // Luồng nguồn đứt quá nhiều lần => tải hẳn file rồi phát từ đĩa (không còn phụ thuộc CDN).
      track.forceDownload !== true &&
      this.streamMaxSeconds > 0 &&
      STREAMING_SOURCES.has(track.source ?? 'tiktok') &&
      typeof this.media.resolveStreamSource === 'function' &&
      typeof this.media.openOpusStreamFromUrl === 'function';

    let streamSource = null;
    let info = null;
    if (canStream) {
      try {
        const lookupStarted = Date.now();
        streamSource = await this.media.resolveStreamSource(this.#ytdlp, track.url);
        info = streamSource.info;
        const lookupMs = Date.now() - lookupStarted;
        // Dò lâu bất thường (mạng chậm / TikTok bắt xác minh) — ghi lại để khỏi tưởng bot treo.
        if (lookupMs >= 5000) {
          this.logger?.warning?.(
            `Nhạc: dò link nhạc hơi lâu (${(lookupMs / 1000).toFixed(1)}s) — mạng chậm hoặc nguồn đang bắt xác minh.`,
          );
        }
      } catch (error) {
        this.logger?.warning?.(
          `Nhạc: chưa lấy được link phát trực tiếp (${error?.message ?? error}) — tải file như thường.`,
        );
      }
    }
    info ??= await this.media.fetchInfo(this.#ytdlp, track.url);
    track.title = info.title;
    track.duration = info.duration;
    track.uploader = info.uploader;
    track.thumbnail = info.thumbnail ?? null;

    if (this.maxSeconds > 0 && track.duration > this.maxSeconds) {
      throw new Error(
        `Video dài ${formatDuration(track.duration)} — vượt giới hạn ${Math.round(this.maxSeconds / 60)} phút.`,
      );
    }

    const base = `${session.guildId}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    // Video dài tải lâu — nhắc một câu để sếp không tưởng bot treo.
    const slowTimer = this.timers.setTimeout(() => {
      void this.#emit('downloading', {
        guildId: session.guildId,
        textChannelId: track.textChannelId,
        track,
      });
    }, 3000);
    slowTimer?.unref?.();

    // Vào kênh thoại SONG SONG với lúc tải nhạc — trước đây bot tải xong, chuyển mã xong mới
    // vào kênh nên thời gian chờ bị cộng dồn.
    const connectionPromise = this.#ensureVoice(session);
    connectionPromise.catch(() => {}); // tránh unhandled rejection nếu tải nhạc lỗi trước

    // --- Phát TRỰC TIẾP (không tải file) cho bài ngắn: có tiếng sau 1–3 giây ---
    const streamable =
      Boolean(streamSource) && (!track.duration || track.duration <= this.streamMaxSeconds);

    if (streamable) {
      try {
        await connectionPromise;
        session.sourceFile = null;
        session.sourceUrl = streamSource.streamUrl;
        await this.#startPlayback(session, track, 0);
        if (slowTimer) this.timers.clearTimeout(slowTimer);
        this.logger?.info?.(
          `Nhạc: đang phát trực tiếp \"${track.title}\" (${session.guildId}) — chờ ${(
            (Date.now() - startedAt) / 1000
          ).toFixed(1)}s, không tải file.`,
        );
        await this.#emit('start', {
          guildId: session.guildId,
          textChannelId: track.textChannelId,
          track,
          queueLength: session.tracks.length,
          voiceChannelId: session.channelId,
        });
        return;
      } catch (error) {
        this.logger?.warning?.(
          `Nhạc: phát trực tiếp không được (${error?.message ?? error}) — chuyển sang tải file.`,
        );
      }
    }

    let downloaded;
    try {
      downloaded = await this.media.downloadAudio(this.#ytdlp, track.url, {
        outDir: this.musicDir,
        id: base,
      });
    } finally {
      if (slowTimer) this.timers.clearTimeout(slowTimer);
    }
    track.files.push(downloaded);
    const downloadedMs = Date.now() - startedAt;

    await connectionPromise;

    track.fileBase = base;
    session.sourceUrl = null;
    session.sourceFile = downloaded;
    await this.#startPlayback(session, track, 0);

    this.logger?.info?.(
      `Nhạc: đang phát "${track.title}" (${session.guildId}) — chờ ${(
        (Date.now() - startedAt) / 1000
      ).toFixed(1)}s (tải ${(downloadedMs / 1000).toFixed(1)}s).`,
    );
    await this.#emit('start', {
      guildId: session.guildId,
      textChannelId: track.textChannelId,
      track,
      queueLength: session.tracks.length,
      voiceChannelId: session.channelId,
    });
  }

  /**
   * Bắt đầu (hoặc phát lại từ `startSeconds`) bài hiện tại.
   *
   * Tua = tắt luồng ffmpeg cũ rồi mở luồng mới có `-ss`. Nhờ vậy bài đã tải vẫn phát ngay,
   * không phải chờ chuyển mã lại cả bài.
   */
  async #startPlayback(session, track, startSeconds = 0) {
    const voice = await this.#lib();
    const streamUrl = session.sourceUrl ?? null;
    const source = session.sourceFile ?? track.localPath ?? null;
    if (!streamUrl && !source) throw new Error('Không rõ nguồn để phát.');

    // tắt luồng đang chạy (nếu có) trước khi mở luồng mới
    session.stream?.kill?.();
    session.stream = null;

    const connection = await this.#ensureVoice(session);
    if (!session.player) {
      session.player = voice.createAudioPlayer({
        behaviors: { noSubscriber: voice.NoSubscriberBehavior.Play },
      });
      // Nghe lỗi SUỐT VÒNG ĐỜI trình phát: giữa hai bài không có ai nghe, mà trình phát bắn
      // 'error' lúc không có listener thì Node **ném văng cả tiến trình** (bot chết, hàng đợi im).
      session.player.on?.('error', (error) => {
        this.logger?.warning?.(`Nhạc: trình phát báo lỗi — ${error?.message ?? error}`);
      });
    }

    let resourceStream = null;
    let handle = null;

    // 1) Phát trực tiếp từ CDN (không có file trên đĩa)
    if (streamUrl && typeof this.media.openOpusStreamFromUrl === 'function') {
      try {
        this.#ffmpeg ??= await this.media.ensureFfmpeg({});
      } catch {
        this.#ffmpeg = null;
      }
      if (this.#ffmpeg) {
        handle = await this.media.openOpusStreamFromUrl(this.#ffmpeg, streamUrl, {
          startSeconds,
          // TikTok chỉ cho tải khi có Referer của nó; CDN của YouTube thì ngược lại — không gửi.
          referer: (track.source ?? 'tiktok') === 'tiktok' ? 'https://www.tiktok.com/' : null,
        });
        resourceStream = handle?.stream ?? null;
      }
      if (!resourceStream) {
        throw new Error(
          `Không mở được luồng phát trực tiếp từ ${track.source === 'youtube' ? 'YouTube' : 'TikTok'} — thử lại hoặc dùng link khác.`,
        );
      }
    }

    // 2) Phát từ file đã tải (hoặc bài trong kho)
    if (!resourceStream && typeof this.media.openOpusStream === 'function') {
      try {
        this.#ffmpeg ??= await this.media.ensureFfmpeg({});
      } catch {
        this.#ffmpeg = null;
      }
      if (this.#ffmpeg) {
        handle = this.media.openOpusStream(this.#ffmpeg, source, { startSeconds });
        resourceStream = handle?.stream ?? null;
      }
    }

    if (!resourceStream) {
      if (startSeconds > 0) {
        throw new Error('Máy chưa có ffmpeg nên chưa tua được (vẫn phát bình thường từ đầu).');
      }
      // Không mở được luồng: quay lại cách cũ — chuyển mã ra file rồi phát.
      const oggPath = path.join(this.musicDir, `${track.fileBase ?? `track-${Date.now()}`}.ogg`);
      await this.media.transcodeToOgg(this.#ffmpeg ?? 'ffmpeg', source, oggPath);
      track.files.push(oggPath);
      resourceStream = this.media.openStream(oggPath);
    } else {
      session.stream = handle;
    }

    session.playSeq += 1;
    session.offsetSeconds = Math.max(0, Number(startSeconds) || 0);
    session.startedAt = Date.now();

    const resource = voice.createAudioResource(resourceStream, {
      inputType: voice.StreamType.OggOpus,
    });
    connection.subscribe(session.player);
    session.player.play(resource);
    if (session.paused) {
      session.player.pause?.();
    } else if (session.player.state?.status === 'paused') {
      // Discord có lúc để player ở trạng thái 'paused' (autopause/tạm dừng cũ) ⇒ bài phát mà
      // không ra tiếng, phải bấm Tạm dừng → Chạy tiếp mới kêu. Gỡ ngay.
      session.player.unpause?.();
    }
    return connection;
  }

  /**
   * Chờ bài hiện tại kết thúc.
   *
   * Ba lớp, vì sự kiện `idle` của Discord **không đáng tin tuyệt đối**:
   * 1. Kiểm tra ngay khi vào: player đã idle / đã phát hết số giây của bài chưa (kịp lúc thì
   *    không cần chờ — trước đây gắn handler sau khi player đã idle là mất luôn sự kiện).
   * 2. Nghe sự kiện `idle` / `error` như bình thường.
   * 3. Quét trạng thái mỗi `advancePollMs`: có bài đang phát, không ai bấm tạm dừng, mà player
   *    báo `idle` hoặc đã phát đủ số giây ⇒ coi như hết bài, sang bài kế. Nhờ lớp này bot **không
   *    còn đứng im chờ sếp bấm Tạm dừng → Chạy tiếp** mới chịu phát bài tiếp theo.
   */
  #waitUntilFinished(session) {
    const player = session.player;
    if (!player) return Promise.resolve();

    const seqNow = session.playSeq;
    /** Bài đã kết thúc chưa (theo trạng thái trình phát, không chỉ theo sự kiện). */
    const ended = () => {
      if (session.playSeq !== seqNow) return false; // vừa tua/phát lại => đang chạy bài mới
      const status = player.state?.status;
      if (status === 'idle') return true;
      const duration = Number(session.current?.duration) || 0;
      const playedMs = Number(player.state?.playbackDuration) || 0;
      return duration > 0 && playedMs > 0 && playedMs >= duration * 1000 - 500;
    };

    if (ended()) return Promise.resolve();

    const setIntervalFn = this.timers.setInterval ?? setInterval;
    const clearIntervalFn = this.timers.clearInterval ?? clearInterval;

    return new Promise((resolve) => {
      let timer = null;
      let poll = null;
      let seq = session.playSeq;
      let finished = false;
      const done = () => {
        if (finished) return;
        finished = true;
        player.off?.('idle', onIdle);
        player.off?.('error', onError);
        if (timer) this.timers.clearTimeout(timer);
        if (poll) clearIntervalFn(poll);
        resolve();
      };
      // Vừa tua bài => trình phát phát lại từ vị trí mới; sự kiện 'idle' của bản cũ phải bỏ qua,
      // nếu không hàng đợi tưởng bài đã hết và nhảy sang bài tiếp theo.
      const onIdle = () => {
        if (session.playSeq !== seq) {
          seq = session.playSeq;
          return;
        }
        done();
      };
      const onError = (error) => {
        this.logger?.warning?.(`Nhạc: lỗi khi phát — ${error?.message ?? error}`);
        done();
      };
      player.on?.('idle', onIdle);
      player.on?.('error', onError);

      // Quét định kỳ: lưới an toàn khi Discord im lặng không phát sự kiện 'idle'.
      let lastPlayedMs = -1;
      let lastProgressAt = Date.now();
      let nudged = false;
      poll = setIntervalFn(() => {
        if (session.playSeq !== seq) {
          seq = session.playSeq;
          lastPlayedMs = -1;
          lastProgressAt = Date.now();
          nudged = false;
          return;
        }
        if (ended()) {
          this.logger?.info?.('Nhạc: bài đã hết (không có sự kiện idle) — tự sang bài kế tiếp.');
          done();
          return;
        }

        // Bài "treo": không bấm tạm dừng, mà số giây đã phát KHÔNG nhích (luồng mạng chết lặng)
        // ⇒ hết sức đẩy rồi mới bỏ, để hàng đợi không đứng im chờ người bấm nút.
        const status = player.state?.status;
        if (session.paused || status === 'paused') {
          lastProgressAt = Date.now();
          return;
        }
        const playedMs = Number(player.state?.playbackDuration) || 0;
        if (playedMs !== lastPlayedMs) {
          lastPlayedMs = playedMs;
          lastProgressAt = Date.now();
          nudged = false;
          return;
        }
        const stalledMs = Date.now() - lastProgressAt;
        if (!nudged && stalledMs > 25_000) {
          nudged = true;
          this.logger?.warning?.(
            `Nhạc: bài "${session.current?.title ?? ''}" không nhích được 25 giây — thử đẩy lại.`,
          );
          player.unpause?.();
        }
        if (stalledMs > 60_000) {
          this.logger?.warning?.(
            `Nhạc: bài "${session.current?.title ?? ''}" treo quá 60 giây — bỏ để phát bài kế tiếp.`,
          );
          done();
        }
      }, this.advancePollMs);
      poll?.unref?.();

      // Chốt an toàn cuối: trình phát chết im lặng thì vẫn sang bài tiếp theo.
      // Độ dài để canh = giới hạn cấu hình, hoặc (khi KHÔNG giới hạn) chính độ dài bài + 5 phút.
      // Trước đây công thức cộng thẳng `maxSeconds` nên khi mở vô hạn (0) nó thành 5 phút và
      // cắt ngang mọi bài dài.
      const capSeconds = this.maxSeconds > 0 ? this.maxSeconds : Number(session.current?.duration) || 0;
      const limitMs = capSeconds > 0 ? (capSeconds + 300) * 1000 : 0;
      if (limitMs > 0) {
        timer = this.timers.setTimeout(done, limitMs);
        timer?.unref?.();
      }
    });
  }
}
