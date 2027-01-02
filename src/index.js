#!/usr/bin/env node
/**
 * Entry point bot Discord — mention @user để xem hồ sơ tài khoản chi tiết.
 *
 * Chạy:  npm start        (hoặc: node src/index.js)
 * Panel hosting (Botkeep…): startup command `npm start`, secret đặt ở Environment.
 */

import process from 'node:process';
import { createServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ActivityType,
  AttachmentBuilder,
  Client,
  Events,
  GatewayIntentBits,
  MessageType,
  PermissionFlagsBits,
} from 'discord.js';

import {
  CONTEXT_MENU_NAME,
  commandData,
  handleInteraction,
  handleLibraryCommand,
  handleMusicCommand,
} from './commands.js';
import { ConfigError, fromEnv, loadDotenv, loadTokenFile, redactConfig } from './config.js';
import {
  buildErrorEmbed,
  buildHelpEmbed,
  buildMusicButtons,
  buildMusicSeekMenu,
  buildNowPlayingEmbed,
  buildSuccessEmbed,
  buildVoiceEventEmbed,
} from './embeds.js';
import { GitHubClient } from './github.js';
import { MAX_TARGETS_PER_MESSAGE, renderProfile } from './render.js';
import { VOICE_AUDIT, lookupVoiceAction } from './audit.js';
import { acquireLock } from './lock.js';
import { SettingsStore } from './settings.js';
import { PendingVoiceActions } from './voiceActions.js';
import { VoiceStay } from './voiceStay.js';
import { MusicPlayer } from './music.js';
import { MUSIC_PREFIXES, MessageMusicInteraction, parseMusicPrefixCommand } from './musicPrefix.js';
import { MusicCardAnchors, deleteCardReply, editCardReply } from './musicCard.js';
import { MusicNotices } from './musicNotice.js';
import { countHumans, countHumansFromVoiceStates, decideAutoPause } from './autoPause.js';
import { sendWithFallback } from './musicNotify.js';
import { renderProgressBarPng } from './progressImage.js';
import { renderProgressGif } from './progressGif.js';
import { MusicLibrary } from './musicLibrary.js';
import { checkMediaTools, ensureYtDlp } from './media.js';
import { AccountStore, StoreError } from './store.js';
import { VoiceTracker, planVoiceSync } from './voice.js';

const PREFIX_FOLLOW_CHARS = new Set([' ', '\n', '<']);

// --------------------------------------------------------------------------- //
// Logging (ra stdout để panel hiện trong Console)
// --------------------------------------------------------------------------- //
const LEVELS = { CRITICAL: 0, ERROR: 1, WARNING: 2, INFO: 3, DEBUG: 4 };

function createLogger(level = 'INFO') {
  const threshold = LEVELS[String(level).toUpperCase()] ?? LEVELS.INFO;
  const stamp = () => new Date().toTimeString().slice(0, 8);
  const emit = (name, write) => (message) => {
    if (LEVELS[name] <= threshold) write(`${stamp()} | ${name.padEnd(7)} | accountbot | ${message}`);
  };
  return {
    critical: emit('CRITICAL', console.error),
    error: emit('ERROR', console.error),
    warning: emit('WARNING', console.warn),
    info: emit('INFO', console.log),
    debug: emit('DEBUG', console.log),
  };
}

/** Tin nhắn có bắt đầu bằng tiền tố lệnh? (tránh khớp "!information") */
export function matchesPrefix(content, prefix) {
  const text = String(content ?? '');
  if (!text.startsWith(prefix)) return false;
  const rest = text.slice(prefix.length);
  if (rest === '') return true;
  if (PREFIX_FOLLOW_CHARS.has(rest[0])) return true;
  return rest.trim() === '';
}

export function buildIntents(config) {
  const intents = [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers, // cần cho vai trò / ngày vào server
    GatewayIntentBits.GuildMessages,
  ];
  // Cần đọc nội dung tin nhắn khi: bot trả lời theo mention, HOẶC có lệnh nhạc gõ chữ (`P!`).
  if (config.mentionTrigger !== 'off' || (config.musicPrefixes ?? []).length) {
    intents.push(GatewayIntentBits.MessageContent);
  }
  // Kênh thoại luôn được theo dõi (intent thường, không cần bật ở Portal).
  intents.push(GatewayIntentBits.GuildVoiceStates);
  if (config.presenceIntent) intents.push(GatewayIntentBits.GuildPresences);
  return intents;
}

// --------------------------------------------------------------------------- //
// Đăng ký lệnh slash
// --------------------------------------------------------------------------- //

/**
 * Xoá sạch lệnh slash TOÀN CỤC của ứng dụng.
 *
 * Vì sao: Discord gộp lệnh guild + lệnh global vào cùng một menu `/`, nên nếu tồn tại cả hai thì
 * mỗi lệnh hiện **2 lần** (đúng lỗi "mỗi lệnh đều có 1 lệnh giống nhau").
 *
 * @returns {Promise<{ok: boolean, left: number|null}>} `left` = số lệnh toàn cục còn lại
 */
export async function clearGlobalCommands(
  client,
  { logger = null, attempts = 3, delayMs = 2000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {},
) {
  const app = client.application ?? (await client.application?.fetch?.().catch(() => null));
  const registry = app?.commands;
  if (!registry?.set) {
    logger?.warning?.('Không truy cập được danh sách lệnh toàn cục để dọn (client.application thiếu).');
    return { ok: false, left: null };
  }

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      await registry.set([]);
    } catch (error) {
      logger?.warning?.(`Xoá lệnh toàn cục lỗi (lần ${attempt}): ${error.message}`);
    }
    // Đọc lại để chắc chắn Discord đã xoá
    let left = null;
    try {
      const list = await registry.fetch?.();
      if (list?.size !== undefined) left = list.size;
      else if (Array.isArray(list)) left = list.length;
    } catch {
      left = null;
    }
    if (left === null) return { ok: true, left: null };
    if (left === 0) return { ok: true, left: 0 };
    if (attempt < attempts) await sleep(delayMs);
  }
  return { ok: false, left: null };
}

/**
 * Đăng ký lệnh slash với Discord.
 *
 * - Có `guildId`: chỉ đăng ký cho server đó (hiện ngay).
 * - Không có: đăng ký cho **mọi server bot đang ở** (hiện ngay, không phải chờ Discord).
 * - Cả hai trường hợp đều **XOÁ bản toàn cục** để không bị trùng lệnh.
 *
 * Server mới được mời vào thì bot đăng ký ngay qua sự kiện `guildCreate`, nên không cần bản
 * toàn cục nữa.
 *
 * @returns {Promise<{count: number, scopes: string[], globalCleared: boolean,
 *   globalLeft: number|null, message: string}>}
 */
export async function registerSlashCommands({ client, guildId = null, logger = null, data = null }) {
  const commands = data ?? commandData();
  const scopes = [];
  let count = commands.length;

  if (guildId) {
    const guild = await client.guilds.fetch(String(guildId));
    count = (await guild.commands.set(commands)).size;
    scopes.push(`guild ${guildId}`);
  } else {
    const guilds = [...(client.guilds?.cache?.values?.() ?? [])];
    for (const guild of guilds) {
      try {
        count = (await guild.commands.set(commands)).size;
        scopes.push(guild.name ?? guild.id);
      } catch (error) {
        logger?.warning?.(`Không đồng bộ được lệnh cho server ${guild.name ?? guild.id}: ${error.message}`);
      }
    }
  }

  const global = await clearGlobalCommands(client, { logger });
  const names = guildId
    ? `guild ${guildId}`
    : [...(client.guilds?.cache?.values?.() ?? [])].map((guild) => guild.name).filter(Boolean).join(', ') ||
      'chưa có server nào';

  return {
    count,
    scopes,
    globalCleared: global.ok,
    globalLeft: global.left,
    message:
      `Đã đồng bộ ${count} lệnh vào ${names} (hiện ngay)` +
      (count < MIN_COMMAND_COUNT ? ` — THIẾU LỆNH (bản cũ?): bản mới có ${MIN_COMMAND_COUNT} lệnh` : '') +
      (global.ok
        ? ` · lệnh toàn cục: ${global.left === null ? 'đã xoá' : `${global.left} lệnh còn lại`} (không còn trùng)`
        : ' · CHƯA XOÁ ĐƯỢC lệnh toàn cục — menu / có thể vẫn bị trùng'),
  };
}

