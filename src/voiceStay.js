/**
 * Treo 24/7 trong một kênh thoại, tự vào lại khi bị văng.
 *
 * - Vào kênh khi bot khởi động (nếu đã cấu hình kênh).
 * - Nghe trạng thái kết nối: `disconnected`/`destroyed` => hẹn giờ vào lại (backoff).
 * - Nghe voiceStateUpdate: nếu bot bị kéo ra khỏi kênh hoặc bị chuyển đi => vào lại kênh đã cấu hình.
 * - `selfDeaf`, `selfMute`: bot không nghe/nói, chỉ chiếm chỗ — không cần quyền nói, không cần thư viện mã hoá.
 */

export const VOICE_STAY_VERSION = 1;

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

  constructor({
    client,
    logger = null,
    getChannelId,
    voiceLib = null,
    timers = { setTimeout, clearTimeout },
  } = {}) {
    this.client = client;
    this.logger = logger;
    this.getChannelId = getChannelId ?? (() => null);
    this.timers = timers;
    this.voiceLib = voiceLib;
    this.joinedChannelId = null;
    this.selfDeaf = true;
    this.selfMute = true;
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

  async join(reasonLabel = 'khởi động', { selfDeaf = true, selfMute = true } = {}) {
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
        if (newState?.status === 'ready') {
          // Nối lại được => lần sau mất kết nối lại chờ từ đầu.
          this.#attempt = 0;
          return;
        }
        if (needsRejoin(newState?.status)) {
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
      return connection;
    } catch (error) {
      this.logger?.error?.(`Treo 24/7: không vào được kênh: ${error?.message ?? error}`);
      this.#scheduleRejoin();
      return null;
    }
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

  /**
   * Gọi khi bot bị kéo ra khỏi kênh hoặc bị chuyển sang kênh khác.
   * @returns {Promise<boolean>} đã xử lý hay chưa
   */
  async handleSelfMove({ channelId, guildId = null } = {}) {
    const wanted = this.getChannelId?.();
    if (!wanted) return false;
    if (String(channelId ?? '') === String(wanted)) return false; // vẫn ở đúng kênh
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
    this.#connection?.removeAllListeners?.();
    this.#connection?.destroy?.();
    this.#connection = null;
    this.joinedChannelId = null;
    // Cho phép bật lại bằng /treothoat sau khi đã tắt.
    this.#stopping = false;
    this.#attempt = 0;
  }
}
