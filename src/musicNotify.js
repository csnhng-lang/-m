/**
 * Gửi tin nhắn "thẻ nhạc" ra kênh chat — có đường lui khi Discord từ chối.
 *
 * Vì sao cần: thẻ nhạc là tin nhắn kèm nút + menu tua. Nếu Discord từ chối đúng tin đó (thiếu quyền
 * `Embed Links`/`Send Messages`, component không hợp lệ…) thì `channel.send` ném lỗi và **mất luôn
 * cả thẻ** — sếp chỉ thấy bot "đã phát nhạc mà không có bảng điều khiển". Ở đây hạ cấp dần:
 *
 * 1. đầy đủ (chữ + khung + nút/menu)
 * 2. chỉ khung (bỏ nút/menu)
 * 3. chỉ chữ trơn (bỏ cả khung) — thiếu quyền `Embed Links` vẫn thấy tên bài đang phát
 *
 * Mọi lần hỏng đều ghi log kèm lý do Discord trả về, để không phải đoán.
 */

/**
 * @param {object} channel kênh chat Discord (cần hàm `send`)
 * @param {{embeds?: unknown[], components?: unknown[], content?: string}} payload
 * @param {{logger?: object, label?: string}} [options]
 * @returns {Promise<object|null>} tin nhắn đã gửi, hoặc `null` nếu không gửi được
 */
export async function sendWithFallback(
  channel,
  { embeds = [], components = [], content = '' } = {},
  { logger = null, label = 'thẻ nhạc' } = {},
) {
  if (!channel || typeof channel.send !== 'function') {
    logger?.warning?.(`Nhạc: không gửi được ${label} — kênh không cho gửi tin nhắn.`);
    return null;
  }

  const reason = (error) => `${error?.code ? `${error.code}: ` : ''}${error?.message ?? error}`;
  const attempt = async (payload, note) => {
    const sent = await channel.send(payload).catch((error) => {
      logger?.warning?.(`Nhạc: không gửi được ${label}${note} (${reason(error)}).`);
      return null;
    });
    return sent ?? null;
  };

  // 1. Bản đầy đủ.
  const full = await attempt({ embeds, components }, '');
  if (full) return full;

  // 2. Bỏ nút/menu (component lỗi hoặc kênh chặn component).
  if (components.length) {
    const noButtons = await attempt({ embeds }, ' khi bỏ nút');
    if (noButtons) {
      logger?.warning?.(
        `Nhạc: đã gửi ${label} nhưng KHÔNG kèm nút/menu — kiểm tra quyền "Send Messages" của bot ở kênh đó.`,
      );
      return noButtons;
    }
  }

  // 3. Chỉ chữ trơn: thiếu quyền "Embed Links" thì vẫn phải thấy bài đang phát.
  if (content) {
    const plain = await attempt({ content }, ' ngay cả khi bỏ khung');
    if (plain) {
      logger?.warning?.(
        `Nhạc: chỉ gửi được ${label} dạng chữ trơn — bot đang THIẾU quyền "Embed Links" ở kênh đó.`,
      );
      return plain;
    }
  }

  logger?.warning?.(
    `Nhạc: không gửi được ${label} — bot cần quyền "Send Messages" (và "Embed Links") ở kênh đó.`,
  );
  return null;
}
