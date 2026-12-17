/**
 * Đọc Audit Log để biết AI đã ngắt kết nối / chuyển kênh thoại của một người.
 *
 * Discord KHÔNG gửi thông tin này trong sự kiện voiceStateUpdate — chỉ có Audit Log mới ghi
 * "Member Disconnect" / "Member Move" kèm người thực hiện. Bot cần quyền **View Audit Log**.
 */

/** Mã hành động trong Audit Log (Discord API). */
export const VOICE_AUDIT = {
  MemberMove: 26,
  MemberDisconnect: 27,
};

export const DEFAULT_AUDIT_WINDOW_MS = 20000;

/**
 * Chọn entry khớp: đúng loại hành động, đúng người bị tác động, xảy ra trong khoảng thời gian gần đây.
 * Hàm thuần để test được không cần Discord.
 *
 * @param {Iterable<object>} entries  entry của discord.js: {action, target, executor, createdAt}
 */
export function pickVoiceAuditEntry(
  entries,
  { userId, types, now = Date.now(), windowMs = DEFAULT_AUDIT_WINDOW_MS } = {},
) {
  if (!userId || !Array.isArray(types) || !types.length) return null;
  let best = null;
  let bestTime = -Infinity;

  for (const entry of entries ?? []) {
    if (!entry) continue;
    const action = Number(entry.action);
    if (!types.includes(action)) continue;

    const targetId = entry.target?.id ?? entry.targetId ?? null;
    if (String(targetId) !== String(userId)) continue;

    const created = new Date(entry.createdAt ?? entry.createdTimestamp ?? 0).getTime();
    if (!Number.isFinite(created) || created <= 0) continue;
    if (now - created > windowMs) continue;

    // Lấy entry mới nhất (gần thời điểm sự kiện nhất).
    if (created > bestTime) {
      best = entry;
      bestTime = created;
    }
  }
  return best;
}

/** Rút gọn entry thành thông tin dùng được cho embed. */
export function describeVoiceAuditEntry(entry) {
  if (!entry) return null;
  const executor = entry.executor ?? null;
  return {
    action: Number(entry.action),
    executorId: executor?.id ?? entry.executorId ?? null,
    executorName: executor?.displayName ?? executor?.username ?? null,
    reason: entry.reason ?? null,
    createdAt: entry.createdAt ? new Date(entry.createdAt).toISOString() : null,
  };
}

/**
 * Tra Audit Log của guild. Trả null nếu bot thiếu quyền hoặc không tìm thấy entry phù hợp.
 * Không bao giờ ném lỗi — chức năng thông báo không được chết vì audit log.
 */
export async function lookupVoiceAction(
  guild,
  { userId, action, windowMs = DEFAULT_AUDIT_WINDOW_MS, now = Date.now(), logger = null } = {},
) {
  if (!guild?.fetchAuditLogs || !userId || !action) return null;
  try {
    const logs = await guild.fetchAuditLogs({ type: action, limit: 8 });
    const entry = pickVoiceAuditEntry(logs?.entries?.values?.() ?? [], {
      userId,
      types: [action],
      now,
      windowMs,
    });
    return describeVoiceAuditEntry(entry);
  } catch (error) {
    logger?.warning?.(
      `Không đọc được Audit Log (cần quyền View Audit Log): ${error?.message ?? error}`,
    );
    return null;
  }
}
