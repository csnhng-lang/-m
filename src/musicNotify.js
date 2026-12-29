/**
 * Gửi tin nhắn "thẻ nhạc" ra kênh chat — có đường lui khi Discord từ chối.
 *
 * Vì sao cần: nếu tin nhắn kèm nút/menu bị Discord trả lỗi (thiếu quyền, component không hợp lệ)
 * thì `channel.send` ném lỗi và **mất luôn cả thẻ** — sếp chỉ thấy bot "đã phát nhạc mà không có
 * bảng điều khiển". Ở đây gửi lại lần hai chỉ với phần chữ để thẻ vẫn hiện; chỉ khi cả hai lần
 * đều hỏng mới bỏ, và mọi trường hợp đều ghi log rõ ràng.
 */

/**
 * @param {object} channel kênh chat Discord (cần hàm `send`)
 * @param {{embeds?: unknown[], components?: unknown[]}} payload
 * @param {{logger?: object, label?: string}} [options]
 * @returns {Promise<object|null>} tin nhắn đã gửi, hoặc `null` nếu không gửi được
 */
export async function sendWithFallback(channel, { embeds = [], components = [] } = {}, { logger = null, label = 'thẻ nhạc' } = {}) {
  if (!channel || typeof channel.send !== 'function') {
    logger?.warning?.(`Nhạc: không gửi được ${label} — kênh không cho gửi tin nhắn.`);
    return null;
  }

  const first = await channel.send({ embeds, components }).catch((error) => {
    logger?.warning?.(`Nhạc: không gửi được ${label} (${error?.message ?? error}).`);
    return null;
  });
  if (first || !components.length) return first;

  // Bỏ nút/menu rồi gửi lại: thà thiếu nút còn hơn mất cả thẻ.
  const retry = await channel.send({ embeds }).catch((error) => {
    logger?.warning?.(`Nhạc: vẫn không gửi được ${label} khi bỏ nút (${error?.message ?? error}).`);
    return null;
  });
  if (retry) {
    logger?.warning?.(
      `Nhạc: đã gửi ${label} nhưng KHÔNG kèm nút/menu — kiểm tra quyền "Send Messages" của bot ở kênh đó.`,
    );
  }
  return retry;
}