/** Số lệnh của bản hiện tại — dùng để phát hiện bot đang chạy code cũ. */
export const MIN_COMMAND_COUNT = 11;

// --------------------------------------------------------------------------- //
// Bot
// --------------------------------------------------------------------------- //
export class AccountBot {
  constructor(config) {
    this.config = config;
    this.logger = createLogger(config.logLevel);
    this.client = new Client({
      intents: buildIntents(config),
      allowedMentions: { parse: [], repliedUser: false },
      presence: {
        status: 'online',
        activities: [{ name: '@user để xem hồ sơ', type: ActivityType.Watching }],
      },
    });
    this.store = new AccountStore(config.dataPath);
    this.github = config.githubEnrich ? new GitHubClient({ token: config.githubToken }) : null;
    this.cooldowns = new Map();
    // Tin nhắn "đang phát" theo guild — để cập nhật thanh tiến trình định kỳ.
    this.nowPlaying = new Map();
    // Tin nhắn trả lời /nhac của từng server — sửa nó thành thẻ điều khiển khi bài bắt đầu phát.
    this.musicCardAnchors = new MusicCardAnchors();
    // Server nào đang bị bot TỰ tạm dừng vì phòng vắng người (để tự chạy lại khi có người vào).
    this.autoPaused = new Set();
    // Lúc bài bắt đầu phát — trong vài giây đầu KHÔNG tự tạm dừng (xem #syncAutoPause).
    this.trackStartedAt = new Map();
    // Tin nhắn tạm "⏳ Vẫn đang tải nhạc" theo guild — xoá ngay khi thẻ nhạc hiện ra.
    this.musicNotices = new MusicNotices({
      logger: this.logger,
      fetchChannel: (id) => this.client.channels.fetch(String(id)),
    });
    // Luôn ghi nhận kênh thoại; VOICE_LOG=false chỉ tắt phần gửi thông báo ra kênh chat.
    this.voice = new VoiceTracker({ path: config.voiceLogPath, maxDays: config.voiceLogMaxDays });
    this.settings = new SettingsStore({ path: config.settingsPath });
    this.voiceActions = new PendingVoiceActions();
    // Treo 24/7: kênh lấy từ /treothoat (settings) hoặc VOICE_STAY_CHANNEL_ID
    this.voiceStay = new VoiceStay({
      client: this.client,
      logger: this.logger,
      selfDeaf: config.voiceStaySelfDeaf,
      selfMute: config.voiceStaySelfMute,
      getChannelId: () => {
        if (!config.voiceStayEnabled) return null;
        return this.settings?.get('stayChannelId') ?? config.voiceStayChannelId ?? null;
      },
    });
    // Kho nhạc đã lưu (phát lại không cần tải lại)
    this.musicLibrary = new MusicLibrary({
      dir: config.musicLibraryDir,
      maxItems: config.musicLibraryMax,
    });
    // Phát nhạc trong kênh thoại (YouTube, TikTok, SoundCloud, Spotify…)
    this.music = new MusicPlayer({
      client: this.client,
      logger: this.logger,
      config,
      voiceStay: this.voiceStay,
      library: this.musicLibrary,
      notify: (type, payload) => this.#onMusicEvent(type, payload),
    });
    this.ctx = {
      client: this.client,
      store: this.store,
      config,
      github: this.github,
      voice: this.voice,
      settings: this.settings,
      voiceActions: this.voiceActions,
      voiceStay: this.voiceStay,
      music: this.music,
      musicLibrary: this.musicLibrary,
      musicCardAnchors: this.musicCardAnchors,
      logger: this.logger,
    };
    this.#wireEvents();
  }

  #wireEvents() {
    this.client.once(Events.ClientReady, () => this.#onReady());
    // Được mời vào server mới => đăng ký lệnh ngay cho server đó.
    this.client.on(Events.GuildCreate, (guild) => {
      guild.commands
        .set(commandData())
        .then(() => this.logger.info(`Đã đồng bộ lệnh cho server mới: ${guild.name}`))
        .catch((error) =>
          this.logger.warning(`Không đồng bộ được lệnh cho ${guild.name}: ${error.message}`),
        );
    });
    this.client.on(Events.InteractionCreate, (interaction) => {
      handleInteraction(interaction, this.ctx).catch((error) =>
        this.logger.error(`Lỗi interaction: ${error.stack ?? error}`),
      );
    });
    this.client.on(Events.MessageCreate, (message) => {
      this.#onMessage(message).catch((error) =>
        this.logger.error(`Lỗi xử lý tin nhắn: ${error.stack ?? error}`),
      );
    });
    this.client.on(Events.Error, (error) => this.logger.error(`Lỗi client: ${error.message}`));
    this.client.on(Events.Warn, (info) => this.logger.warning(`Cảnh báo client: ${info}`));

