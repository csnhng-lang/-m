/**
 * "Thẻ điều khiển" nhạc: biến chính tin nhắn trả lời `/nhac` ("Đã nhận link") thành bảng điều khiển.
 *
 * Vì sao: gửi một tin nhắn MỚI ra kênh có thể hỏng (thiếu quyền, kênh chậm, component lỗi) và khi
 * đó sếp không thấy thẻ nào cả. Còn tin nhắn trả lời lệnh thì **chắc chắn đã hiện** (sếp vừa nhìn
 * thấy nó). Nên khi bài bắt đầu phát, bot sửa luôn tin đó thành thẻ có nút + thanh tiến trình.
 *
 * Token của tương tác sống 15 phút, nên chỉ dùng trong ~13 phút đầu (bài phát sau đó thì gửi tin mới).
 */

/** 13 phút — chừa 2 phút an toàn so với hạn 15 phút của Discord. */
export const ANCHOR_TTL_MS = 13 * 60 * 1000;

export class MusicCardAnchors {
  #items = new Map();
  #ttlMs;
  #now;

  constructor({ ttlMs = ANCHOR_TTL_MS, now = () => Date.now() } = {}) {
    this.#ttlMs = Math.max(0, Number(ttlMs) || 0);
    this.#now = now;
  }

  /** Ghi nhớ tin nhắn trả lời `/nhac` của một server. */
  remember(guildId, interaction) {
    const key = String(guildId ?? '');
    if (!key || !interaction) return null;
    this.#items.set(key, { interaction, at: this.#now() });
    return interaction;
  }

  /** Lấy interaction còn dùng được (chưa hết hạn), hết hạn thì tự quên. */
  get(guildId) {
    const key = String(guildId ?? '');
    const entry = this.#items.get(key);
    if (!entry) return null;
    if (this.#now() - entry.at > this.#ttlMs) {
      this.#items.delete(key);
      return null;
    }
    return entry.interaction;
  }

  forget(guildId) {
    this.#items.delete(String(guildId ?? ''));
  }

  get size() {
    return this.#items.size;
  }
}

/**
 * Sửa tin nhắn trả lời lệnh thành thẻ nhạc.
 *
 * @returns {Promise<object|null>} tin nhắn sau khi sửa, `null` nếu không sửa được
 */
export async function editCardReply(interaction, { embeds = [], components = [] } = {}, { logger = null, label = 'thẻ nhạc' } = {}) {
  if (!interaction || typeof interaction.editReply !== 'function') return null;
  const sent = await interaction.editReply({ embeds, components }).catch((error) => {
    logger?.warning?.(`Nhạc: không sửa được tin nhắn lệnh thành ${label} (${error?.message ?? error}).`);
    return null;
  });
  return sent ?? null;
}

/** Xoá tin nhắn trả lời lệnh (dùng khi hết nhạc / bị dừng). */
export async function deleteCardReply(interaction, { logger = null } = {}) {
  if (!interaction || typeof interaction.deleteReply !== 'function') return false;
  const ok = await interaction.deleteReply().then(
    () => true,
    (error) => {
      logger?.warning?.(`Nhạc: không xoá được thẻ nhạc (${error?.message ?? error}).`);
      return false;
    },
  );
  return ok === true;
}
