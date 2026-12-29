/**
 * Test các hàm tải/chuyển đổi âm thanh — dùng thư mục tạm và tiến trình giả, không gọi mạng.
 */

import assert from 'node:assert/strict';
import { promises as fsp } from 'node:fs';
import { Readable, Writable } from 'node:stream';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

import {
  checkMediaTools,
  downloadAudio,
  ensureYtDlp,
  openOpusStream,
  openOpusStreamFromUrl,
  resolveStreamSource,
  resolveStreamUrl,
  transcodeToOgg,
} from '../src/media.js';

const tmpRoot = path.join(os.tmpdir(), `media-test-${process.pid}`);

after(async () => {
  await fsp.rm(tmpRoot, { recursive: true, force: true });
});

async function makeFakeBinary(name) {
  const dir = path.join(tmpRoot, name);
  await fsp.mkdir(dir, { recursive: true });
  const file = path.join(dir, 'yt-dlp');
  await fsp.writeFile(file, '#!/bin/sh\necho fake\n');
  await fsp.chmod(file, 0o755);
  return file;
}

describe('ensureYtDlp', () => {
  it('dùng YTDLP_PATH nếu file tồn tại', async () => {
    const file = await makeFakeBinary('env-path');
    const bin = await ensureYtDlp({ binDir: path.join(tmpRoot, 'bin1'), env: { YTDLP_PATH: file }, logger: null });
    assert.equal(bin, file);
  });

  it('bỏ qua YTDLP_PATH nếu file không có', async () => {
    const probeRunner = async () => ({ code: 0, stdout: '2026.01.01', stderr: '' });
    const bin = await ensureYtDlp({
      binDir: path.join(tmpRoot, 'bin2'),
      env: { YTDLP_PATH: path.join(tmpRoot, 'không-có') },
      logger: null,
      arch: 'x64',
      runner: probeRunner,
    });
    assert.equal(bin, 'yt-dlp');
  });

  it('tự tải binary khi máy chưa có yt-dlp', async () => {
    const binDir = path.join(tmpRoot, 'bin3');
    const fetched = [];
    const result = await ensureYtDlp({
      binDir,
      env: {},
      logger: null,
      arch: 'x64',
      // tiến trình `yt-dlp --version` thất bại => coi như máy chưa cài
      runner: async () => ({ code: -1, stdout: '', stderr: 'ENOENT' }),
      fetchImpl: async (url) => {
        fetched.push(url);
        return {
          ok: true,
          status: 200,
          body: new Blob(['#!/bin/sh\necho downloaded\n']).stream(),
        };
      },
    });

    assert.equal(result, path.join(binDir, 'yt-dlp'));
    assert.match(fetched[0], /yt-dlp_linux$/);
    const stat = await fsp.stat(result);
    assert.ok(stat.size > 0);
    assert.equal(stat.mode & 0o111, 0o111, 'phải có quyền chạy');
  });

  it('báo lỗi rõ ràng khi không tải được', async () => {
    await assert.rejects(
      ensureYtDlp({
        binDir: path.join(tmpRoot, 'bin4'),
        env: {},
        logger: null,
        runner: async () => ({ code: -1, stdout: '', stderr: 'ENOENT' }),
        fetchImpl: async () => ({ ok: false, status: 502 }),
      }),
      /YTDLP_PATH/,
    );
  });
});

describe('downloadAudio', () => {
  it('chỉ nhặt file mới tải, không nhặt file cũ trong thư mục', async () => {
    const outDir = path.join(tmpRoot, 'dl');
    await fsp.mkdir(outDir, { recursive: true });
    await fsp.writeFile(path.join(outDir, 'track-1.ogg'), 'cũ');

    const result = await downloadAudio('yt-dlp', 'https://tiktok.com/@a/video/1', {
      outDir,
      id: 'track-1',
      runner: async () => {
        await fsp.writeFile(path.join(outDir, 'track-1.mp4'), 'mới');
        return { code: 0, stdout: '', stderr: '' };
      },
    });

    assert.match(result, /track-1\.mp4$/);
  });

  it('ném lỗi đã dịch khi yt-dlp thất bại', async () => {
    await assert.rejects(
      downloadAudio('yt-dlp', 'https://tiktok.com/@a/video/1', {
        outDir: path.join(tmpRoot, 'dl2'),
        id: 'x',
        runner: async () => ({ code: 1, stdout: '', stderr: 'ERROR: Video unavailable' }),
      }),
      /không còn hoặc bị chặn/,
    );
  });
});

describe('transcodeToOgg', () => {
  it('truyền đúng tham số ffmpeg (libopus, 48kHz, ogg)', async () => {
    let seen = null;
    await transcodeToOgg('ffmpeg', '/tmp/in.mp4', '/tmp/out.ogg', {
      runner: async (command, args) => {
        seen = { command, args };
        return { code: 0, stdout: '', stderr: '' };
      },
    });
    assert.equal(seen.command, 'ffmpeg');
    const args = seen.args.join(' ');
    assert.match(args, /-c:a libopus/);
    assert.match(args, /-ar 48000/);
    assert.match(args, /-f ogg/);
    assert.match(args, /-vn/);
  });

  it('báo lỗi ffmpeg gọn', async () => {
    await assert.rejects(
      transcodeToOgg('ffmpeg', '/tmp/in.mp4', '/tmp/out.ogg', {
        runner: async () => ({ code: 1, stdout: '', stderr: 'Invalid data found\nError opening input' }),
      }),
      /ffmpeg lỗi/,
    );
  });
});

