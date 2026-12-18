/**
 * Ghi nhớ "ai vừa dùng /ngatketnoi hoặc /chuyenkenh".
 *
 * Vì sao cần: khi bot ngắt kết nối, Discord ghi BOT là người thực hiện trong Audit Log,
 * không phải quản trị viên đã gõ lệnh. Muốn thông báo hiện đúng người + đúng lý do,
 * bot phải tự nhớ lại hành động mình vừa làm (chờ sự kiện voiceStateUpdate tương ứng).
 */

export const DEFAULT_ACTION_TTL_MS = 15000;

export class PendingVoiceActions {
  #entries = new Map();
  #ttlMs;
  #now;

  constructor({ ttlMs = DEFAULT_ACTION_TTL_MS, now = () => Date.now() } = {}) {
    this.#ttlMs = ttlMs;
    this.#now = now;
  }

  #key(guildId, userId) {
    return `${guildId ?? '-'}:${userId ?? '-'}`;
  }

  /** Ghi nhớ hành động sắp thực hiện. */
  remember({ guildId, userId, action, executorId, executorName = null, reason = null }) {
    if (!userId || !action) return null;
    const entry = {
      guildId: guildId ? String(guildId) : null,
      userId: String(userId),
      action,
      executorId: executorId ? String(executorId) : null,
      executorName,
      reason,
      at: this.#now(),
    };
    this.#entries.set(this.#key(guildId, userId), entry);
    this.prune();
    return entry;
  }

  /**
   * Lấy và xoá hành động đã ghi nhớ (mỗi hành động chỉ dùng một lần).
   * Trả null nếu không có hoặc đã quá hạn.
   */
  consume({ guildId, userId, action }) {
    this.prune();
    const key = this.#key(guildId, userId);
    const entry = this.#entries.get(key);
    if (!entry) return null;
    if (action && entry.action !== action) return null;
    this.#entries.delete(key);
    return entry;
  }

  /** Xoá các mục quá hạn (dùng khi bot không nhận được sự kiện tương ứng). */
  prune() {
    const cutoff = this.#now() - this.#ttlMs;
    let removed = 0;
    for (const [key, entry] of this.#entries) {
      if (entry.at < cutoff) {
        this.#entries.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  get size() {
    return this.#entries.size;
  }
}
