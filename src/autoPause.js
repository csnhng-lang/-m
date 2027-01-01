/**
 * Tự tạm dừng nhạc khi **chỉ còn mình bot** trong kênh thoại, tự chạy lại khi có người vào.
 *
 * Vì sao: phòng nhạc hay treo 24/7 — ai về hết mà nhạc vẫn chạy thì vừa tốn băng thông, vừa làm
 * hàng xóm nghe một mình. Sếp muốn **im lặng tuyệt đối**: không gửi tin "đã dừng"/"đã chạy lại",
 * chỉ cần nhạc ngưng và tự tiếp tục đúng chỗ cũ khi có người vào.
 *
 * Quy tắc:
 * - Chỉ tính **người thật** (bỏ qua bot khác trong kênh).
 * - Chỉ tự CHẠY LẠI bài mà chính bot đã tự tạm dừng — người dùng bấm "Tạm dừng" thì vẫn dừng.
 * - Không có bài nào đang phát thì quên trạng thái (không nhớ dai sang bài sau).
 *
 * @module autoPause
 */

/** Đếm số NGƯỜI (không tính bot) đang ở trong kênh thoại. */
export function countHumans(channel, botId = null) {
  const members = channel?.members;
  if (!members) return 0;
  let humans = 0;
  for (const member of members.values()) {
    if (!member) continue;
    if (member.user?.bot) continue;
    if (botId && String(member.id) === String(botId)) continue;
    humans += 1;
  }
  return humans;
}

/**
 * Đếm người thật trong một kênh thoại từ **voiceStates** (dữ liệu thô của gateway).
 *
 * Vì sao dùng voiceStates: `channel.members` là cache, có lúc còn trễ đúng lúc bài vừa bắt đầu
 * → bot tưởng phòng vắng, tự tạm dừng oan và **im tiếng cả hàng đợi** (lỗi thật đã xảy ra).
 *
 * @param {Iterable<{channelId?: string, id?: string, member?: {user?: {bot?: boolean}}}>} states
 * @param {string} channelId
 * @param {string|null} [botId]
 * @returns {{humans: number, known: boolean}} `known=false` nghĩa là không có dữ liệu để đếm
 */
export function countHumansFromVoiceStates(states, channelId, botId = null) {
  const target = String(channelId ?? '');
  if (!target || !states || typeof states[Symbol.iterator] !== 'function') {
    return { humans: 0, known: false };
  }
  let humans = 0;
  let known = false;
  for (const state of states) {
    if (String(state?.channelId ?? '') !== target) continue;
    known = true;
    const isBot = state?.member?.user?.bot ?? false;
    if (isBot) continue;
    if (botId && String(state?.id) === String(botId)) continue;
    humans += 1;
  }
  return { humans, known };
}

/**
 * Quyết định làm gì với nhạc dựa trên số người trong kênh.
 *
 * @param {{humans: number, hasTrack: boolean, autoPaused: boolean}} state
 * @returns {'pause'|'resume'|'forget'|null} `null` = không làm gì
 */
export function decideAutoPause({ humans = 0, hasTrack = false, autoPaused = false } = {}) {
  if (!hasTrack) return autoPaused ? 'forget' : null;
  if (humans <= 0) return autoPaused ? null : 'pause';
  return autoPaused ? 'resume' : null;
}