    // Chẩn đoán rớt kết nối: in rõ lý do để không phải đoán.
    this.client.on(Events.ShardError, (error, shardId) =>
      this.logger.error(`Shard ${shardId} lỗi websocket: ${error?.stack ?? error}`),
    );
    this.client.on(Events.ShardDisconnect, (event, shardId) =>
      this.logger.warning(
        `Shard ${shardId} mất kết nối: code ${event?.code ?? '?'} ${event?.reason ? `(${event.reason})` : ''}`,
      ),
    );
    this.client.on(Events.ShardReconnecting, (shardId) => this.logger.info(`Shard ${shardId} đang kết nối lại...`));
    this.client.on(Events.ShardResume, (shardId, replayed) =>
      this.logger.info(`Shard ${shardId} đã kết nối lại (replay ${replayed} sự kiện)`),
    );
    this.client.on(Events.VoiceStateUpdate, (oldState, newState) => {
      this.#onVoiceState(oldState, newState).catch((error) =>
        this.logger.error(`Lỗi xử lý voice state: ${error.stack ?? error}`),
      );
    });
    this.client.on(Events.Invalidated, () =>
      this.logger.critical('Phiên đăng nhập bị Discord vô hiệu hoá (Invalidated) — token đã bị Reset?'),
    );
  }

  /**
   * Sau khi bot online: những ai ĐANG ở trong kênh thoại thì mở phiên cho họ.
   * Không có bước này, người vào kênh từ trước khi bot restart sẽ không được tính.
   */
  async #syncVoiceStates() {
    if (!this.voice) return;
    try {
      const plan = planVoiceSync(this.client.guilds.cache.values(), this.voice, this.config.guildId);
      for (const item of plan) {
        await this.voice.recordJoin({ ...item, reason: 'sync' });
      }
      if (plan.length) {
        this.logger.info(`Voice log: nhận lại ${plan.length} người đang ở trong kênh thoại.`);
      }
    } catch (error) {
      this.logger.warning(`Không đồng bộ được trạng thái kênh thoại: ${error.message}`);
    }
  }

  // --- tự tạm dừng khi phòng vắng --------------------------------------- //
  /**
   * Chỉ còn mình bot trong kênh thoại => **tự tạm dừng** bài đang phát; có người vào => tự chạy
   * tiếp đúng chỗ cũ. Hoàn toàn im lặng: không gửi tin nhắn "đã dừng"/"đã chạy lại".
   *
   * Chỉ tự chạy lại bài do CHÍNH bot tạm dừng — nếu sếp tự bấm "Tạm dừng" thì vẫn giữ nguyên.
   *
   * @returns {Promise<'pause'|'resume'|'forget'|null>} việc vừa làm
   */
  async #syncAutoPause(guildId, { confirm = true } = {}) {
    const key = String(guildId ?? '');
    const music = this.music;
    if (!music || !key) return null;
    if (this.config.musicAutoPauseAlone === false) return null; // sếp tắt tính năng này

    const status = music.status?.(key) ?? null;
    const hasTrack = Boolean(status?.current);
    const autoPaused = this.autoPaused.has(key);
    if (!hasTrack) {
      if (autoPaused) this.autoPaused.delete(key);
      this.trackStartedAt.delete(key);
      return autoPaused ? 'forget' : null;
    }

    // Vừa bắt đầu phát chưa tới 10 giây: chưa tạm dừng (cache thành viên có thể còn trễ).
    // Đây là lỗi thật đã gặp: pause ngay lúc vừa gọi play() làm trình phát đứng im vĩnh viễn.
    const startedAt = Number(this.trackStartedAt.get(key)) || 0;
    if (!autoPaused && startedAt && Date.now() - startedAt < 10_000) return null;

    const humans = this.#countHumansIn(status.channelId, key);
    if (humans === null) return null; // chưa có dữ liệu kênh — lần cập nhật sau kiểm lại

    if (humans <= 0 && !autoPaused) {
      // Đếm ra 0 người: kiểm lại một nhịp nữa rồi mới dừng — tránh dừng oan khi cache trễ
      // (sếp vẫn đang trong kênh mà bot tưởng vắng, dẫn tới im tiếng cả hàng đợi).
      if (confirm) {
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, 1500);
          timer?.unref?.();
        });
        const recheck = this.#countHumansIn(status.channelId, key);
        if (recheck === null || recheck > 0) return null;
      }
    }

    const action = decideAutoPause({ humans, hasTrack, autoPaused });

    if (action === 'pause') {
      if (music.pause(key)) {
        this.autoPaused.add(key);
        this.logger.info?.(
          `Nhạc: kênh thoại chỉ còn bot — tự TẠM DỪNG "${status.current?.title ?? 'bài này'}" ` +
            '(im lặng, không thông báo ra kênh chat).',
        );
        return 'pause';
      }
      return null;
    }

    if (action === 'resume') {
      if (music.resume(key)) {
        this.autoPaused.delete(key);
        this.logger.info?.(
          `Nhạc: có người vào lại kênh thoại (${humans}) — tự CHẠY TIẾP "${status.current?.title ?? 'bài này'}".`,
        );
        return 'resume';
      }
      this.autoPaused.delete(key);
      return null;
    }

    if (action === 'forget') {
      this.autoPaused.delete(key);
      return 'forget';
    }
    return null;
  }

  /**
   * Đếm số NGƯỜI (không tính bot) trong kênh thoại.
   *
   * Ưu tiên `guild.voiceStates` — dữ liệu thô từ gateway, có ngay khi có người vào/ra. Cache
   * `channel.members` đôi khi còn trễ đúng lúc bài vừa bắt đầu, khiến bot tưởng phòng vắng.
   *
   * @returns {number|null} `null` = không có dữ liệu để đếm
   */
  #countHumansIn(channelId, guildId) {
    const channelKey = String(channelId ?? '');
    const guild = this.client.guilds.cache.get(String(guildId ?? '')) ?? null;
    if (!channelKey || !guild) return null;

    const fromStates = guild.voiceStates?.cache;
    if (fromStates && typeof fromStates.values === 'function') {
      const counted = countHumansFromVoiceStates(
        fromStates.values(),
        channelKey,
        this.client.user?.id ?? null,
      );
      if (counted.known) return counted.humans;
    }

    const channel = guild.channels?.cache?.get(channelKey) ?? null;
    if (!channel?.members) return null;
    return countHumans(channel, this.client.user?.id ?? null);
  }

  // --- kênh thoại ------------------------------------------------------- //
  #voiceSnapshot(state) {
    const channel = state?.channel ?? null;
    const guild = state?.guild ?? null;
    return {
      guildId: guild?.id ?? null,
      channelId: state?.channelId ?? null,
      channelName: channel?.name ?? null,
      guildName: guild?.name ?? null,
      member: state?.member ?? null,
      isAfk: Boolean(channel && guild?.afkChannelId && channel.id === guild.afkChannelId),
    };
  }

  /** Gửi thông báo phát nhạc ra kênh chat đã gõ lệnh. */
  async #onMusicEvent(type, payload = {}) {
    const channelId = payload.textChannelId;
    if (!channelId) {
      this.logger.warning?.(`Nhạc: không gửi được thẻ "${type}" — thiếu kênh chat (textChannelId).`);
      return;
    }
    const channel = await this.client.channels.fetch(String(channelId)).catch(() => null);
    if (!channel || typeof channel.send !== 'function') {
      this.logger.warning?.(`Nhạc: không mở được kênh chat ${channelId} để gửi thẻ "${type}".`);
      return;
    }

    // Tin nhắn /nhac còn dùng được thì sửa chính nó thành thẻ điều khiển (xem musicCard.js).
    const anchor = this.musicCardAnchors?.get?.(payload.guildId) ?? null;

    // Bài mới bắt đầu => dọn thẻ "đang phát" của bài trước, tránh mỗi bài để lại một thẻ rác.
    // Ngoại lệ: nếu thẻ cũ CHÍNH LÀ tin nhắn /nhac sắp được sửa lại thì chỉ cần dừng vòng cập nhật.
    if (type === 'start') {
      const previous = this.nowPlaying.get(String(payload.guildId));
      if (anchor && previous?.anchor === anchor) this.#stopNowPlaying(payload.guildId);
      else await this.#deleteNowPlaying(payload.guildId);
    }

    // Hết hàng đợi => xoá thẻ nhạc sau vài giây (cấu hình được) thay vì để nằm mãi.
    if (type === 'queueEnd' && this.cardAutoDelete) {
      await this.#clearMusicNotice(payload.guildId);
      await this.#deleteNowPlaying(payload.guildId, {
        delayMs: Math.max(0, Number(this.config.musicCardDeleteDelaySeconds ?? 10) || 0) * 1000,
      });
      this.logger.info?.('Nhạc: đã phát hết hàng đợi — xoá thẻ nhạc.');
      return;
    }

    let embed = null;
    let cardAttachment = null;
    let cardChannelName = null;
    if (type === 'start') {
      cardChannelName = await this.#voiceChannelName(payload.voiceChannelId);
      // Thanh tiến trình vẽ bằng ảnh (mịn như thanh phát thật) nếu bot có quyền đính kèm ảnh.
      const canAttach = this.#canAttach(channel);
      const bar = canAttach ? this.#barAttachment(0, payload.track?.duration ?? 0) : null;
      cardAttachment = bar?.attachment ?? null;
      const refreshSeconds = Math.max(3, Number(this.config.musicNowPlayingRefreshSeconds ?? 3) || 0);
      if (cardAttachment) {
        this.logger.info?.(
          `Nhạc: thẻ có thanh tiến trình bằng ẢNH, cập nhật mỗi ${refreshSeconds} giây (ảnh nhích rất mịn).`,
        );
      } else if (!canAttach) {
        this.logger.warning?.(
          `Nhạc: thanh tiến trình dùng KÝ TỰ (▰▱) vì bot thiếu quyền "Attach Files" ở kênh ${channelId}.`,
        );
      } else {
        this.logger.warning?.('Nhạc: không vẽ được ảnh thanh tiến trình — dùng thanh ký tự.');
      }
      embed = buildNowPlayingEmbed(payload.track, {
        queueLength: payload.queueLength ?? 0,
        channelName: cardChannelName,
        paused: this.music?.isPaused?.(payload.guildId) ?? false,
        barImage: bar?.name ?? null,
      });
    } else if (type === 'downloading') {
      // Đúng bài đang phát mà vẫn báo "đang tải" thì là rác — thẻ nhạc đã hiện rồi, không gửi.
      const current = this.music?.status?.(payload.guildId)?.current ?? null;
      const sameTrack =
        Boolean(current && payload.track) &&
        (current.url && payload.track.url
          ? String(current.url) === String(payload.track.url)
          : current.title === payload.track.title);
      if (sameTrack) {
        this.logger.debug?.('Nhạc: bỏ tin "vẫn đang tải" vì bài này đã phát được.');
        return;
      }
      embed = buildSuccessEmbed(
        `Video dài nên tải hơi lâu — bot vẫn đang xử lý "${payload.track?.title ?? 'bài này'}".`,
        { title: '⏳ Vẫn đang tải nhạc' },
      );
    } else if (type === 'queueEnd') {
      embed = buildSuccessEmbed('Đã phát hết hàng đợi.', { title: '🎵 Hết nhạc' });
    } else if (type === 'error') {
      embed = buildErrorEmbed(`Bỏ qua bài này: ${payload.message ?? 'lỗi không rõ'}`, {
        title: '🎵 Không phát được',
      });
    }
    if (!embed) return;
    const components = [];
    if (type === 'start') {
      components.push(
        buildMusicButtons({ position: 0, duration: payload.track?.duration ?? 0 }),
      );
      components.push(
        buildMusicSeekMenu({ duration: payload.track?.duration ?? 0, position: 0 }),
      );
    }
    // Chữ trơn để dùng khi bot thiếu quyền gửi khung (Embed Links) — vẫn phải thấy bài đang phát.
    const plainText =
      type === 'start'
        ? `🎵 Đang phát: **${payload.track?.title ?? 'bài này'}** — gõ /nhac để xem hàng đợi.`
        : `🎵 ${payload.track?.title ?? payload.message ?? 'Nhạc'}`;
    // Ưu tiên: sửa chính tin nhắn "Đã nhận link" của lệnh /nhac thành thẻ điều khiển.
    // Tin đó chắc chắn đã hiện (sếp vừa thấy), nên không phụ thuộc việc gửi tin mới có thành công.
    let sent = null;
    let fromAnchor = false;
    const cardFiles = cardAttachment ? [cardAttachment] : [];
    if (type === 'start' && anchor) {
      sent = await editCardReply(
        anchor,
        { embeds: [embed], components, files: cardFiles },
        { logger: this.logger },
      );
      if (sent) {
        fromAnchor = true;
        // Lấy mã tin nhắn thật: hết hạn token tương tác (15 phút) thì còn dùng để sửa tiếp,
        // nhờ vậy thanh tiến trình của bài dài không bị đứng.
        if (!sent.id && typeof anchor.fetchReply === 'function') {
          const fetched = await anchor.fetchReply().catch(() => null);
          if (fetched?.id) sent.id = fetched.id;
        }
        this.logger.info?.(
          `Nhạc: đã biến tin nhắn /nhac thành thẻ điều khiển (tin nhắn ${sent.id ?? anchor.id ?? '?'}).`,
        );
      }
    }

    if (!sent && cardAttachment) {
      // Gửi kèm ảnh thanh tiến trình; Discord từ chối (thiếu quyền) thì lát nữa gửi bản không ảnh.
      sent = await channel
        .send({ embeds: [embed], components, files: cardFiles })
        .catch((error) => {
          this.logger.warning?.(
            `Nhạc: không gửi được thẻ kèm thanh tiến trình (${error?.code ? `${error.code}: ` : ''}${
              error?.message ?? error
            }) — chuyển sang thẻ chỉ có chữ.`,
          );
          return null;
        });
    }

    if (!sent) {
      // Không có ảnh => vẽ thanh bằng ký tự để vẫn thấy tiến trình.
      const plainEmbed =
        type === 'start'
          ? buildNowPlayingEmbed(payload.track, {
              queueLength: payload.queueLength ?? 0,
              channelName: cardChannelName,
              paused: this.music?.isPaused?.(payload.guildId) ?? false,
            })
          : embed;
      sent = await sendWithFallback(
        channel,
        { embeds: [plainEmbed], components, content: plainText },
        { logger: this.logger, label: `thẻ "${type}"` },
      );
    }

    if (type === 'downloading' && sent) {
      // Nhớ lại để xoá ngay khi thẻ nhạc hiện ra (sếp không phải thấy 2 tin chồng nhau).
      this.musicNotices.remember(payload.guildId, { channelId, messageId: sent.id ?? null, message: sent });
    }

    if (type === 'start' && sent) {
      await this.#clearMusicNotice(payload.guildId);
      // Ghi log để lần sau khỏi đoán: thẻ đã gửi được hay chưa, vào kênh nào.
      if (!fromAnchor) {
        this.logger.info?.(`Nhạc: đã gửi thẻ "đang phát" vào kênh ${channelId} (tin nhắn ${sent.id}).`);
      }
      this.#trackNowPlaying(payload.guildId, {
        channelId,
        messageId: sent.id ?? anchor?.message?.id ?? null,
        anchor: fromAnchor ? this.musicCardAnchors?.get?.(payload.guildId) ?? null : null,
      });
      // Bài vừa bắt đầu: ghi mốc để vài giây đầu KHÔNG tự tạm dừng (tránh pause ngay lúc vừa play).
      this.trackStartedAt.set(String(payload.guildId), Date.now());
      await this.#syncAutoPause(payload.guildId);
    } else if (type === 'queueEnd' || type === 'error') {
      this.#stopNowPlaying(payload.guildId);
      await this.#clearMusicNotice(payload.guildId);
    }
  }

  /** Xoá tin tạm "⏳ Vẫn đang tải nhạc" của guild (nếu có). */
  async #clearMusicNotice(guildId) {
    return this.musicNotices.clear(guildId, { reason: 'thẻ nhạc đã hiện' });
  }

  /** Có tự xoá thẻ nhạc khi hết bài / bị dừng không (mặc định: có). */
  get cardAutoDelete() {
    return this.config.musicCardAutoDelete !== false;
  }

  /**
   * Xoá thẻ "đang phát" của guild (nếu có).
   * @param {{delayMs?: number}} options `delayMs` > 0 thì đợi rồi mới xoá.
   * @returns {Promise<boolean>} đã xoá được hay không
   */
  async #deleteNowPlaying(guildId, { delayMs = 0 } = {}) {
    const key = String(guildId ?? '');
    const entry = this.nowPlaying.get(key);
    if (!entry) return false;

    // dừng vòng cập nhật thanh tiến trình trước khi xoá
    this.#stopNowPlaying(key);

    const remove = async () => {
      if (entry.anchor) {
        const ok = await deleteCardReply(entry.anchor, { logger: this.logger });
        this.musicCardAnchors?.forget?.(key);
        if (ok) return true;
      }
      if (!entry.messageId) return false;
      const channel = await this.client.channels.fetch(String(entry.channelId)).catch(() => null);
      const message = await channel?.messages?.fetch?.(String(entry.messageId)).catch(() => null);
      if (!message) return false;
      await message.delete().catch(() => {});
      return true;
    };

    if (delayMs > 0) {
      const timer = setTimeout(() => void remove(), delayMs);
      timer?.unref?.();
      // giữ lại tham chiếu để huỷ nếu có bài mới phát trước khi hết giờ
      this.nowPlaying.set(key, {
        channelId: entry.channelId,
        messageId: entry.messageId,
        anchor: entry.anchor ?? null,
        timer,
        pendingDelete: true,
      });
      return true;
    }

    return remove();
  }

  /**
   * Cập nhật thanh tiến trình trên thẻ "đang phát" mỗi vài giây.
   *
   * Discord không có thanh kéo thật, nên bot sửa tin nhắn để thanh nhích dần; muốn tua thì bấm
   * menu "⏩ Tua đến…" hoặc nút ⏪/⏩ 15 giây.
   */
  #trackNowPlaying(guildId, { channelId, messageId, anchor = null }) {
    const key = String(guildId ?? '');
    if (!key) return;
    this.#stopNowPlaying(key);
    this.nowPlaying.set(key, { channelId, messageId, anchor });

    const configured = Number(this.config.musicNowPlayingRefreshSeconds ?? 3);
    if (configured <= 0) return; // tắt tự cập nhật thanh tiến trình
    // Thanh GIF tự chạy mượt trong máy người xem, nên chỉ cần sửa tin khi GIF sắp hết
    // (đỡ gửi tin nhắn mà thanh vẫn chạy liên tục). Ảnh tĩnh thì 3 giây một lần.
    const seconds =
      this.barStyle === 'gif'
        ? Math.max(3, this.barGifSeconds)
        : Math.max(3, configured);
    const timer = setInterval(() => void this.#refreshNowPlaying(key), seconds * 1000);
    timer?.unref?.();
    this.nowPlaying.get(key).timer = timer;
  }

  #stopNowPlaying(guildId) {
    const key = String(guildId ?? '');
    const entry = this.nowPlaying.get(key);
    if (entry?.timer) {
      clearInterval(entry.timer);
      clearTimeout(entry.timer);
    }
    this.nowPlaying.delete(key);
  }

  async #refreshNowPlaying(guildId) {
    const entry = this.nowPlaying.get(String(guildId));
    if (!entry || entry.pendingDelete) return;
    const status = this.music?.status?.(guildId);
    if (!status?.current) {
      this.#stopNowPlaying(guildId);
      return;
    }

    // Lưới an toàn: lỡ mất sự kiện voice (bot restart, cache trễ) thì vòng cập nhật này vẫn
    // phát hiện phòng vắng và tự tạm dừng.
    await this.#syncAutoPause(guildId).catch(() => {});

    const paused = this.music.isPaused?.(guildId) ?? false;
    const position = this.music.position?.(guildId) ?? 0;

    // Trình phát "đứng im" (có bài, không tạm dừng, mà vị trí không nhích) => cứu hàng đợi.
    // Lỗi thật đã gặp: pause ngay lúc vừa play() làm cả hàng đợi im tiếng vĩnh viễn.
    if (!paused) {
      const now = Date.now();
      if (entry.lastPosition === undefined || Math.abs(position - entry.lastPosition) > 0.5) {
        entry.lastPosition = position;
        entry.lastMoveAt = now;
        entry.stalledTicks = 0;
        entry.resumeTried = false;
        entry.skipTried = false;
      } else {
        entry.stalledTicks = (entry.stalledTicks || 0) + 1;
        const stuckMs = now - (entry.lastMoveAt ?? now);
        // Thử chạy tiếp đúng MỘT lần cho mỗi lần kẹt (nhịp cập nhật có thể 3s hoặc 10s).
        if (!entry.resumeTried && entry.stalledTicks >= 2 && stuckMs > 8000) {
          entry.resumeTried = true;
          this.logger.warning?.(
            `Nhạc: trình phát đứng im ở ${Math.round(position)}s — thử chạy tiếp (${status.current?.title ?? 'bài này'}).`,
          );
          this.music.resume?.(guildId);
        }
        // Chỉ bỏ MỘT lần cho mỗi lần kẹt: nhịp cập nhật có thể 3 giây, nếu không chặn thì bot
        // gọi skip liên tục và phá luôn việc nối lại luồng / tải file của bài đang phát.
        if (!entry.skipTried && stuckMs > 45000) {
          entry.skipTried = true;
          this.logger.warning?.('Nhạc: trình phát kẹt quá lâu — bỏ bài này để hàng đợi chạy tiếp.');
          this.music.skip?.(guildId);
        }
      }
    }
    const duration = status.current?.duration ?? 0;
    const cardChannel = await this.client.channels.fetch(String(entry.channelId)).catch(() => null);
    const bar = this.#canAttach(cardChannel) ? this.#barAttachment(position, duration) : null;
    const attachment = bar?.attachment ?? null;
    const payload = {
      embeds: [
        buildNowPlayingEmbed(status.current, {
          queueLength: status.tracks.length,
          channelName: await this.#voiceChannelName(status.channelId),
          paused,
          position,
          barImage: bar?.name ?? null,
        }),
      ],
      components: [
        buildMusicButtons({ paused, position, duration }),
        buildMusicSeekMenu({ duration, position }),
      ],
      ...(attachment ? { files: [attachment] } : {}),
    };

    // Thẻ chính là tin nhắn /nhac => sửa qua tương tác, không cần quyền đọc lịch sử kênh.
    // Token tương tác chỉ sống 15 phút, nên hết hạn thì chuyển sang sửa tin nhắn trực tiếp —
    // trước đây thanh tiến trình "chết" đúng lúc này với bài dài.
    if (entry.anchor) {
      const edited = await editCardReply(entry.anchor, payload, { logger: this.logger });
      if (edited) {
        if (!entry.messageId && edited.id) entry.messageId = edited.id;
        return;
      }
      entry.anchor = null;
      this.musicCardAnchors?.forget?.(guildId);
      if (!entry.messageId) {
        this.logger.warning?.('Nhạc: mất thẻ nhạc (không sửa được tin /nhac và không có mã tin nhắn).');
        this.#stopNowPlaying(guildId);
        return;
      }
    }

    const message = await cardChannel?.messages?.fetch?.(String(entry.messageId)).catch(() => null);
    if (!message) {
      this.#stopNowPlaying(guildId);
      return;
    }
    const ok = await message.edit(payload).then(
      () => true,
      () => false,
    );
    if (ok) {
      entry.failures = 0;
      return;
    }

    // Sửa kèm ẢNH có thể hỏng (thiếu quyền Attach Files, ảnh quá lớn, Discord trục trặc). Thử lại
    // bằng thẻ CHỈ CÓ CHỮ — thanh tiến trình bằng ký tự vẫn chạy theo đúng thời lượng bài.
    const { files: _files, ...withoutFiles } = payload;
    const plainEmbed = buildNowPlayingEmbed(status.current, {
      queueLength: status.tracks.length,
      channelName: await this.#voiceChannelName(status.channelId),
      paused,
      position,
      barImage: null,
    });
    const retry = await message
      .edit({ ...withoutFiles, embeds: [plainEmbed] })
      .then(
        () => true,
        () => false,
      );
    if (retry) {
      entry.failures = 0;
      return;
    }

    // Hỏng liên tiếp mấy lần mới bỏ cuộc (Discord lag một nhịp không có nghĩa là thẻ chết).
    entry.failures = (Number(entry.failures) || 0) + 1;
    this.logger.warning?.(
      `Nhạc: không cập nhật được thanh tiến trình (lần ${entry.failures}) — thử lại ở nhịp sau.`,
    );
    if (entry.failures >= 5) {
      this.logger.warning?.('Nhạc: bỏ cập nhật thanh tiến trình cho bài này (sửa tin nhắn hỏng 5 lần).');
      this.#stopNowPlaying(guildId);
    }
  }

  /** Kiểu thanh tiến trình đang dùng: 'gif' (động, mượt), 'png' (tĩnh) hay 'text' (chỉ ký tự). */
  get barStyle() {
    const style = String(this.config.musicBarStyle ?? 'gif').trim().toLowerCase();
    return ['gif', 'png', 'text'].includes(style) ? style : 'gif';
  }

  /** GIF dài bao nhiêu giây (bot gửi lại ảnh mới khi sắp chạy hết). */
  get barGifSeconds() {
    return Math.max(4, Number(this.config.musicBarGifSeconds ?? 10) || 10);
  }

  /**
   * Vẽ thanh tiến trình để đính vào thẻ nhạc.
   *
   * - `gif` (mặc định): ảnh **động** — Discord tự chạy 8 hình/giây nên thanh trượt liên tục,
   *   không bị giới hạn "3 giây mới sửa được tin nhắn" như ảnh tĩnh.
   * - `png`: ảnh tĩnh (nhẹ nhất).
   * - `text`: không đính ảnh, chỉ dùng thanh ký tự trong mô tả.
   *
   * @returns {{attachment: object, name: string}|null}
   */
  #barAttachment(position, duration) {
    const style = this.barStyle;
    if (style === 'text') return null;
    try {
      if (style === 'png') {
        const { png } = renderProgressBarPng(position, duration);
        return { attachment: new AttachmentBuilder(png, { name: 'bar.png' }), name: 'bar.png' };
      }
      const { gif } = renderProgressGif({
        position,
        duration,
        seconds: this.barGifSeconds,
        fps: Number(this.config.musicBarGifFps ?? 8) || 8,
        width: 900,
        height: 30,
        barHeight: 12,
      });
      return { attachment: new AttachmentBuilder(gif, { name: 'bar.gif' }), name: 'bar.gif' };
    } catch (error) {
      this.logger.warning?.(`Nhạc: không vẽ được thanh tiến trình (${error?.message ?? error}).`);
      return null;
    }
  }

  /** Bot có quyền đính kèm ảnh ở kênh này không (thiếu thì dùng thanh ký tự). */
  #canAttach(channel) {
    try {
      const permissions = channel?.permissionsFor?.(this.client.user);
      if (!permissions?.has) return false;
      return permissions.has(PermissionFlagsBits.AttachFiles);
    } catch {
      return false;
    }
  }

  /** Lấy tên kênh thoại để in lên thẻ nhạc ("ĐANG PHÁT · nhac-chill"). */
  async #voiceChannelName(channelId) {
    if (!channelId) return null;
    const cached = this.client.channels.cache?.get?.(String(channelId));
    if (cached?.name) return cached.name;
    const fetched = await this.client.channels.fetch(String(channelId)).catch(() => null);
    return fetched?.name ?? null;
  }

  async #onVoiceState(oldState, newState) {
    // Bot bị kéo ra khỏi kênh thoại hoặc bị chuyển đi => treo lại đúng kênh đã cấu hình.
    const selfId = this.client.user?.id;
    if (selfId && (oldState?.id === selfId || newState?.id === selfId)) {
      const moved = await this.voiceStay
        .handleSelfMove({
          channelId: newState?.channelId ?? null,
          guildId: newState?.guild?.id ?? oldState?.guild?.id ?? null,
        })
        .catch((error) => {
          this.logger.error(`Treo 24/7: ${error?.message ?? error}`);
          return false;
        });
      if (moved) return;
    }

    const guildIdForMusic = newState?.guild?.id ?? oldState?.guild?.id ?? null;
    // Có người vào / rời kênh thoại => kiểm tra phòng có vắng tanh không (tự tạm dừng, im lặng).
    if (guildIdForMusic) await this.#syncAutoPause(guildIdForMusic);

    if (!this.voice) return;
    const guildId = newState?.guild?.id ?? oldState?.guild?.id ?? null;
    if (!guildId) return;
    if (this.config.guildId && String(guildId) !== String(this.config.guildId)) return;

    const before = this.#voiceSnapshot(oldState);
    const after = this.#voiceSnapshot(newState);
    const event = await this.voice.handleUpdate(before, after);
    if (!event.type) return;

    const member = after.member ?? before.member;
    const label = member ? `${member.displayName ?? member.user?.username ?? member.id}` : 'Ai đó';
    this.logger.info(
      `[voice] ${event.type} · ${label} · kênh ${after.channelName ?? before.channelName ?? '?'}` +
        (event.session?.durationSeconds != null ? ` · ${event.session.durationSeconds}s` : ''),
    );

    const shouldNotify =
      this.config.voiceNotifyEnabled &&
      ((event.type === 'join' && this.config.voiceNotifyJoin) ||
        (event.type === 'leave' && this.config.voiceNotifyLeave) ||
        event.type === 'move');
    // /kenhlog đặt kênh trong runtime; nếu chưa có thì dùng VOICE_LOG_CHANNEL_ID.
    const logChannelId = this.settings?.get('voiceLogChannelId') ?? this.config.voiceLogChannelId ?? null;
    if (!shouldNotify || !logChannelId) return;

    try {
      const channel =
        this.client.channels.cache.get(String(logChannelId)) ??
        (await this.client.channels.fetch(String(logChannelId)));
      if (!channel?.isTextBased?.()) {
        this.logger.warning(`Kênh thông báo ${logChannelId} không phải kênh chữ.`);
        return;
      }
      // Không tìm thấy phiên (ví dụ tiến trình khác đã mở, hoặc bot vừa restart):
      // vẫn dựng embed từ trạng thái "trước khi rời" để không hiện "không rõ".
      // Ưu tiên hành động do CHÍNH bot thực hiện qua /ngatketnoi, /chuyenkenh
      // (Audit Log sẽ ghi là bot, không phải người gõ lệnh). Nếu không có thì tra Audit Log.
      let moderator = null;
      const pending = this.voiceActions.consume({
        guildId,
        userId: member?.id,
        action: event.type === 'leave' ? 'disconnect' : event.type === 'move' ? 'move' : null,
      });
      if (pending) {
        moderator = {
          executorId: pending.executorId,
          executorName: pending.executorName,
          reason: pending.reason,
          viaCommand: true,
          commandName: pending.action === 'move' ? '/chuyenkenh' : '/ngatketnoi',
        };
      } else if (event.type === 'leave') {
        moderator = await lookupVoiceAction(newState?.guild ?? oldState?.guild, {
          userId: member?.id,
          action: VOICE_AUDIT.MemberDisconnect,
          logger: this.logger,
        });
      } else if (event.type === 'move') {
        moderator = await lookupVoiceAction(newState?.guild ?? oldState?.guild, {
          userId: member?.id,
          action: VOICE_AUDIT.MemberMove,
          logger: this.logger,
        });
      }

      // Ngắt kết nối / bị chuyển bởi người khác => đổi tiêu đề cho rõ.
      let embedType = event.type;
      if (moderator?.executorId) {
        if (event.type === 'leave') embedType = 'disconnect';
        else if (event.type === 'move') embedType = 'moved';
      }

      const session =
        event.session ??
        (event.type === 'leave'
          ? {
              channelId: before.channelId,
              channelName: before.channelName,
              joinedAt: null,
              leftAt: new Date().toISOString(),
              durationSeconds: null,
            }
          : null);
      const embed = buildVoiceEventEmbed({
        type: embedType,
        session,
        previous: event.previous,
        memberLabel: member ? `${label} (${member.id})` : label,
        guildName: after.guildName ?? before.guildName ?? null,
        moderator,
      });
      await channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
    } catch (error) {
      this.logger.error(`Không gửi được thông báo kênh thoại: ${error.message}`);
    }
  }

  #startHeartbeat() {
    const intervalMs = Number(process.env.HEARTBEAT_SECONDS ?? 60) * 1000;
    if (!Number.isFinite(intervalMs) || intervalMs <= 0) return;
    const timer = setInterval(() => {
      const ping = this.client.ws?.ping ?? -1;
      this.logger.info(
        `[heartbeat] đang chạy · uptime ${Math.round(process.uptime())}s · ` +
          `${this.client.guilds.cache.size} server · ping ${ping >= 0 ? `${ping}ms` : 'n/a'} · ` +
          `ws ${this.client.ws?.status ?? '?'}`,
      );
    }, intervalMs);
    timer.unref?.();
    this.heartbeat = timer;
  }

  async start() {
    await this.store.load();
    try {
      await this.settings.load();
      this.logger.info(`Cấu hình runtime: ${this.config.settingsPath}`);
    } catch (error) {
      this.logger.error(`Không nạp được cấu hình runtime: ${error.message} — /kenhlog sẽ không dùng được.`);
      this.settings = null;
      this.ctx.settings = null;
    }

    if (this.voice) {
      try {
        await this.voice.load();
        this.logger.info(
          `Voice log: ${this.voice.size} phiên tại ${this.config.voiceLogPath}` +
            (this.voice.lastError ? ` (${this.voice.lastError})` : ''),
        );
      } catch (error) {
        this.logger.error(`Không nạp được voice log: ${error.message} — tắt ghi nhận kênh thoại.`);
        this.voice = null;
        this.ctx.voice = null;
      }
    }
    if (this.config.musicEnabled) {
      try {
        await this.musicLibrary.load();
        this.logger.info(
          `Kho nhạc: ${this.musicLibrary.size} bài đã lưu (${this.config.musicLibraryDir})` +
            ` · tối đa ${this.config.musicLibraryMax} bài`,
        );
      } catch (error) {
        this.logger.error(`Không nạp được kho nhạc: ${error.message} — /luunhac sẽ tạm tắt.`);
        this.ctx.musicLibrary = null;
        if (this.music) this.music.library = null;
      }
    }

    this.logger.info(`Đã nạp ${this.store.size} hồ sơ từ ${this.config.dataPath}`);
    await this.client.login(this.config.token);
    const stayChannel = this.settings?.get('stayChannelId') ?? this.config.voiceStayChannelId ?? null;
    if (this.config.voiceStayEnabled && stayChannel) {
      this.logger.info(`Treo 24/7: kênh ${stayChannel}`);
      await this.voiceStay.join('khởi động').catch((error) =>
        this.logger.error(`Treo 24/7: ${error?.message ?? error}`),
      );
    }

    if (this.config.musicEnabled) {
      void this.#logMediaTools();
      void this.#logVoiceDependencies();
    }

    await this.#syncVoiceStates();
    // Thử lại một lần sau 15 giây: lúc mới ready, cache kênh thoại có thể chưa đủ.
    setTimeout(() => void this.#syncVoiceStates(), 15000).unref?.();
    this.#startHeartbeat();
  }

  async stop() {
    this.logger.info('Đang dừng bot...');
    await this.music?.destroyAll().catch?.(() => {});
    this.voiceStay?.stop();
    if (this.heartbeat) clearInterval(this.heartbeat);
    await this.client.destroy();
  }

  // --- ready / đăng ký lệnh --------------------------------------------- //
  async #onReady() {
    this.logger.info(`Đã đăng nhập: ${this.client.user.tag}`);
    const notifyState = !this.config.voiceNotifyEnabled
      ? 'TẮT (VOICE_LOG=false)'
      : (this.settings?.get('voiceLogChannelId') ?? this.config.voiceLogChannelId)
        ? `tới kênh ${this.settings?.get('voiceLogChannelId') ?? this.config.voiceLogChannelId}`
        : 'TẮT — chưa đặt VOICE_LOG_CHANNEL_ID (dữ liệu vẫn được lưu)';
    this.logger.info(
      `Ghi nhận kênh thoại: LUÔN BẬT · file ${this.config.voiceLogPath} · thông báo: ${notifyState}` +
        ` · /thoigian cho: ${this.config.voiceAllowedIds ? this.config.voiceAllowedIds.join(', ') : 'mọi người'}`,
    );
    if (this.config.mentionTrigger !== 'off') {
      this.logger.info(
        'Đang bật đọc nội dung tin nhắn — nhớ bật MESSAGE CONTENT INTENT trong Discord Developer Portal.',
      );
    }
    if (this.config.presenceIntent) {
      this.logger.info('Đang bật PRESENCE INTENT — nhớ bật trong Developer Portal.');
    }
    try {
      const result = await registerSlashCommands({
        client: this.client,
        guildId: this.config.guildId,
        logger: this.logger,
      });
      this.logger.info(result.message);
    } catch (error) {
      this.logger.error(`Đồng bộ lệnh slash thất bại: ${error.message}`);
    }
  }

  /** Log báo cáo thư viện thoại: mã hoá (sodium), opus, ffmpeg — thiếu là nhạc không phát được. */
  async #logVoiceDependencies() {
    try {
      const voice = await import('@discordjs/voice');
      const report = voice.generateDependencyReport?.() ?? '';
      const version = String(report).match(/@discordjs\/voice: ([\d.]+)/)?.[1] ?? '?';
      const missing = [];
      const dave = /@snazzah\/davey: ([\d.]+)/.exec(report)?.[1] ?? null;
      if (!/libsodium-wrappers: [\d]|sodium-native: [\d]|sodium: [\d]|@noble\/ciphers: [\d]|@stablelib/.test(report)) {
        missing.push('thư viện mã hoá (libsodium-wrappers)');
      }
      if (/opusscript: not found/.test(report) && /@discordjs\/opus: not found/.test(report)) {
        missing.push('thư viện opus (opusscript)');
      }
      this.logger.info(
        missing.length
          ? `Thoại: THIẾU ${missing.join(' + ')} — nhạc sẽ không phát ra. Chạy lại npm install.`
          : `Thoại: đủ thư viện (@discordjs/voice ${version} · mã hoá + opus + ffmpeg` +
            `${
              dave
                ? ` · DAVE ${dave})`
                : ') — THIẾU DAVE (@snazzah/davey): Discord sẽ không cho phát âm thanh!'
            }`,
      );
    } catch (error) {
      this.logger.warning(`Thoại: không kiểm tra được thư viện (${error?.message ?? error}).`);
    }
  }

  /** Log tình trạng ffmpeg / yt-dlp để biết ngay vì sao `/nhac` không chạy. */
  async #logMediaTools() {
    try {
      const tools = await checkMediaTools({
        binDir: join(dirname(this.config.musicDir ?? 'data/music'), 'bin'),
      });
      this.logger.info(
        `Nhạc: BẬT · ffmpeg: ${tools.ffmpeg ?? 'CHƯA CÓ (chạy npm install để cài ffmpeg-static)'}` +
          ` · yt-dlp: ${tools.ytdlp ?? 'chưa có — sẽ tự tải ở lần /nhac đầu tiên'}`,
      );
      if (!tools.ffmpeg) {
        this.logger.warning(
          'Nhạc: thiếu ffmpeg nên /nhac sẽ báo lỗi. Cách sửa: Redeploy để npm install cài ffmpeg-static, hoặc đặt FFMPEG_PATH.',
        );
      }
      if (!tools.ytdlp) {
        // Tải sẵn yt-dlp ngay khi khởi động để lần /nhac đầu tiên không phải chờ tải ~40 MB.
        const binDir = join(dirname(this.config.musicDir ?? 'data/music'), 'bin');
        void ensureYtDlp({ binDir, logger: this.logger })
          .then((bin) => this.logger.info(`Nhạc: đã chuẩn bị yt-dlp (${bin}).`))
          .catch((error) => this.logger.warning(`Nhạc: chưa tải được yt-dlp (${error?.message ?? error}).`));
      }
    } catch (error) {
      this.logger.warning(`Nhạc: không kiểm tra được công cụ (${error?.message ?? error}).`);
    }
  }

  // --- chống spam -------------------------------------------------------- //
  isCoolingDown(guildId, targetId) {
    if (this.config.cooldownSeconds <= 0) return false;
    const key = `${guildId}:${targetId}`;
    const now = Date.now();
    const last = this.cooldowns.get(key);
    if (last !== undefined && now - last < this.config.cooldownSeconds * 1000) return true;
    this.cooldowns.set(key, now);
    if (this.cooldowns.size > 4096) {
      const cutoff = now - this.config.cooldownSeconds * 1000;
      for (const [entryKey, at] of this.cooldowns) {
        if (at < cutoff) this.cooldowns.delete(entryKey);
      }
    }
    return false;
  }

  /**
   * Xử lý lệnh nhạc gõ chữ (`P! …`).
   *
   * Dùng lại **nguyên vẹn** `handleMusicCommand` của `/nhac` nhờ lớp `MessageMusicInteraction`,
   * nên hàng đợi, thẻ điều khiển, thanh tiến trình, kho nhạc hoạt động y như lệnh `/`.
   */
  async #onMusicPrefix(message, parsed) {
    const music = this.music;
    if (!music) {
      await message
        .reply({ embeds: [buildErrorEmbed('Tính năng phát nhạc chưa bật trên bot này.')] })
        .catch(() => {});
      return;
    }

    // File nhạc đính kèm kèm theo tin nhắn (nếu có).
    const first = message.attachments?.first?.() ?? null;
    const attachment = first
      ? {
          url: first.url,
          size: first.size,
          name: first.name ?? null,
          contentType: first.contentType ?? null,
        }
      : null;

    const adapter = new MessageMusicInteraction(message, {
      action: parsed.action,
      link: parsed.action === 'play' ? parsed.link : null,
      savedId: parsed.savedId,
      attachment,
      logger: this.logger,
      flow: parsed,
    });

    try {
      // `P! kho` (không kèm mã bài) => xem kho nhạc; còn lại dùng chung logic với /nhac.
      if (parsed.action === 'saved' && !parsed.savedId) {
        await handleLibraryCommand(adapter, this.ctx);
      } else {
        await handleMusicCommand(adapter, this.ctx);
      }
    } catch (error) {
      this.logger.warning?.(`Nhạc: lệnh \"${parsed.prefix}\" lỗi (${error?.message ?? error}).`);
      await message
        .reply({ embeds: [buildErrorEmbed(error?.message ?? String(error))] })
        .catch(() => {});
    }
  }

  // --- mention ----------------------------------------------------------- //
  async #onMessage(message) {
    if (!message.inGuild() || message.author.bot) return;
    if (message.author.id === this.client.user.id) return;

    const content = message.content ?? '';

    // Lệnh nhạc gõ chữ: `P! <link | tên bài | kèm file>`, `P! bo`, `P! dung`, `P! roi`, `P!`…
    const musicCall = parseMusicPrefixCommand(content, {
      prefixes: this.config.musicPrefixes?.length ? this.config.musicPrefixes : MUSIC_PREFIXES,
    });
    if (musicCall) {
      await this.#onMusicPrefix(message, musicCall);
      return;
    }

    const prefixUsed = matchesPrefix(content, this.config.commandPrefix);
    const selfMentioned = message.mentions.users.has(this.client.user.id);
    const targets = [];

    if (prefixUsed) {
      for (const user of message.mentions.users.values()) {
        if (user.id !== this.client.user.id) targets.push(user);
      }
    } else if (this.config.mentionTrigger === 'bot' && selfMentioned) {
      for (const user of message.mentions.users.values()) {
        if (user.id !== this.client.user.id) targets.push(user);
      }
    } else if (this.config.mentionTrigger === 'any' && message.type === MessageType.Default) {
      for (const user of message.mentions.users.values()) {
        if (user.id !== this.client.user.id) targets.push(user);
      }
    }

    if (!targets.length) {
      if ((prefixUsed || selfMentioned) && !this.isCoolingDown(message.guildId, 0)) {
        await message.reply({
          embeds: [
            buildHelpEmbed({
              prefix: this.config.commandPrefix,
              mentionTrigger: this.config.mentionTrigger,
              privacyEnabled: this.config.privacyRoleId !== null,
            }),
          ],
          allowedMentions: { parse: [], repliedUser: false },
        });
      }
      return;
    }

    const selected = [];
    const seen = new Set();
    for (const user of targets) {
      if (seen.has(user.id)) continue;
      if (this.isCoolingDown(message.guildId, user.id)) continue;
      seen.add(user.id);
      selected.push(user);
      if (selected.length >= MAX_TARGETS_PER_MESSAGE) break;
    }
    if (!selected.length) {
      this.logger.debug(`Bỏ qua mention (cooldown) ở guild ${message.guildId}`);
      return;
    }

    const embeds = [];
    for (const target of selected) {
      embeds.push(
        await renderProfile({
          target,
          guild: message.guild,
          invokerMember: message.member,
          invokerName: message.author.globalName ?? message.author.username,
          store: this.store,
          config: this.config,
          github: this.github,
          client: this.client,
          showPrivate: false,
        }),
      );
    }

    try {
      await message.reply({ embeds, allowedMentions: { parse: [], repliedUser: false } });
    } catch (error) {
      this.logger.warning(`Không gửi được embed ở kênh ${message.channelId}: ${error.message}`);
    }
  }
}

