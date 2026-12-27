/**
 * Khoá một tiến trình (single instance).
 *
 * Vì sao cần: nếu bot chạy 2 lần với cùng token (panel restart chồng, hoặc vừa bật bản Node
 * vừa bật bản Python), cả hai cùng nhận sự kiện => thông báo bị gửi trùng 2 lần và dữ liệu
 * kênh thoại bị ghi lẫn (phiên bị mở bởi tiến trình này, đóng bởi tiến trình kia).
 */

import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { hostname as currentHostname } from 'node:os';
import { dirname } from 'node:path';
import { mkdirSync } from 'node:fs';

function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0); // chỉ kiểm tra, không gửi tín hiệu thật
    return true;
  } catch (error) {
    return error.code === 'EPERM'; // tiến trình tồn tại nhưng không có quyền
  }
}

/**
 * Tiến trình đang giữ khoá có phải là bot Node không?
 *
 * Chỉ đọc `/proc/<pid>/cmdline` (Linux). Nhờ vậy trước khi "dọn" một tiến trình treo, bot chắc
 * chắn đó là bot cũ chứ không phải tiến trình khác bị trùng PID.
 */
export function looksLikeNodeBot(pid, { readProc = (file) => readFileSync(file, 'utf8') } = {}) {
  try {
    const cmdline = readProc(`/proc/${pid}/cmdline`).replace(/\0/g, ' ').trim();
    if (!cmdline) return false;
    return /node/i.test(cmdline) || /index\.js/.test(cmdline);
  } catch {
    return false;
  }
}

function readLock(path) {
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8'));
    return raw && typeof raw === 'object' ? raw : null;
  } catch {
    return null;
  }
}

/**
 * Thử lấy khoá.
 *
 * Khoá coi là "treo" (dọn được) khi:
 * - cùng máy, tiến trình còn sống nhưng **không cập nhật nhịp tim** quá `staleMs`, hoặc
 * - khoá do máy khác (container cũ) để lại — container đã chết thì khoá vô nghĩa.
 *
 * Khi dọn khoá treo, bot gửi SIGTERM cho tiến trình cũ (nếu chắc chắn đó là bot Node) để không
 * còn 2 bot cùng chạy.
 *
 * @returns {{ok: true, path: string, owner: object, tookOver: object|null, release: () => void,
 *   touch: () => void} | {ok: false, owner: object|null}}
 */
export function acquireLock(
  path,
  {
    pid = process.pid,
    hostname = currentHostname(),
    now = () => new Date(),
    staleMs = 120000,
    force = false,
    killStale = true,
    isBot = looksLikeNodeBot,
    kill = (target, signal) => process.kill(target, signal),
  } = {},
) {
  const existing = existsSync(path) ? readLock(path) : null;
  let tookOver = null;
  let killedStale = false;

  if (existing && !force) {
    const sameHost = !existing.hostname || existing.hostname === hostname;
    const alive = existing.pid === pid ? true : sameHost && processAlive(existing.pid);
    const lastBeat = Date.parse(existing.heartbeatAt ?? existing.startedAt ?? 0) || 0;
    const ageMs = Math.max(0, now().getTime() - lastBeat);
    const stale = !lastBeat || ageMs > staleMs;

    if (sameHost && alive && !stale) {
      return { ok: false, owner: existing };
    }

    if (sameHost && alive && stale) {
      // Cùng máy, còn sống nhưng đã lâu không "đập nhịp" => bot cũ bị treo (panel kill hụt).
      if (killStale && isBot(existing.pid)) {
        try {
          kill(existing.pid, 'SIGTERM');
          killedStale = true;
        } catch {
          /* không gửi được thì thôi, vẫn tiếp tục dọn khoá */
        }
      }
      tookOver = existing;
    } else if (!sameHost) {
      tookOver = existing; // khoá của container cũ
    }
  } else if (existing) {
    tookOver = existing; // ép chạy (BOT_FORCE_START)
  }

  mkdirSync(dirname(path), { recursive: true });
  const payload = { pid, hostname, startedAt: now().toISOString(), heartbeatAt: now().toISOString() };
  const write = () => {
    const tmp = `${path}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(payload)}\n`, 'utf8');
    renameSync(tmp, path); // ghi nguyên tử, không để khoá bị cụt khi tiến trình chết giữa lúc ghi
  };
  write();

  return {
    ok: true,
    path,
    owner: payload,
    tookOver,
    killedStale,
    /** Cập nhật nhịp tim — tiến trình khác dựa vào đây để biết bot còn sống. */
    touch() {
      payload.heartbeatAt = now().toISOString();
      try {
        write();
      } catch {
        /* đĩa lỗi thì bỏ qua, nhịp tim cũ sẽ khiến lần start sau dọn khoá */
      }
    },
    release() {
      const current = readLock(path);
      // Chỉ xoá nếu vẫn là khoá của mình (tránh xoá khoá của tiến trình khác).
      if (current && current.pid === pid) {
        try {
          unlinkSync(path);
        } catch {
          /* bỏ qua */
        }
      }
    },
  };
}
