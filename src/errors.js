/**
 * Dịch lỗi API Discord sang tiếng Việt dễ hiểu.
 * Mục đích: quản trị viên đọc thông báo là biết phải cấp quyền gì, không phải mở log.
 */

/** Bảng mã lỗi hay gặp khi thao tác với thành viên / kênh thoại. */
export const DISCORD_ERROR_HINTS = {
  50001: 'Bot thiếu quyền **Xem kênh** ở kênh đó. Vào Cài đặt kênh → Quyền → thêm quyền cho bot.',
  50013:
    'Bot thiếu quyền **Di chuyển thành viên** (Move Members), hoặc người này có vai trò **cao hơn hoặc bằng** vai trò của bot. ' +
    'Cách sửa: Server Settings → Roles → kéo vai trò của bot lên trên vai trò của người đó, và bật quyền **Move Members** cho bot.',
  40032: 'Người này hiện **không ở trong kênh thoại** nào.',
  50035: 'Dữ liệu gửi lên không hợp lệ (thường do kênh đích không phải kênh thoại).',
  10013: 'Không tìm thấy người dùng này trong server.',
};

/**
 * @param {unknown} error  DiscordAPIError hoặc Error thường
 * @returns {string} câu tiếng Việt
 */
export function describeDiscordError(error) {
  const code = Number(error?.code ?? error?.rawError?.code ?? 0);
  const message = String(error?.rawError?.message ?? error?.message ?? error ?? '').trim();

  if (code && DISCORD_ERROR_HINTS[code]) {
    return DISCORD_ERROR_HINTS[code];
  }
  if (/Missing Permissions/i.test(message)) return DISCORD_ERROR_HINTS[50013];
  if (/Missing Access/i.test(message)) return DISCORD_ERROR_HINTS[50001];
  if (/not connected to a voice/i.test(message)) return DISCORD_ERROR_HINTS[40032];

  if (!message) return 'Lỗi không rõ nguyên nhân khi gọi API Discord.';
  return code ? `${message} (mã ${code})` : message;
}