/**
 * Một số panel coi process là "chết" nếu không mở cổng. Nếu panel cấp HEALTH_PORT/PORT,
 * bot mở một endpoint nhỏ để panel thấy tiến trình còn sống.
 */
export function startHealthServer(logger) {
  // Botkeep/Pterodactyl có thể đặt SERVER_PORT; một số panel khác dùng PORT.
  const rawPort =
    process.env.HEALTH_PORT ?? process.env.SERVER_PORT ?? process.env.PORT ?? '';
  const port = Number.parseInt(String(rawPort), 10);
  if (!Number.isInteger(port) || port <= 0) {
    logger.info(
      'Không có HEALTH_PORT/SERVER_PORT/PORT — chạy chế độ bot thuần (bỏ qua nếu panel không yêu cầu cổng).',
    );
    return null;
  }

  const startedAt = Date.now();
  const server = createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
    response.end(
      JSON.stringify({ ok: true, uptimeSeconds: Math.round((Date.now() - startedAt) / 1000) }),
    );
  });
  server.on('error', (error) => logger.warning(`Không mở được health port ${port}: ${error.message}`));
  server.listen(port, '0.0.0.0', () => {
    logger.info(`Health endpoint: http://0.0.0.0:${port}/ (giữ tiến trình sống nếu panel yêu cầu cổng)`);
  });
  return server;
}