describe('checkMediaTools', () => {
  it('báo chưa có yt-dlp khi thư mục trống', async () => {
    const tools = await checkMediaTools({
      binDir: path.join(tmpRoot, 'empty-bin'),
      env: {},
      runner: async () => ({ code: -1, stdout: '', stderr: 'ENOENT' }),
    });
    assert.equal(tools.ytdlp, null);
  });

  it('thấy yt-dlp đã tải sẵn trong data/bin', async () => {
    const binDir = path.join(tmpRoot, 'has-bin');
    await fsp.mkdir(binDir, { recursive: true });
    const file = path.join(binDir, 'yt-dlp');
    await fsp.writeFile(file, '#!/bin/sh\n');
    await fsp.chmod(file, 0o755);

    const tools = await checkMediaTools({
      binDir,
      env: {},
      runner: async () => ({ code: -1, stdout: '', stderr: 'ENOENT' }),
    });
    assert.equal(tools.ytdlp, file);
  });
});

describe('openOpusStream', () => {
  it('gọi ffmpeg ghi Opus ra pipe để phát ngay', () => {
    const calls = [];
    const fakeSpawn = (command, args, options) => {
      calls.push({ command, args, options });
      return { stdout: { fake: 'stdout' }, stderr: { resume: () => {} }, on: () => {}, kill: () => (calls.killed = true) };
    };

    const handle = openOpusStream('ffmpeg', '/tmp/in.mp4', { spawnImpl: fakeSpawn });

    assert.equal(calls.length, 1);
    const { command, args } = calls[0];
    assert.equal(command, 'ffmpeg');
    assert.ok(args.includes('-i') && args.includes('/tmp/in.mp4'));
    assert.equal(args.at(-1), 'pipe:1', 'phải ghi ra pipe');
    assert.ok(args.includes('libopus'), 'phải dùng libopus');
    assert.ok(args.includes('opus') && args.includes('-f'), 'phải đóng gói Ogg/Opus');
    assert.equal(handle.stream.fake, 'stdout');

    handle.kill();
    assert.equal(calls.killed, true, 'kill phải tắt tiến trình ffmpeg');
  });

  it('tua: đặt -ss TRƯỚC -i để ffmpeg nhảy đúng chỗ', () => {
    let args = null;
    const fakeSpawn = (command, argv) => {
      args = argv;
      return { stdout: {}, stderr: { resume: () => {} }, on: () => {}, kill: () => {} };
    };
    openOpusStream('ffmpeg', '/tmp/in.mp4', { spawnImpl: fakeSpawn, startSeconds: 75 });

    const ssAt = args.indexOf('-ss');
    const inputAt = args.indexOf('-i');
    assert.ok(ssAt >= 0, 'phải có -ss');
    assert.equal(args[ssAt + 1], '75');
    assert.ok(ssAt < inputAt, '-ss phải đứng trước -i mới tua được');
  });
});

describe('resolveStreamUrl — phát trực tiếp, không tải file', () => {
  it('lấy dòng URL http từ yt-dlp -g', async () => {
    const calls = [];
    const url = await resolveStreamUrl('yt-dlp', 'https://tiktok.com/@a/video/1', {
      runner: async (command, args) => {
        calls.push({ command, args });
        return { code: 0, stdout: 'https://cdn.tiktok.com/audio.mp4?sig=abc\n', stderr: '' };
      },
    });
    assert.equal(url, 'https://cdn.tiktok.com/audio.mp4?sig=abc');
    assert.ok(calls[0].args.includes('-g'), 'phải dùng yt-dlp -g');
  });

  it('bỏ qua dòng cảnh báo, chỉ lấy link', async () => {
    const url = await resolveStreamUrl('yt-dlp', 'x', {
      runner: async () => ({
        code: 0,
        stdout: 'WARNING: gì đó\nhttps://a.tiktok.com/1\nhttps://b.tiktok.com/2\n',
        stderr: '',
      }),
    });
    assert.equal(url, 'https://b.tiktok.com/2', 'lấy link cuối cùng');
  });

  it('yt-dlp lỗi thì báo lỗi tiếng Việt', async () => {
    await assert.rejects(
      resolveStreamUrl('yt-dlp', 'x', {
        runner: async () => ({ code: 1, stdout: '', stderr: 'ERROR: Video unavailable' }),
      }),
      /không còn|chặn/i,
    );
  });
});

