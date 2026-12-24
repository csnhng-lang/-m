/**
 * Công cụ tải & chuyển đổi âm thanh cho tính năng phát nhạc.
 *
 * - `yt-dlp`: tải audio từ link TikTok (và các trang khác) — tự tải binary về `data/bin/` lần đầu dùng,
 *   nên KHÔNG cần cài gì trên panel.
 * - `ffmpeg`: chuyển sang Ogg/Opus để Discord phát trực tiếp. Dùng binary của npm `ffmpeg-static`
 *   (đi kèm khi `npm install`), không cần apt-get.
 *
 * Mọi hàm đều nhận `runner`/`fetchImpl` để test được mà không gọi mạng thật.
 */

import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { constants as FS, promises as fsp } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export const MEDIA_VERSION = 1;

/** Nơi tải yt-dlp theo kiến trúc máy. */
export const YTDLP_URLS = {
  x64: 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux',
  arm64: 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux_aarch64',
};

export function ytdlpUrlFor(arch) {
  return YTDLP_URLS[arch] ?? YTDLP_URLS.x64;
}

/** Chạy một tiến trình, gom stdout/stderr (giới hạn dung lượng để không ngốn RAM). */
export function runProcess(command, args, { timeoutMs = 120000, maxOutput = 200000 } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      resolve({ code: -1, stdout: '', stderr: `spawn lỗi: ${error.message}`, timedOut: false });
      return;
    }

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer =
      timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            child.kill('SIGKILL');
          }, timeoutMs)
        : null;
    timer?.unref?.();

    child.stdout?.on('data', (chunk) => {
      if (stdout.length < maxOutput) stdout += chunk.toString();
    });
    child.stderr?.on('data', (chunk) => {
      if (stderr.length < maxOutput) stderr += chunk.toString();
    });
    child.on('error', (error) => {
      if (timer) clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: `không chạy được ${command}: ${error.message}`, timedOut });
    });
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      resolve({ code: code ?? -1, stdout, stderr, timedOut });
    });
  });
}