// --------------------------------------------------------------------------- //
// Khởi động
// --------------------------------------------------------------------------- //
export async function main() {
  // Đọc .env ở thư mục đang chạy, rồi tới thư mục gốc của bot (trường hợp panel chạy từ cwd khác).
  loadDotenv();
  loadDotenv(join(PROJECT_ROOT, '.env'));
  const tokenFile = loadTokenFile([process.cwd(), PROJECT_ROOT]);
  if (tokenFile) console.log(`[cấu hình] đã đọc DISCORD_TOKEN từ file ${tokenFile.file}`);
  const step = (index, total, message) => console.log(`${new Date().toTimeString().slice(0, 8)} | STEP    | accountbot | [${index}/${total}] ${message}`);

  step(1, 5, 'đọc cấu hình từ biến môi trường');
  let config;
  try {
    config = fromEnv();
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(`[cấu hình] ${error.message}`);
      return 2;
    }
    throw error;
  }

  const logger = createLogger(config.logLevel);
  logger.info(`Cấu hình: ${JSON.stringify(redactConfig(config))}`);

  // Bắt lỗi không lường trước để panel không "im lặng tắt" mà có dòng log rõ ràng.
  process.on('uncaughtException', (error) => {
    logger.critical(`Lỗi không bắt được (uncaughtException): ${error?.stack ?? error}`);
    process.exit(1);
  });
  // discord.js có thể phát sinh promise bị từ chối khi gateway chớp (ECONNRESET, rate limit…).
  // Thoát process trong trường hợp đó sẽ khiến bot "chạy vài giây rồi tắt" — chỉ ghi log rồi tiếp tục.
  let rejectedCount = 0;
  process.on('unhandledRejection', (reason) => {
    rejectedCount += 1;
    logger.error(`Promise bị từ chối (unhandledRejection #${rejectedCount}): ${reason?.stack ?? reason}`);
    if (rejectedCount === 50) {
      logger.critical('Quá nhiều promise bị từ chối — bot vẫn chạy nhưng hãy gửi log này cho dev.');
    }
  });

  // Nhiều panel coi tiến trình là "chết" nếu không mở cổng được cấp phát trong ~10s.
  const healthServer = startHealthServer(logger);

  step(2, 5, `kiểm tra dữ liệu tại ${config.dataPath}`);
  const preflight = new AccountStore(config.dataPath);
  try {
    await preflight.load();
    logger.info(`Dữ liệu hợp lệ: ${preflight.size} hồ sơ`);
  } catch (error) {
    if (error instanceof StoreError) {
      logger.error(`Không nạp được dữ liệu: ${error.message}`);
      return 3;
    }
    throw error;
  }

  const bot = new AccountBot(config);

  const shutdown = async (signal) => {
    logger.info(`Nhận ${signal}, đang dừng...`);
    healthServer?.close();
    await bot.stop().catch(() => {});
    releaseLock();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  // Chặn chạy 2 tiến trình cùng token (thông báo sẽ bị gửi trùng).
  const lockPath = join(dirname(config.dataPath), 'bot.lock');
  const lock = acquireLock(lockPath, {
    // BOT_FORCE_START=true: bỏ qua khoá (dùng khi panel để lại tiến trình treo mà không Kill được).
    force: String(process.env.BOT_FORCE_START ?? '').toLowerCase() === 'true',
  });
  if (!lock.ok) {
    logger.error(
      `Đã có tiến trình bot khác đang chạy (PID ${lock.owner?.pid ?? '?'}, từ ${lock.owner?.startedAt ?? '?'}). ` +
        'Chạy 2 tiến trình cùng token sẽ làm thông báo bị gửi trùng và dữ liệu kênh thoại bị lẫn. ' +
        'Cách sửa: bấm KILL (dừng hẳn) rồi START lại, hoặc xoá file data/bot.lock. ' +
        'Cần chạy chồng bằng được thì đặt biến BOT_FORCE_START=true.',
    );
    return 6;
  }
  if (lock.tookOver) {
    const owner = lock.tookOver;
    logger.warning(
      `Khoá tiến trình cũ bị treo (PID ${owner.pid ?? '?'}, nhịp tim cuối ${owner.heartbeatAt ?? owner.startedAt ?? '?'}) — đã dọn và tiếp tục chạy.`,
    );
    if (!lock.killedStale) {
      logger.warning(
        'Chưa tắt được bot cũ (khác máy/không đọc được tiến trình). Nếu thấy thông báo bị gửi 2 lần: ' +
          'bấm KILL trên panel rồi START lại, hoặc xoá file data/bot.lock.',
      );
    }
  }
  const releaseLock = () => lock.release();
  process.on('exit', releaseLock);

  // Nhịp tim: tiến trình khác đọc file khoá để biết bot này còn sống.
  const heartbeat = setInterval(() => lock.touch(), 30000);
  heartbeat?.unref?.();
  process.on('exit', () => clearInterval(heartbeat));

  step(3, 5, 'đăng nhập Discord');
  try {
    await bot.start();
  } catch (error) {
    const message = String(error?.message ?? error);
    if (message.includes('An invalid token was provided') || message.includes('401')) {
      logger.error('DISCORD_TOKEN không hợp lệ hoặc đã bị thu hồi.');
      return 4;
    }
    if (message.includes('Used disallowed intents') || message.toLowerCase().includes('privileged')) {
      logger.error(
        'Bot chưa bật privileged intents cần thiết (MESSAGE CONTENT / SERVER MEMBERS / PRESENCE) ' +
          'trong Developer Portal.',
      );
      return 5;
    }
    logger.error(`Không khởi động được bot: ${message}`);
    logger.error('Chạy `npm run doctor -- --login` để biết chính xác nguyên nhân.');
    return 1;
  }

  step(4, 5, 'đăng ký lệnh slash (xem log phía trên)');
  step(5, 5, 'bot đang chạy — giữ tiến trình ở foreground');

  // Giữ process sống (panel theo dõi tiến trình ở foreground).
  await new Promise(() => {});
  return 0;
}

const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const isDirectRun =
  Boolean(process.argv[1]) && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  main()
    .then((code) => {
      if (code) process.exit(code);
    })
    .catch((error) => {
      console.error(error);
      process.exit(1);
    });
}

