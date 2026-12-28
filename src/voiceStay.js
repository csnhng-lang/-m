/**
 * Treo 24/7 trong một kênh thoại, tự vào lại khi bị văng.
 *
 * - Vào kênh khi bot khởi động (nếu đã cấu hình kênh).
 * - Nghe trạng thái kết nối: `disconnected`/`destroyed` => hẹn giờ vào lại (backoff).
 * - Nghe voiceStateUpdate: nếu bot bị kéo ra khỏi kênh hoặc bị chuyển đi => vào lại kênh đã cấu hình.
 * - `selfDeaf`: bot không nghe (mặc định bật) — không ảnh hưởng việc phát nhạc.
 * - `selfMute`: mặc định TẮT (bot không tự tắt tiếng) để phát nhạc được ngay;
 *   đặt `VOICE_STAY_SELF_MUTE=true` nếu chỉ muốn treo im lặng.
 */

export const VOICE_STAY_VERSION = 2;

/**
 * Sau khi bot TỰ vào kênh, Discord còn bắn voiceStateUpdate (rời kênh cũ / vào kênh mới).
 * Nếu xử lý những sự kiện đó như "bị kéo ra" thì bot sẽ vào lại liên tục (vòng lặp).
 * Trong khoảng này, sự kiện của chính bot bị bỏ qua; hết hạn thì kiểm tra lại một lần.
 */
export const SELF_MOVE_GRACE_MS = 5000;

/** Chống "rời/vào liên tục" tuyệt đối: tối đa 3 lần vào kênh trong 60 giây,
 *  vượt thì tạm dừng 5 phút (tránh việc bot nhảy ra vào mãi khi mạng thoại có sự cố). */
export const JOIN_RATE_WINDOW_MS = 60000;
export const JOIN_RATE_LIMIT = 3;
export const JOIN_COOLDOWN_MS = 300000;

/** Thời gian chờ trước khi thử vào lại (ms), lần cuối lặp lại. */
export const RETRY_DELAYS_MS = [5000, 10000, 20000, 40000, 60000, 120000];

/** Chờ bao lâu trước lần thử thứ `attempt` (bắt đầu từ 0). */
export function retryDelay(attempt) {
  const index = Math.max(0, Math.min(RETRY_DELAYS_MS.length - 1, Math.floor(Number(attempt) || 0)));
  return RETRY_DELAYS_MS[index];
}

/** Trạng thái kết nối cần vào lại. */
export function needsRejoin(status) {
  return status === 'disconnected' || status === 'destroyed';
}

export class VoiceStay {
  #timer = null;
  #attempt = 0;
  #stopping = false;
  #connection = null;
  #joining = null;
  #lastJoinAt = 0;
  #verifyTimer = null;
  #joinHistory = [];
  #cooldownUntil = 0;
  #cooldownTimer = null;

  constructor({
    client,
    logger = null,
    getChannelId,
    voiceLib = null,
    timers = { setTimeout, clearTimeout },
    now = () => Date.now(),
    selfDeaf = true,
    selfMute = false,
  } = {}) {
    this.client = client;
    this.logger = logger;
    this.getChannelId = getChannelId ?? (() => null);
    this.timers = timers;
    this.now = now;
    this.voiceLib = voiceLib;
    this.joinedChannelId = null;
    // Mặc định: bot ĐIẾC (không cần nghe) nhưng KHÔNG tự tắt tiếng — nhờ vậy phát nhạc được
    // mà không phải rời/vào kênh lại. Đổi bằng VOICE_STAY_SELF_MUTE / VOICE_STAY_SELF_DEAF.
    this.selfDeaf = Boolean(selfDeaf);
    this.selfMute = Boolean(selfMute);
    this.defaultSelfDeaf = this.selfDeaf;
    this.defaultSelfMute = this.selfMute;
  }

