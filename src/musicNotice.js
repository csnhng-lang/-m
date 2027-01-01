/**
 * Quản lý các tin nhắn TẠM của phần nhạc (ví dụ "⏳ Vẫn đang tải nhạc").
 *
 * Vì sao cần: khi bài chạy được ngay, thẻ nhạc đã hiện ra mà tin "vẫn đang tải" vẫn nằm đó —
 * sếp thấy hai tin chồng nhau và tưởng bot còn đang xử lý. Tin tạm phải **tự biến mất** ngay khi
 * thẻ nhạc hiện (hoặc khi hết nhạc / lỗi), không để lại rác trong kênh.
 *
 * @module musicNotice
 */

export class MusicNotices {
  #items = new Map();
  #logger;
  #fetchChannel;

  /**
   * @param {{logger?: object|null, fetchChannel?: ((channelId: string) => Promise<object|null>)|null}} [options]
   */
  constructor({ logger = null, fetchChannel = null } = {}) {
    this.#logger = logger;
    this.#fetchChannel = fetchChannel;
  }

  /**
   * Ghi nhớ một tin tạm đã gửi (để sau đó xoá).
   * @param {string} guildId
   * @param {{channelId?: string|null, messageId?: string|null, message?: object|null}} entry
   */
  remember(guildId, { channelId = null, messageId = null, message = null } = {}) {
    const key = String(guildId ?? '');
    if (!key) return null;
    const record = { channelId: channelId ?? message?.channelId ?? null, messageId: messageId ?? message?.id ?? null, message };
    this.#items.set(key, record);
    return record;
  }

  /** Có tin tạm nào đang chờ xoá của guild này không. */
  has(guildId) {
    return this.#items.has(String(guildId ?? ''));
  }

  forget(guildId) {
    return this.#items.delete(String(guildId ?? ''));
  }

  get size() {
    return this.#items.size;
  }

  /**
   * Xoá tin tạm của guild (nếu có). Không có thì trả `false` — gọi thoải mái.
   * @returns {Promise<boolean>} đã xoá được chưa
   */
  async clear(guildId, { reason = 'thẻ nhạc đã hiện' } = {}) {
    const key = String(guildId ?? '');
    const entry = this.#items.get(key);
    if (!entry) return false;
    this.#items.delete(key);

    // Đường nhanh: còn đối tượng tin nhắn trong tay (vừa gửi xong) — xoá thẳng.
    if (entry.message && typeof entry.message.delete === 'function') {
      const ok = await entry.message.delete().then(
        () => true,
        (error) => {
          this.#logger?.debug?.(`Nhạc: không xoá được tin tạm (${error?.message ?? error}).`);
          return false;
        },
      );
      if (ok) this.#logger?.info?.(`Nhạc: đã xoá tin tạm vì ${reason}.`);
      return ok;
    }

    // Đường chậm: chỉ còn mã tin nhắn — mở kênh ra tìm.
    if (!entry.messageId || !entry.channelId || typeof this.#fetchChannel !== 'function') return false;
    const channel = await this.#fetchChannel(String(entry.channelId)).catch(() => null);
    const message = await channel?.messages?.fetch?.(String(entry.messageId)).catch(() => null);
    if (!message || typeof message.delete !== 'function') return false;
    await message.delete().catch(() => {});
    this.#logger?.info?.(`Nhạc: đã xoá tin tạm vì ${reason}.`);
    return true;
  }
}