async function exists(file) {
  try {
    await fsp.access(file, FS.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Tìm hoặc tải `yt-dlp`.
 * Thứ tự: biến môi trường YTDLP_PATH → `yt-dlp` có sẵn trong PATH → `data/bin/yt-dlp` → tải mới.
 */
export async function ensureYtDlp({
  binDir = 'data/bin',
  logger = null,
  env = process.env,
  arch = process.arch,
  timeoutMs = 180000,
  fetchImpl = null,
  runner = runProcess,
} = {}) {
  const fromEnv = String(env.YTDLP_PATH ?? '').trim();
  if (fromEnv) {
    if (await exists(fromEnv)) return fromEnv;
    logger?.warning?.(`YTDLP_PATH=${fromEnv} không dùng được — sẽ tự tìm cách khác.`);
  }

  const local = path.join(binDir, 'yt-dlp');
  if (await exists(local)) return local;

  const probe = await runner('yt-dlp', ['--version'], { timeoutMs: 15000 });
  if (probe.code === 0) return 'yt-dlp';

  logger?.info?.('Nhạc: chưa có yt-dlp — đang tải về (lần đầu, ~40 MB)…');
  const url = ytdlpUrlFor(arch);
  await fsp.mkdir(binDir, { recursive: true });

  const tmp = `${local}.tmp`;
  try {
    const doFetch = fetchImpl ?? globalThis.fetch;
    if (!doFetch) throw new Error('môi trường Node này không có fetch');
    const response = await doFetch(url, { redirect: 'follow' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const body = Readable.fromWeb(response.body);
    await pipeline(body, createWriteStream(tmp, { mode: 0o755 }));
    await fsp.chmod(tmp, 0o755);
    await fsp.rename(tmp, local);
  } catch (error) {
    await fsp.rm(tmp, { force: true });
    logger?.error?.(`Nhạc: không tải được yt-dlp (${error.message}).`);
    throw new Error(
      'Thiếu yt-dlp và không tải được. Sếp đặt biến môi trường YTDLP_PATH trỏ tới file yt-dlp có sẵn.',
    );
  }

  logger?.info?.(`Nhạc: đã có yt-dlp ở ${local}.`);
  return local;
}

/** Đường dẫn ffmpeg (binary đi kèm npm `ffmpeg-static`). */
export async function ensureFfmpeg({ env = process.env } = {}) {
  const fromEnv = String(env.FFMPEG_PATH ?? '').trim();
  if (fromEnv) return fromEnv;
  try {
    const mod = await import('ffmpeg-static');
    const bin = mod.default ?? mod;
    if (typeof bin === 'string' && (await exists(bin))) return bin;
  } catch {
    /* chưa cài ffmpeg-static */
  }
  const probe = await runProcess('ffmpeg', ['-version'], { timeoutMs: 15000 });
  if (probe.code === 0) return 'ffmpeg';
  throw new Error('Không tìm thấy ffmpeg. Chạy `npm install` để cài `ffmpeg-static`.');
}

/** Lấy thông tin video (tiêu đề, thời lượng…) bằng yt-dlp. */
export async function fetchInfo(ytdlp, url, { timeoutMs = 90000, runner = runProcess } = {}) {
  const result = await runner(
    ytdlp,
    ['-J', '--no-playlist', '--no-warnings', '--no-progress', '--socket-timeout', '20', url],
    { timeoutMs },
  );
  if (result.code !== 0) {
    throw new Error(describeYtDlpError(result));
  }
  let info;
  try {
    info = JSON.parse(result.stdout);
  } catch {
    throw new Error('yt-dlp trả về dữ liệu không đọc được.');
  }
  if (info?._type === 'playlist' || Array.isArray(info?.entries)) {
    const first = info.entries?.find(Boolean);
    if (!first) throw new Error('Link này không có video nào.');
    info = first;
  }
  return {
    id: String(info.id ?? ''),
    title: String(info.title ?? 'Không rõ tên').slice(0, 200),
    duration: Number(info.duration ?? 0),
    uploader: info.uploader ? String(info.uploader).slice(0, 100) : null,
    thumbnail:
      typeof info.thumbnail === 'string' && /^https?:\/\//i.test(info.thumbnail)
        ? info.thumbnail
        : null,
    webpageUrl: String(info.webpage_url ?? url),
  };
}

/** Tải audio về đĩa, trả đường dẫn file tải được. */
export async function downloadAudio(
  ytdlp,
  url,
  { outDir = 'data/music', id = 'track', timeoutMs = 900000, runner = runProcess } = {},
) {
  await fsp.mkdir(outDir, { recursive: true });
  const before = new Set(await fsp.readdir(outDir).catch(() => []));
  const template = path.join(outDir, `${id}.%(ext)s`);
  const result = await runner(
    ytdlp,
    [
      '-f',
      'bestaudio/best',
      '--no-playlist',
      '--no-warnings',
      '--no-progress',
      '--socket-timeout',
      '20',
      '-o',
      template,
      url,
    ],
    { timeoutMs },
  );
  if (result.code !== 0) throw new Error(describeYtDlpError(result));

  // Chỉ lấy file MỚI xuất hiện (tránh nhặt nhầm file của lần tải trước).
  const files = (await fsp.readdir(outDir)).filter(
    (file) => file.startsWith(`${id}.`) && !before.has(file) && !file.endsWith('.ogg'),
  );
  if (!files.length) throw new Error('Tải xong nhưng không thấy file âm thanh.');
  return path.join(outDir, files.sort().at(-1));
}

/**
 * Mở luồng Ogg/Opus từ file để phát NGAY.
 *
 * Khác `transcodeToOgg`: hàm này không chờ chuyển mã xong cả bài — ffmpeg đọc file và ghi dần
 * ra pipe, `@discordjs/voice` phát luôn phần đã có. Nhờ vậy nhạc lên loa sau ~1 giây thay vì
 * phải chờ chuyển mã hết bài (bài 3 phút là chậm hơn chục giây, video dài càng lâu).
 *
 * @returns {{stream: import('node:stream').Readable, process: object, kill: () => void}}
 */
export function openOpusStream(
  ffmpeg,
  input,
  { bitrate = '96k', startSeconds = 0, spawnImpl = spawn } = {},
) {
  const seek = Math.max(0, Number(startSeconds) || 0);
  const args = [
    '-hide_banner',
    '-loglevel',
    'error',
    '-nostdin',
    // -ss đứng TRƯỚC -i: ffmpeg nhảy thẳng tới vị trí, không cần giải mã phần đầu.
    ...(seek > 0 ? ['-ss', String(seek)] : []),
    '-i',
    input,
    '-vn',
    '-c:a',
    'libopus',
    '-b:a',
    bitrate,
    '-ar',
    '48000',
    '-ac',
    '2',
    '-f',
    'opus',
    'pipe:1',
  ];

  const child = spawnImpl(ffmpeg, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  // Nuốt stderr, nếu không ffmpeg có thể bị treo khi pipe đầy.
  child?.stderr?.resume?.();
  child?.on?.('error', () => {});
  const kill = () => {
    try {
      child?.kill?.('SIGKILL');
    } catch {
      /* tiến trình đã chết */
    }
  };
  return { stream: child?.stdout ?? null, process: child, kill };
}

/** Chuyển file bất kỳ sang Ogg/Opus (định dạng Discord phát được). */
export async function transcodeToOgg(
  ffmpeg,
  input,
  output,
  { bitrate = '96k', timeoutMs = 900000, runner = runProcess } = {},
) {
  const result = await runner(
    ffmpeg,
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-nostdin',
      '-i',
      input,
      '-vn',
      '-c:a',
      'libopus',
      '-b:a',
      bitrate,
      '-ar',
      '48000',
      '-ac',
      '2',
      '-f',
      'ogg',
      output,
      '-y',
    ],
    { timeoutMs },
  );
  if (result.code !== 0) {
    throw new Error(`ffmpeg lỗi: ${(result.stderr || '').trim().split('\n').slice(-2).join(' ') || 'không rõ'}`);
  }
  return output;
}

/** Dịch lỗi yt-dlp sang tiếng Việt cho dễ hiểu. */
export function describeYtDlpError(result) {
  const raw = `${result.stderr ?? ''}`.trim();
  const text = raw.toLowerCase();
  if (result.timedOut) return 'Lấy nhạc quá lâu (quá thời gian chờ) — thử lại sau.';
  if (text.includes('ip address is blocked')) return 'TikTok đang chặn IP máy chủ bot — thử lại sau hoặc dùng link khác.';
  if (text.includes('private')) return 'Video này ở chế độ riêng tư nên không lấy được.';
  if (text.includes('unsupported url')) return 'Link này không được hỗ trợ (chỉ nhận link TikTok).';
  if (text.includes('video unavailable') || text.includes('not available')) {
    return 'Video không còn hoặc bị chặn theo khu vực.';
  }
  if (text.includes('http error 404')) return 'Link không tồn tại (404).';
  if (text.includes('unable to download')) return 'Không tải được video này.';
  const lastLine = raw.split('\n').filter(Boolean).pop() ?? 'không rõ';
  return `yt-dlp báo lỗi: ${lastLine.replace(/^ERROR:\s*/i, '').slice(0, 200)}`;
}

/** Xoá file tạm (bỏ qua lỗi). */
export async function removeQuietly(...files) {
  await Promise.all(files.filter(Boolean).map((file) => fsp.rm(file, { force: true }).catch(() => {})));
}

/**
 * Kiểm tra nhanh (không tải gì) xem máy đã có ffmpeg / yt-dlp chưa.
 * Dùng cho log lúc khởi động để biết ngay vì sao `/nhac` không chạy.
 */
export async function checkMediaTools({ binDir = 'data/bin', env = process.env, runner = runProcess } = {}) {
  const status = { ffmpeg: null, ytdlp: null };

  const ffEnv = String(env.FFMPEG_PATH ?? '').trim();
  if (ffEnv) {
    status.ffmpeg = (await exists(ffEnv)) ? ffEnv : null;
  } else {
    try {
      const mod = await import('ffmpeg-static');
      const bin = mod.default ?? mod;
      if (typeof bin === 'string' && (await exists(bin))) status.ffmpeg = bin;
    } catch {
      /* không có ffmpeg-static */
    }
    if (!status.ffmpeg) {
      const probe = await runner('ffmpeg', ['-version'], { timeoutMs: 10000 });
      if (probe.code === 0) status.ffmpeg = 'ffmpeg';
    }
  }

  const ytEnv = String(env.YTDLP_PATH ?? '').trim();
  if (ytEnv && (await exists(ytEnv))) {
    status.ytdlp = ytEnv;
  } else {
    const local = path.join(binDir, 'yt-dlp');
    if (await exists(local)) status.ytdlp = local;
  }
  return status;
}