  async #lib() {
    if (this.voiceLib) return this.voiceLib;
    const mod = await import('@discordjs/voice');
    this.voiceLib = mod;
    return mod;
  }

  get enabled() {
    return Boolean(this.getChannelId?.());
  }

  get reconnecting() {
    return this.#timer !== null;
  }

  /** Vào kênh (hoặc vào lại nếu đang ở kênh khác). */
  /** Kết nối thoại hiện tại (dùng cho trình phát nhạc). */
  get connection() {
    return this.#connection;
  }

  get muted() {
    return this.selfMute;
  }

  /** Trạng thái kết nối hiện tại ('ready', 'disconnected', …). */
  get status() {
    return this.#connection?.state?.status ?? this.#connection?.status ?? null;
  }

  /**
   * Vào kênh (hoặc vào lại). Nhiều lệnh gọi cùng lúc chỉ tạo MỘT kết nối
   * (tránh rời/vào liên tục khi vừa phát nhạc vừa có sự kiện voiceStateUpdate).
   */
  async join(reasonLabel = 'khởi động', options = {}) {
    if (this.#joining) return this.#joining;

    const force = options.force === true;
    if (!force) {
      if (this.now() < this.#cooldownUntil) {
        return this.#connection;
      }
      this.#joinHistory = this.#joinHistory.filter((time) => this.now() - time < JOIN_RATE_WINDOW_MS);
      if (this.#joinHistory.length >= JOIN_RATE_LIMIT) {
        this.#cooldownUntil = this.now() + JOIN_COOLDOWN_MS;
        this.logger?.warning?.(
          `Treo 24/7: đã vào lại ${this.#joinHistory.length} lần trong 1 phút — tạm dừng 5 phút ` +
            'để không rời/vào kênh liên tục. (Nguyên nhân thường do mạng thoại UDP bị chặn.)',
        );
        // Hết 5 phút thì TỰ thử lại một lần. Không có bước này, nếu Discord không bắn thêm sự kiện
        // nào thì bot sẽ nằm ngoài kênh mãi (lỗi "bị văng ra, không vào lại").
        this.#scheduleCooldownRetry();
        return this.#connection;
      }
    } else {
      this.#joinHistory = [];
      this.#cooldownUntil = 0;
    }

    this.#joinHistory.push(this.now());
    this.#joining = this.#doJoin(reasonLabel, options);
    try {
      return await this.#joining;
    } finally {
      this.#joining = null;
    }
  }

  async #doJoin(
    reasonLabel = 'khởi động',
    { selfDeaf = this.defaultSelfDeaf ?? true, selfMute = this.defaultSelfMute ?? false } = {},
  ) {
    this.#lastJoinAt = this.now();
    const channelId = this.getChannelId?.();
    if (!channelId) {
      this.logger?.info?.('Treo 24/7: chưa cấu hình kênh thoại — bỏ qua.');
      return null;
    }

    let lib;
    try {
      lib = await this.#lib();
    } catch (error) {
      this.logger?.error?.(`Treo 24/7: không nạp được @discordjs/voice (${error.message}).`);
      return null;
    }

    const channel = await this.client.channels.fetch(String(channelId)).catch(() => null);
    if (!channel?.guild) {
      this.logger?.error?.(`Treo 24/7: không tìm thấy kênh ${channelId} (hoặc bot không có quyền xem).`);
      return null;
    }

    if (Number(channel.type) !== 2 && Number(channel.type) !== 13) {
      this.logger?.error?.(`Treo 24/7: kênh ${channel.name} không phải kênh thoại (type ${channel.type}).`);
      return null;
    }

    try {
      if (this.#connection) {
        this.#connection.removeAllListeners?.();
        this.#connection.destroy?.();
        this.#connection = null;
      }
      const existing = lib.getVoiceConnection?.(channel.guild.id);
      existing?.destroy?.();

      const connection = lib.joinVoiceChannel({
        channelId: channel.id,
        guildId: channel.guild.id,
        adapterCreator: channel.guild.voiceAdapterCreator,
        selfDeaf,
        selfMute,
        group: channel.guild.id,
      });
      this.#connection = connection;
      this.joinedChannelId = channel.id;
      this.selfDeaf = selfDeaf;
      this.selfMute = selfMute;

      connection.on?.('stateChange', (oldState, newState) => {
        if (this.#stopping) return;
        if (oldState?.status !== newState?.status) {
          this.logger?.info?.(
            `Treo 24/7: trạng thái thoại ${oldState?.status ?? '?'} → ${newState?.status ?? '?'}.`,
          );
        }
        if (newState?.status === 'ready') {
          // Nối lại được => lần sau mất kết nối lại chờ từ đầu.
          this.#attempt = 0;
          return;
        }
        if (needsRejoin(newState?.status)) {
          if (this.#withinGrace()) {
            // Trong khoảng grace: thường là kết nối CŨ bị thay khi bot tự vào lại nên KHÔNG vào lại
            // ngay (đó chính là vòng lặp cũ). Nhưng phải kiểm tra LẠI sau khi grace hết: nếu kết
            // nối hiện tại vẫn chết thì mới vào lại, tránh bot nằm ngoài kênh mãi.
            this.#scheduleGraceCheck(connection);
            return;
          }
          this.logger?.warning?.(
            `Treo 24/7: mất kết nối kênh thoại (${newState?.status}) — sẽ vào lại.`,
          );
          this.#scheduleRejoin();
        }
      });
      connection.on?.('error', (error) => {
        this.logger?.error?.(`Treo 24/7: lỗi kết nối thoại: ${error?.message ?? error}`);
      });

      this.logger?.info?.(`Treo 24/7: đã vào kênh #${channel.name} (${channel.id}) — ${reasonLabel}.`);

      // Log nhanh trạng thái sau 8 giây để biết kết nối thoại có lên 'ready' không.
      const probe = this.timers.setTimeout(() => {
        if (this.#stopping || connection !== this.#connection) return;
        this.logger?.info?.(`Treo 24/7: trạng thái kết nối thoại sau 8 giây: ${this.status ?? '?'}.`);
      }, 8000);
      probe?.unref?.();

      // Nếu sau 30 giây kết nối vẫn chưa 'ready' => mạng thoại (UDP) của hosting có vấn đề.
      // CHỈ cảnh báo, KHÔNG vào lại (vào lại lúc này chính là nguyên nhân "rời/vào liên tục").
      const watchdog = this.timers.setTimeout(() => {
        if (this.#stopping || connection !== this.#connection) return;
        if (this.status === 'ready') return;
        this.logger?.warning?.(
          `Treo 24/7: kết nối thoại vẫn ở trạng thái "${this.status ?? '?'}" sau 30 giây — ` +
            'có thể hosting chặn UDP của thoại. Bot vẫn ở trong kênh, không vào lại để tránh rời/vào liên tục.',
        );
      }, 30000);
      watchdog?.unref?.();
      return connection;
    } catch (error) {
      this.logger?.error?.(`Treo 24/7: không vào được kênh: ${error?.message ?? error}`);
      this.#scheduleRejoin();
      return null;
    }
  }

  /**
   * Kiểm tra lại sau khi hết grace.
   *
   * Chỉ dùng khi có `stateChange` báo mất kết nối **trong** khoảng grace. Lúc đó chưa kết luận
   * được là bot bị văng thật hay chỉ là kết nối cũ bị thay, nên hẹn xem lại sau 5,5 giây:
   * - kết nối vẫn là kết nối hiện tại và vẫn `disconnected`/`destroyed` => vào lại;
   * - đã có kết nối mới hoặc đã `connecting`/`ready` => không làm gì.
   */
  #scheduleGraceCheck(connection) {
    if (this.#stopping || this.#verifyTimer) return;
    this.#verifyTimer = this.timers.setTimeout(() => {
      this.#verifyTimer = null;
      if (this.#stopping) return;
      if (connection !== this.#connection) return; // đã vào kết nối mới
      if (!needsRejoin(this.status)) return; // đang connecting/ready => ổn
      this.logger?.warning?.(
        `Treo 24/7: kết nối vẫn ở trạng thái "${this.status}" sau khi vào kênh — vào lại.`,
      );
      this.#scheduleRejoin();
    }, SELF_MOVE_GRACE_MS + 500);
    this.#verifyTimer?.unref?.();
  }

  /** Sau khi hết thời gian tạm dừng (chống spam join), tự thử vào lại một lần. */
  #scheduleCooldownRetry() {
    if (this.#stopping || this.#cooldownTimer) return;
    const wait = Math.max(JOIN_COOLDOWN_MS, 1000);
    this.#cooldownTimer = this.timers.setTimeout(() => {
      this.#cooldownTimer = null;
      if (this.#stopping) return;
      if (!this.getChannelId?.()) return;
      this.logger?.info?.('Treo 24/7: hết thời gian tạm dừng — thử vào kênh lại.');
      this.#cooldownUntil = 0;
      this.#joinHistory = [];
      this.#attempt = 0;
      void this.join('hết tạm dừng, vào lại');
    }, wait);
    this.#cooldownTimer?.unref?.();
  }

  #scheduleRejoin() {
    if (this.#stopping || this.#timer) return;
    const delay = retryDelay(this.#attempt);
    this.#attempt += 1;
    this.logger?.info?.(`Treo 24/7: thử vào lại sau ${Math.round(delay / 1000)} giây (lần ${this.#attempt}).`);
    this.#timer = this.timers.setTimeout(() => {
      this.#timer = null;
      void this.join('vào lại', { selfDeaf: this.selfDeaf, selfMute: this.selfMute });
    }, delay);
    this.#timer?.unref?.();
  }

  #withinGrace() {
    return this.now() - this.#lastJoinAt < SELF_MOVE_GRACE_MS;
  }

  /**
   * Gọi khi bot bị kéo ra khỏi kênh hoặc bị chuyển sang kênh khác.
   * @returns {Promise<boolean>} đã xử lý hay chưa
   */
  async handleSelfMove({ channelId, guildId = null } = {}) {
    const wanted = this.getChannelId?.();
    if (!wanted) return false;
    if (String(channelId ?? '') === String(wanted)) return false; // vẫn ở đúng kênh
    if (this.#stopping || this.#joining) return false; // đang tự vào lại — bỏ qua
    // Sự kiện do chính bot vừa rời kênh cũ khi vào lại => bỏ qua (không vào lại lần nữa).
    if (this.#withinGrace()) return false;
    if (guildId && this.#connection?.joinConfig?.guildId && String(guildId) !== String(this.#connection.joinConfig.guildId)) {
      return false;
    }
    this.logger?.info?.(
      `Treo 24/7: bot bị ${channelId ? 'chuyển sang kênh khác' : 'kéo ra khỏi kênh thoại'} — vào lại kênh đã cấu hình.`,
    );
    await this.join('bị kéo ra, vào lại');
    return true;
  }

  stop() {
    this.#stopping = true;
    if (this.#timer) {
      this.timers.clearTimeout(this.#timer);
      this.#timer = null;
    }
    if (this.#verifyTimer) {
      this.timers.clearTimeout(this.#verifyTimer);
      this.#verifyTimer = null;
    }
    if (this.#cooldownTimer) {
      this.timers.clearTimeout(this.#cooldownTimer);
      this.#cooldownTimer = null;
    }
    this.#connection?.removeAllListeners?.();
    this.#connection?.destroy?.();
    this.#connection = null;
    this.joinedChannelId = null;
    // Cho phép bật lại bằng /treothoat sau khi đã tắt.
    this.#stopping = false;
    this.#attempt = 0;
  }
}
