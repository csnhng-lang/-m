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
 * Lấy URL CDN trực tiếp của phần audio (nhờ yt-dlp `-g`).
 *
 * Nhờ vậy bot phát được **ngay** mà không phải tải cả file về đĩa: chỉ mất ~1–3 giây để yt-dlp
 * "dò" link, sau đó dữ liệu chảy thẳng từ TikTok → ffmpeg → Discord.
 *
 * @returns {Promise<string>} URL http(s)
 */
export async function resolveStreamUrl(ytdlp, url, { timeoutMs = 60000, runner = runProcess } = {}) {
  const result = await runner(
    ytdlp,
    ['-g', '-f', 'bestaudio/best', '--no-playlist', '--no-warnings', '--socket-timeout', '20', url],
    { timeoutMs },
  );
  if (result.code !== 0) throw new Error(describeYtDlpError(result));
  const picked = String(result.stdout ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /^https?:\/\//i.test(line));
  if (!picked.length) throw new Error('Không lấy được link phát trực tiếp từ yt-dlp.');
  return picked.at(-1);
}

/**
 * Lấy **cả** thông tin bài và link CDN trong MỘT lần gọi yt-dlp.
 *
 * Gọi riêng `fetchInfo` rồi `resolveStreamUrl` là 2 lần "dò" TikTok (mỗi lần 1–3 giây). Gộp lại
 * chỉ còn 1 lần => bấm `/nhac` là có tiếng nhanh hơn.
 *
 * @returns {Promise<{streamUrl: string, info: {id: string, title: string, duration: number,
 *   uploader: string|null, thumbnail: string|null, webpageUrl: string}}>}
 */
export async function resolveStreamSource(ytdlp, url, { timeoutMs = 60000, runner = runProcess } = {}) {
  const SEP = '\t';
  const result = await runner(
    ytdlp,
    [
      '-g',
      '-f',
      'bestaudio/best',
      '--no-playlist',
      '--no-warnings',
      '--socket-timeout',
      '20',
      '--print',
      `META:%(id)s${SEP}%(title)s${SEP}%(duration)s${SEP}%(uploader)s${SEP}%(thumbnail)s`,
      url,
    ],
    { timeoutMs },
  );
  if (result.code !== 0) throw new Error(describeYtDlpError(result));

  const lines = String(result.stdout ?? '').split('\n').map((line) => line.trim());
  const streamUrl = lines.filter((line) => /^https?:\/\//i.test(line)).at(-1) ?? null;
  const metaLine = lines.find((line) => line.startsWith('META:'));
  if (!streamUrl || !metaLine) throw new Error('yt-dlp không trả về đủ link phát và thông tin bài.');

  const [id, title, duration, uploader, thumbnail] = metaLine.slice('META:'.length).split(SEP);
  const isHttp = (value) => typeof value === 'string' && /^https?:\/\//i.test(value);
  return {
    streamUrl,
    info: {
      id: String(id ?? ''),
      title: String(title || 'Không rõ tên').slice(0, 200),
      duration: Number(duration ?? 0) || 0,
      uploader: uploader && uploader !== 'NA' ? String(uploader).slice(0, 100) : null,
      thumbnail: isHttp(thumbnail) ? thumbnail : null,
      webpageUrl: url,
    },
  };
}

/**
 * Phát trực tiếp từ URL CDN — KHÔNG tải file về đĩa.
 *
 * Dữ liệu đi theo đường: TikTok CDN → Node (fetch) → ffmpeg (stdin) → Opus → Discord.
 * Có tiếng sau 1–3 giây thay vì phải chờ tải xong cả bài (video 1 tiếng là hàng trăm MB).
 *
 * Lưu ý: đọc qua pipe nên ffmpeg **không nhảy được** trong file; muốn tua thì mở lại luồng và
 * bỏ qua phần đầu (`-ss` đặt SAU `-i`, tức là "giải mã rồi bỏ") — chấp nhận chậm hơn với bài dài,
 * vì vậy bài dài vẫn dùng cách tải file (xem `MUSIC_STREAM_MAX_MINUTES`).
 *
 * @returns {Promise<{stream: import('node:stream').Readable, process: object, kill: () => void}>}
 */
export async function openOpusStreamFromUrl(
  ffmpeg,
  url,
  {
    startSeconds = 0,
    bitrate = '96k',
    // TikTok cần Referer của nó để cho tải; CDN khác (YouTube…) thì truyền null = không gửi.
    referer = 'https://www.tiktok.com/',
    userAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
    fetchImpl = null,
    spawnImpl = spawn,
    fromWeb = null,
    ReadableClass = Readable,
  } = {},
) {
  const doFetch = fetchImpl ?? globalThis.fetch;
  if (!doFetch) throw new Error('Môi trường Node này không có fetch để phát trực tiếp.');

  const headers = { 'User-Agent': userAgent };
  if (referer) headers.Referer = referer;
  const response = await doFetch(url, { headers, redirect: 'follow' });
  if (!response.ok) throw new Error(`Nguồn nhạc trả về HTTP ${response.status}.`);

  const body = (fromWeb ?? ReadableClass.fromWeb)(response.body);
  const seek = Math.max(0, Number(startSeconds) || 0);

  const child = spawnImpl(
    ffmpeg,
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-nostdin',
      '-i',
      'pipe:0',
      // -ss đặt SAU -i: ffmpeg giải mã từ đầu rồi bỏ qua phần trước mốc tua (pipe không tua được).
      ...(seek > 0 ? ['-ss', String(seek)] : []),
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
    ],
    { stdio: ['pipe', 'pipe', 'pipe'] },
  );

  body.pipe(child.stdin);
  body.on?.('error', () => {});
  child.stdin.on?.('error', () => {});
  child.on?.('error', () => {});

  // Giữ lại vài dòng lỗi CUỐI của ffmpeg — để khi luồng đứt giữa bài còn biết VÌ SAO
  // (nguồn cắt kết nối? giải mã lỗi?), thay vì đoán mò.
  let stderrTail = '';
  child.stderr?.on?.('data', (chunk) => {
    stderrTail = (stderrTail + String(chunk)).slice(-400);
  });
  child.stderr?.resume?.();

  const kill = () => {
    try {
      body.destroy?.();
    } catch {
      /* bỏ qua */
    }
    try {
      child.kill?.('SIGKILL');
    } catch {
      /* bỏ qua */
    }
  };

  return {
    stream: child.stdout ?? null,
    process: child,
    kill,
    fromNetwork: true,
    /** Vài dòng lỗi cuối của ffmpeg (dùng để chẩn đoán khi luồng đứt). */
    stderrTail: () => stderrTail.trim(),
  };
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
  if (text.includes('unsupported url')) return 'Link này không được hỗ trợ — thử link khác hoặc gõ tên bài.';
  if (text.includes('video unavailable') || text.includes('not available')) {
    return 'Video không còn hoặc bị chặn theo khu vực.';
  }
  if (text.includes('http error 404')) return 'Link không tồn tại (404).';
  if (text.includes('unable to download')) return 'Không tải được video này.';
  const lastLine = raw.split('\n').filter(Boolean).pop() ?? 'không rõ';
  return `yt-dlp báo lỗi: ${lastLine.replace(/^ERROR:\s*/i, '').slice(0, 200)}`;
}

/**
 * Đọc thời lượng file nhạc (giây) bằng chính ffmpeg — không cần cài thêm ffprobe.
 * ffmpeg in ra stderr dòng `Duration: 00:03:12.34`, ta bắt lấy.
 */
export async function probeDurationSeconds(ffmpeg, file, { runner = runProcess, timeoutMs = 60000 } = {}) {
  const result = await runner(ffmpeg, ['-hide_banner', '-i', file, '-f', 'null', '-'], { timeoutMs });
  const match = /Duration:\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/.exec(`${result.stderr ?? ''}`);
  if (!match) return 0;
  const [, h, m, sec] = match;
  return Number(h) * 3600 + Number(m) * 60 + Number(sec);
}

/** Đuôi file nhạc bot nhận trực tiếp (không cần yt-dlp). */
export const DIRECT_AUDIO_EXTENSIONS = ['mp3', 'm4a', 'aac', 'ogg', 'opus', 'wav', 'flac', 'webm', 'mp4'];

/**
 * Tải một link file nhạc trực tiếp (.mp3/.m4a/…) về đĩa.
 * @returns {Promise<{path: string, sizeBytes: number}>}
 */
export async function downloadDirectFile(
  url,
  { outDir = 'data/music', id = null, maxBytes = 25 * 1024 * 1024, fetchImpl = fetch, timeoutMs = 120000 } = {},
) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer?.unref?.();
  try {
    const response = await fetchImpl(url, { signal: controller.signal, redirect: 'follow' });
    if (!response.ok) throw new Error(`Tải file thất bại (HTTP ${response.status}).`);
    // Chặn trường hợp link công khai chuyển hướng vào máy chủ nội bộ.
    try {
      const finalHost = new URL(response.url ?? url).hostname;
      if (isPrivateHost(finalHost)) throw new Error('Link trỏ vào mạng nội bộ — không tải.');
    } catch (error) {
      if (/nội bộ/.test(String(error?.message))) throw error;
    }
    const length = Number(response.headers?.get?.('content-length') ?? 0);
    if (length && length > maxBytes) {
      throw new Error(`File lớn ${(length / 1024 / 1024).toFixed(1)} MB — chỉ nhận tối đa 25 MB.`);
    }

    const name = (() => {
      try {
        const parsed = new URL(url);
        const base = decodeURIComponent(parsed.pathname.split('/').pop() || 'file');
        return base.replace(/[^\w.\-]/g, '_').slice(-80) || 'file';
      } catch {
        return 'file';
      }
    })();
    const extension = (name.split('.').pop() || '').toLowerCase();
    const target = path.join(outDir, `${id ?? `dl-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`}.${extension || 'mp3'}`);
    await fsp.mkdir(outDir, { recursive: true });

    const body = response.body;
    if (!body) throw new Error('Máy chủ không trả về nội dung file.');
    const out = createWriteStream(target);
    await pipeline(Readable.fromWeb(body), out);
    const stat = await fsp.stat(target).catch(() => null);
    if (!stat || stat.size === 0) throw new Error('File tải về rỗng.');
    if (stat.size > maxBytes) {
      await fsp.rm(target, { force: true }).catch(() => {});
      throw new Error(`File lớn ${(stat.size / 1024 / 1024).toFixed(1)} MB — chỉ nhận tối đa 25 MB.`);
    }
    return { path: target, sizeBytes: stat.size };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Đọc tên bài từ link Spotify.
 *
 * Spotify KHÔNG cho lấy file nhạc (DRM) — mọi bot nhạc đều chỉ lấy được **tên bài** rồi tìm bản
 * tương ứng ở nguồn khác. Ở đây dùng oEmbed công khai của Spotify (không cần token).
 */
export async function spotifyTrackName(url, { fetchImpl = fetch, timeoutMs = 20000 } = {}) {
  const endpoint = `https://open.spotify.com/oembed?url=${encodeURIComponent(url)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer?.unref?.();
  try {
    const response = await fetchImpl(endpoint, { signal: controller.signal });
    if (!response.ok) throw new Error(`Spotify trả về HTTP ${response.status}.`);
    const data = await response.json();
    const title = String(data?.title ?? '').replace(/^Spotify Embed:\s*/i, '').trim();
    if (!title) throw new Error('Không đọc được tên bài từ Spotify.');
    return title.slice(0, 200);
  } finally {
    clearTimeout(timer);
  }
}

/** Chặn link trỏ vào máy chủ nội bộ (chống bị lợi dụng để dò mạng). */
export function isPrivateHost(host) {
  const name = String(host ?? '').toLowerCase();
  if (!name) return true;
  if (name === 'localhost' || name.endsWith('.localhost') || name.endsWith('.local')) return true;
  if (name === '::1' || name.startsWith('127.') || name === '0.0.0.0') return true;
  if (/^10\./.test(name) || /^192\.168\./.test(name)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(name) || /^169\.254\./.test(name)) return true;
  return false;
}

function spotifyUrlParts(url) {
  try {
    const parsed = new URL(String(url));
    const parts = parsed.pathname.split('/').filter(Boolean);
    const index = parts.findIndex((part) => ['track', 'album', 'playlist', 'artist', 'episode'].includes(part));
    if (index === -1 || !parts[index + 1]) return null;
    return { type: parts[index], id: parts[index + 1].split('?')[0] };
  } catch {
    return null;
  }
}

/**
 * Lấy **nhiều** bài từ Spotify.
 *
 * - Link track: chỉ cần oEmbed công khai (không cần tài khoản) — như `spotifyTrackName`.
 * - Link album/playlist: **bắt buộc** có `SPOTIFY_CLIENT_ID` + `SPOTIFY_CLIENT_SECRET`, vì oEmbed
 *   không trả về danh sách bài.
 *
 * @returns {Promise<Array<{title: string, artist: string|null, duration: number, thumbnail: string|null}>>}
 */
export async function spotifyTracks(
  url,
  { fetchImpl = fetch, clientId = null, clientSecret = null, maxTracks = 25, timeoutMs = 25000 } = {},
) {
  const parts = spotifyUrlParts(url);
  if (!parts) throw new Error('Link Spotify không hợp lệ.');

  if (parts.type === 'track' || !clientId || !clientSecret) {
    if (parts.type !== 'track') {
      throw new Error(
        `Link ${parts.type === 'album' ? 'album' : 'playlist'} Spotify cần SPOTIFY_CLIENT_ID và ` +
          'SPOTIFY_CLIENT_SECRET mới đọc được danh sách bài. Chưa có thì sếp dán link từng bài.',
      );
    }
    const title = await spotifyTrackName(url, { fetchImpl, timeoutMs });
    return [{ title, artist: null, duration: 0, thumbnail: null }];
  }

  const auth = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
  const tokenResponse = await fetchImpl('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: `Basic ${auth}` },
    body: 'grant_type=client_credentials',
  });
  if (!tokenResponse.ok) {
    throw new Error('Không lấy được token Spotify — kiểm tra SPOTIFY_CLIENT_ID / SPOTIFY_CLIENT_SECRET.');
  }
  const { access_token: token } = await tokenResponse.json();
  const headers = { authorization: `Bearer ${token}` };

  const endpoint =
    parts.type === 'album'
      ? `https://api.spotify.com/v1/albums/${parts.id}/tracks?limit=${Math.min(50, maxTracks)}`
      : `https://api.spotify.com/v1/playlists/${parts.id}/tracks?limit=${Math.min(50, maxTracks)}`;
  const response = await fetchImpl(endpoint, { headers });
  if (!response.ok) throw new Error(`Spotify trả về HTTP ${response.status} cho link này.`);
  const data = await response.json();
  return (data.items ?? [])
    .map((item) => item.track ?? item)
    .filter((item) => item?.name)
    .slice(0, maxTracks)
    .map((item) => ({
      title: item.name,
      artist: (item.artists ?? []).map((artist) => artist.name).join(', ') || null,
      duration: Math.round((Number(item.duration_ms) || 0) / 1000),
      thumbnail: item.album?.images?.[0]?.url ?? null,
    }));
}

/**
 * Lấy thông tin bài từ **Deezer** (API công khai, không cần khoá).
 *
 * Deezer cũng dùng DRM nên chỉ lấy được tên bài + ca sĩ rồi tìm bản trên SoundCloud.
 *
 * @returns {Promise<Array<{title: string, artist: string|null, duration: number, thumbnail: string|null}>>}
 */
export async function deezerTracks(url, { fetchImpl = fetch, maxTracks = 25, timeoutMs = 20000 } = {}) {
  let parsedUrl;
  try {
    parsedUrl = new URL(String(url));
  } catch {
    throw new Error('Link Deezer không hợp lệ.');
  }
  // link.deezer.com/... => theo chuyển hướng để biết là track hay album
  let target = parsedUrl;
  if (parsedUrl.hostname.startsWith('link.')) {
    const response = await fetchImpl(String(url), { redirect: 'follow' });
    const finalUrl = response?.url ?? '';
    if (!finalUrl) throw new Error('Không mở được link Deezer rút gọn.');
    target = new URL(finalUrl);
  }

  const parts = target.pathname.split('/').filter(Boolean);
  const typeIndex = parts.findIndex((part) => ['track', 'album', 'playlist'].includes(part));
  if (typeIndex === -1 || !parts[typeIndex + 1]) throw new Error('Link Deezer không hợp lệ.');
  const type = parts[typeIndex];
  const id = parts[typeIndex + 1].split('?')[0].replace(/\D/g, '');
  if (!id) throw new Error('Link Deezer không có mã bài.');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer?.unref?.();
  try {
    const response = await fetchImpl(`https://api.deezer.com/${type}/${id}`, { signal: controller.signal });
    if (!response.ok) throw new Error(`Deezer trả về HTTP ${response.status}.`);
    const data = await response.json();
    if (data?.error) throw new Error(`Deezer báo lỗi: ${data.error.message ?? 'không rõ'}.`);

    const pick = (item) => ({
      title: String(item.title ?? item.name ?? '').slice(0, 200) || 'Không rõ tên',
      artist: item.artist?.name ?? null,
      duration: Math.round(Number(item.duration) || 0),
      thumbnail: item.album?.cover_xl ?? item.cover_xl ?? null,
    });

    if (type === 'track') return [pick(data)];
    const list = data.tracks?.data ?? [];
    return list.slice(0, maxTracks).map(pick);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Tìm bản nhạc trên SoundCloud (thay cho YouTube) theo tên bài.
 * @returns {Promise<{url: string, title: string|null}|null>}
 */
export async function searchSoundCloud(ytdlp, query, { runner = runProcess, timeoutMs = 60000 } = {}) {
  const found = await searchSoundCloudCandidates(ytdlp, query, { limit: 1, runner, timeoutMs });
  return found[0] ?? null;
}

/**
 * Tìm **nhiều** bản trên SoundCloud cho cùng một tên bài.
 *
 * Vì sao cần nhiều: kết quả đầu tiên có thể là bản **DRM protected** hoặc preview — tải sẽ lỗi
 * (`ERROR: [soundcloud] … This video is DRM protected`). Khi đó bot thử bản tiếp theo thay vì
 * bỏ luôn cả bài.
 *
 * @returns {Promise<Array<{url: string, title: string|null, duration: number}>>}
 */
export async function searchSoundCloudCandidates(
  ytdlp,
  query,
  { limit = 5, runner = runProcess, timeoutMs = 60000 } = {},
) {
  const count = Math.max(1, Math.min(10, Number(limit) || 5));
  const result = await runner(
    ytdlp,
    [
      '--no-warnings',
      '--no-playlist',
      '--flat-playlist',
      '--skip-download',
      '--print',
      '%(webpage_url)s\t%(title)s\t%(duration)s',
      `scsearch${count}:${String(query).slice(0, 200)}`,
    ],
    { timeoutMs },
  );
  if (result.code !== 0) return [];
  return String(result.stdout ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /^https?:\/\//i.test(line))
    .map((line) => {
      const [url, title, duration] = line.split('\t');
      return {
        url: url.trim(),
        title: (title ?? '').trim() || null,
        duration: Number(duration) || 0,
      };
    });
}

/**
 * Tìm bài trên YouTube (dùng khi không có link và SoundCloud không có kết quả).
 * @returns {Promise<Array<{url: string, title: string|null, duration: number}>>}
 */
export async function searchYouTube(ytdlp, query, { limit = 3, runner = runProcess, timeoutMs = 60000 } = {}) {
  const count = Math.max(1, Math.min(10, Number(limit) || 3));
  const text = String(query ?? '').trim().slice(0, 200);
  if (!text) return [];
  const result = await runner(
    ytdlp,
    [
      '--no-warnings',
      '--no-playlist',
      '--flat-playlist',
      '--skip-download',
      '--print',
      '%(webpage_url)s\t%(title)s\t%(duration)s',
      `ytsearch${count}:${text}`,
    ],
    { timeoutMs },
  );
  if (result.code !== 0) return [];
  return String(result.stdout ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /^https?:\/\//i.test(line))
    .map((line) => {
      const [url, title, duration] = line.split('\t');
      return { url: url.trim(), title: (title ?? '').trim() || null, duration: Number(duration) || 0 };
    });
}

/**
 * Mở rộng link playlist/set/album thành danh sách link bài lẻ (tối đa `limit`).
 * Link bài lẻ thì trả về chính nó.
 */
export async function expandPlaylistUrls(ytdlp, url, { limit = 25, runner = runProcess, timeoutMs = 90000 } = {}) {
  const result = await runner(
    ytdlp,
    ['--no-warnings', '--flat-playlist', '-J', '--playlist-end', String(Math.max(1, limit)), url],
    { timeoutMs },
  );
  if (result.code !== 0) return [url];
  let data;
  try {
    data = JSON.parse(String(result.stdout ?? 'null'));
  } catch {
    return [url];
  }
  const entries = Array.isArray(data?.entries) ? data.entries : [];
  const urls = entries
    .map((entry) => entry?.webpage_url ?? entry?.url ?? null)
    .filter((item) => typeof item === 'string' && /^https?:\/\//i.test(item))
    .slice(0, Math.max(1, limit));
  return urls.length ? urls : [url];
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
