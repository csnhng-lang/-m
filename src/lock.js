/**
 * Khoá một tiến trình (single instance).
 *
 * Vì sao cần: nếu bot chạy 2 lần với cùng token (panel restart chồng, hoặc vừa bật bản Node
 * vừa bật bản Python), cả hai cùng nhận sự kiện => thông báo bị gửi trùng 2 lần và dữ liệu
 * kênh thoại bị ghi lẫn (phiên bị mở bởi tiến trình này, đóng bởi tiến trình kia).
 */

import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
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
 * @returns {{ok: true, path: string, release: () => void} | {ok: false, owner: object|null}}
 */
export function acquireLock(path, { pid = process.pid, hostname = currentHostname(), now = () => new Date() } = {}) {
  const existing = existsSync(path) ? readLock(path) : null;

  if (existing) {
    const sameHost = !existing.hostname || existing.hostname === hostname;
    const alive = existing.pid === pid ? true : sameHost && processAlive(existing.pid);
    if (sameHost && alive) {
      return { ok: false, owner: existing };
    }
  }

  mkdirSync(dirname(path), { recursive: true });
  const payload = { pid, hostname, startedAt: now().toISOString() };
  writeFileSync(path, `${JSON.stringify(payload)}\n`, 'utf8');

  return {
    ok: true,
    path,
    owner: payload,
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