describe('resolveStreamSource — 1 lần dò lấy cả thông tin và link', () => {
  const META = 'META:7106\tBài hát hay\t24\ttiktok\thttps://p16.tiktokcdn.com/cover.jpg';

  it('tách đúng META và link CDN trong cùng một lần chạy', async () => {
    const calls = [];
    const source = await resolveStreamSource('yt-dlp', 'https://tiktok.com/@a/video/1', {
      runner: async (command, args) => {
        calls.push({ command, args });
        return { code: 0, stdout: `${META}\nhttps://v16.tiktokcdn.com/a.mp4?sig=1\n`, stderr: '' };
      },
    });
    assert.equal(calls.length, 1, 'chỉ chạy yt-dlp MỘT lần');
    assert.equal(source.streamUrl, 'https://v16.tiktokcdn.com/a.mp4?sig=1');
    assert.equal(source.info.title, 'Bài hát hay');
    assert.equal(source.info.duration, 24);
    assert.equal(source.info.uploader, 'tiktok');
    assert.equal(source.info.thumbnail, 'https://p16.tiktokcdn.com/cover.jpg');
    assert.equal(source.info.webpageUrl, 'https://tiktok.com/@a/video/1');
    assert.ok(calls[0].args.includes('-g'), 'vẫn dùng -g để lấy link');
    assert.ok(calls[0].args.join(' ').includes('META:'), 'có in kèm thông tin bài');
  });

  it('thiếu thông tin bài (uploader/thumbnail trống) vẫn phát được', async () => {
    const source = await resolveStreamSource('yt-dlp', 'x', {
      runner: async () => ({
        code: 0,
        stdout: 'META:1\tKhông tên\t0\tNA\tNA\nhttps://cdn/a.mp4\n',
        stderr: '',
      }),
    });
    assert.equal(source.info.uploader, null);
    assert.equal(source.info.thumbnail, null);
    assert.equal(source.info.duration, 0);
  });

  it('yt-dlp không trả link thì báo lỗi để còn chuyển sang tải file', async () => {
    await assert.rejects(
      resolveStreamSource('yt-dlp', 'x', {
        runner: async () => ({ code: 0, stdout: `${META}\n`, stderr: '' }),
      }),
      /không trả về đủ link/i,
    );
  });
});

describe('openOpusStreamFromUrl', () => {
  function fakeFetch(chunks = [Buffer.from('abc')]) {
    return async () => ({ ok: true, status: 200, body: { fake: 'web-stream', chunks } });
  }
  // đổi "web stream" giả thành Readable để ffmpeg nhận qua stdin
  const fakeFromWeb = (body) => Readable.from(body.chunks);

  it('bơm dữ liệu từ mạng vào ffmpeg qua stdin và ra Ogg/Opus', async () => {
    const spawned = [];
    const fakeSpawn = (command, args) => {
      const stdin = new Writable({ write: (chunk, encoding, callback) => callback() });
      spawned.push({ command, args, fed: false });
      return {
        stdin,
        stdout: { fake: 'opus' },
        stderr: { resume: () => {} },
        on: (event, handler) => {
          if (event === 'error') return;
          handler?.();
        },
        kill: () => (spawned.killed = true),
      };
    };

    const handle = await openOpusStreamFromUrl('ffmpeg', 'https://cdn.tiktok.com/a.mp4', {
      spawnImpl: fakeSpawn,
      fetchImpl: fakeFetch(),
      fromWeb: fakeFromWeb,
    });

    const { args } = spawned[0];
    assert.ok(args.includes('pipe:0'), 'đọc từ stdin (dữ liệu mạng)');
    assert.equal(args.at(-1), 'pipe:1', 'ghi Opus ra pipe');
    assert.ok(args.includes('libopus'));
    assert.equal(handle.fromNetwork, true);
    assert.equal(handle.stream.fake, 'opus');

    handle.kill();
    assert.equal(spawned.killed, true);
  });

  it('tua thì đặt -ss SAU -i (giải mã rồi bỏ) vì pipe không tua được', async () => {
    let args = null;
    const fakeSpawn = (command, argv) => {
      args = argv;
      return {
        stdin: new Writable({ write: (chunk, encoding, callback) => callback() }),
        stdout: {},
        stderr: { resume: () => {} },
        on: () => {},
        kill: () => {},
      };
    };
    await openOpusStreamFromUrl('ffmpeg', 'https://cdn.tiktok.com/a.mp4', {
      spawnImpl: fakeSpawn,
      fetchImpl: fakeFetch(),
      fromWeb: fakeFromWeb,
      startSeconds: 90,
    });
    const inputAt = args.indexOf('-i');
    const ssAt = args.indexOf('-ss');
    assert.ok(ssAt > inputAt, '-ss phải đứng sau -i khi đọc từ pipe');
    assert.equal(args[ssAt + 1], '90');
  });

  it('CDN lỗi (403) thì báo lỗi để bot chuyển sang tải file', async () => {
    await assert.rejects(
      openOpusStreamFromUrl('ffmpeg', 'https://cdn.tiktok.com/a.mp4', {
        spawnImpl: () => ({}),
        fetchImpl: async () => ({ ok: false, status: 403 }),
      }),
      /403/,
    );
  });
});
