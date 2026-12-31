/**
 * Test phần "nhiều nguồn nhạc": nhận link SoundCloud / Spotify / Bandcamp / file nhạc,
 * chặn YouTube, đọc tên bài Spotify, tìm bản trên SoundCloud, mở playlist.
 */

import assert from 'node:assert/strict';
import { promises as fsp } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { describe, it } from 'node:test';

import {
  deezerTracks,
  downloadDirectFile,
  expandPlaylistUrls,
  isPrivateHost,
  probeDurationSeconds,
  searchSoundCloud,
  searchSoundCloudCandidates,
  spotifyTrackName,
  spotifyTracks,
} from '../src/media.js';
import { normalizeTrackName, parseMusicUrl, rankSoundCloudCandidates } from '../src/music.js';

describe('parseMusicUrl — nhận nhiều nguồn, chặn YouTube', () => {
  it('TikTok vẫn như cũ', () => {
    const parsed = parseMusicUrl('https://www.tiktok.com/@a/video/1');
    assert.equal(parsed.ok, true);
    assert.equal(parsed.source, 'tiktok');
    assert.equal(parsed.kind, 'page');
  });

  it('SoundCloud: bài lẻ, link rút gọn, set', () => {
    for (const link of [
      'https://soundcloud.com/artist/track',
      'https://on.soundcloud.com/abc123',
      'https://soundcloud.com/artist/sets/playlist',
    ]) {
      const parsed = parseMusicUrl(link);
      assert.equal(parsed.ok, true, link);
      assert.equal(parsed.source, 'soundcloud');
    }
  });

  it('Spotify, Bandcamp, Mixcloud, Audiomack', () => {
    assert.equal(parseMusicUrl('https://open.spotify.com/track/abc').source, 'spotify');
    assert.equal(parseMusicUrl('https://artist.bandcamp.com/track/abc').source, 'bandcamp');
    assert.equal(parseMusicUrl('https://www.mixcloud.com/a/b/').source, 'mixcloud');
    assert.equal(parseMusicUrl('https://audiomack.com/a/song/b').source, 'audiomack');
  });

  it('Link file nhạc trực tiếp thì nhận là file', () => {
    for (const link of [
      'https://cdn.example.com/bai-hat.mp3',
      'https://example.com/music/Bai%20Hat.m4a',
      'https://example.com/a.flac',
    ]) {
      const parsed = parseMusicUrl(link);
      assert.equal(parsed.ok, true, link);
      assert.equal(parsed.kind, 'file');
      assert.equal(parsed.source, 'file');
    }
  });

  it('YouTube bị chặn (theo yêu cầu)', () => {
    for (const link of [
      'https://www.youtube.com/watch?v=abc',
      'https://youtu.be/abc',
      'https://music.youtube.com/watch?v=abc',
    ]) {
      const parsed = parseMusicUrl(link);
      assert.equal(parsed.ok, false);
      assert.match(parsed.reason, /không phát nhạc từ YouTube/i);
    }
  });

  it('trang lạ thì báo chưa hỗ trợ', () => {
    const parsed = parseMusicUrl('https://example.com/bai-viet');
    assert.equal(parsed.ok, false);
    assert.match(parsed.reason, /chưa được hỗ trợ/i);
  });
});

describe('spotifyTrackName — chỉ lấy tên bài (Spotify dùng DRM)', () => {
  it('bóc tiền tố "Spotify Embed:" khỏi tiêu đề', async () => {
    const name = await spotifyTrackName('https://open.spotify.com/track/x', {
      fetchImpl: async (url) => {
        assert.match(url, /open\.spotify\.com\/oembed/);
        return {
          ok: true,
          json: async () => ({ title: 'Spotify Embed: Chờ Đợi Có Đáng Sợ by Andiez' }),
        };
      },
    });
    assert.equal(name, 'Chờ Đợi Có Đáng Sợ by Andiez');
  });

  it('Spotify lỗi thì báo lỗi rõ ràng', async () => {
    await assert.rejects(
      spotifyTrackName('https://open.spotify.com/track/x', {
        fetchImpl: async () => ({ ok: false, status: 429, json: async () => ({}) }),
      }),
      /HTTP 429/,
    );
  });
});

describe('searchSoundCloud — tìm bản thay thế cho Spotify', () => {
  it('lấy link SoundCloud đầu tiên kèm tên bài', async () => {
    const found = await searchSoundCloud('yt-dlp', 'Chờ Đợi Có Đáng Sợ', {
      runner: async (command, args) => {
        assert.ok(args.some((arg) => String(arg).startsWith('scsearch1:')), 'phải tìm trên SoundCloud');
        assert.ok(!args.join(' ').includes('ytsearch'), 'KHÔNG được tìm trên YouTube');
        return { code: 0, stdout: 'https://soundcloud.com/a/b\tChờ Đợi Có Đáng Sợ\n', stderr: '' };
      },
    });
    assert.equal(found.url, 'https://soundcloud.com/a/b');
    assert.equal(found.title, 'Chờ Đợi Có Đáng Sợ');
  });

  it('không tìm thấy thì trả null', async () => {
    const found = await searchSoundCloud('yt-dlp', 'x', {
      runner: async () => ({ code: 0, stdout: '', stderr: '' }),
    });
    assert.equal(found, null);
  });
});

describe('searchSoundCloudCandidates — nhiều bản để thay thế bản DRM', () => {
  const stdout = [
    'https://soundcloud.com/a/1\tNever Gonna Give You Up\t212.5',
    'https://soundcloud.com/a/2\tNever Gonna Give You Up (Remix)\t180',
    '',
  ].join('\n');

  it('trả về NHIỀU bản kèm tên và thời lượng', async () => {
    const list = await searchSoundCloudCandidates('yt-dlp', 'Never Gonna Give You Up', {
      limit: 5,
      runner: async (command, args) => {
        assert.ok(args.some((arg) => String(arg).startsWith('scsearch5:')), 'phải xin 5 bản');
        return { code: 0, stdout, stderr: '' };
      },
    });
    assert.equal(list.length, 2);
    assert.deepEqual(list[0], {
      url: 'https://soundcloud.com/a/1',
      title: 'Never Gonna Give You Up',
      duration: 212.5,
    });
  });

  it('yt-dlp lỗi hoặc không có kết quả thì trả mảng rỗng', async () => {
    assert.deepEqual(
      await searchSoundCloudCandidates('yt-dlp', 'x', { runner: async () => ({ code: 1, stdout: '', stderr: 'boom' }) }),
      [],
    );
    assert.deepEqual(
      await searchSoundCloudCandidates('yt-dlp', 'x', { runner: async () => ({ code: 0, stdout: '', stderr: '' }) }),
      [],
    );
  });
});

describe('rankSoundCloudCandidates — xếp bản khớp lên trước', () => {
  const candidates = [
    { url: 'u1', title: 'Never Gonna Give You Up (Remix)', duration: 180 },
    { url: 'u2', title: 'Never Gonna Give You Up', duration: 213 },
    { url: 'u3', title: 'Bài khác hoàn toàn', duration: 200 },
  ];

  it('bản gốc lên trước bản remix khi không ai xin remix', () => {
    const ranked = rankSoundCloudCandidates(candidates, 'Never Gonna Give You Up');
    assert.equal(ranked[0].url, 'u2');
  });

  it('bỏ dấu tiếng Việt khi so khớp', () => {
    assert.equal(normalizeTrackName('Chờ Đợi Có Đáng Sợ'), 'cho doi co dang so');
    const ranked = rankSoundCloudCandidates(
      [{ url: 'a', title: 'Cho Doi Co Dang So' }, { url: 'b', title: 'Khác' }],
      'Chờ Đợi Có Đáng Sợ',
    );
    assert.equal(ranked[0].url, 'a');
  });

  it('giữ nguyên danh sách khi không có tên để so', () => {
    assert.equal(rankSoundCloudCandidates([], 'x').length, 0);
    const ranked = rankSoundCloudCandidates(candidates, '');
    assert.equal(ranked.length, 3);
  });
});

describe('expandPlaylistUrls', () => {
  it('link set → nhiều link bài lẻ (giới hạn số bài)', async () => {
    const urls = await expandPlaylistUrls('yt-dlp', 'https://soundcloud.com/a/sets/x', {
      limit: 3,
      runner: async () => ({
        code: 0,
        stdout: JSON.stringify({
          _type: 'playlist',
          entries: [
            { webpage_url: 'https://soundcloud.com/a/1' },
            { webpage_url: 'https://soundcloud.com/a/2' },
            { webpage_url: 'https://soundcloud.com/a/3' },
            { webpage_url: 'https://soundcloud.com/a/4' },
          ],
        }),
        stderr: '',
      }),
    });
    assert.deepEqual(urls, [
      'https://soundcloud.com/a/1',
      'https://soundcloud.com/a/2',
      'https://soundcloud.com/a/3',
    ]);
  });

  it('lỗi/không phải playlist thì trả lại chính link đó', async () => {
    const urls = await expandPlaylistUrls('yt-dlp', 'https://soundcloud.com/a/b', {
      runner: async () => ({ code: 1, stdout: '', stderr: 'boom' }),
    });
    assert.deepEqual(urls, ['https://soundcloud.com/a/b']);
  });
});

describe('probeDurationSeconds', () => {
  it('đọc "Duration: 00:03:12.34" từ ffmpeg', async () => {
    const seconds = await probeDurationSeconds('ffmpeg', 'bai.mp3', {
      runner: async () => ({
        code: 0,
        stdout: '',
        stderr: 'Input #0, mp3\n  Duration: 00:03:12.34, start: 0.0, bitrate: 128 kb/s\n',
      }),
    });
    assert.equal(seconds, 192.34);
  });

  it('không đọc được thì trả 0', async () => {
    const seconds = await probeDurationSeconds('ffmpeg', 'x', {
      runner: async () => ({ code: 1, stdout: '', stderr: 'no such file' }),
    });
    assert.equal(seconds, 0);
  });
});

describe('downloadDirectFile — tải link .mp3 về máy', () => {
  it('ghi file đúng nội dung', async () => {
    const outDir = await fsp.mkdtemp(path.join(tmpdir(), 'music-dl-'));
    const payload = Buffer.from('ID3-fake-mp3');
    const saved = await downloadDirectFile('https://cdn.example.com/Bai%20Hat.mp3', {
      outDir,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        headers: { get: () => String(payload.length) },
        body: Readable.toWeb(Readable.from([payload])),
      }),
    });
    assert.equal(saved.sizeBytes, payload.length);
    assert.equal(await fsp.readFile(saved.path, 'utf8'), 'ID3-fake-mp3');
    assert.match(saved.path, /\.mp3$/);
    await fsp.rm(outDir, { recursive: true, force: true });
  });

  it('file quá lớn thì từ chối ngay từ header', async () => {
    await assert.rejects(
      downloadDirectFile('https://cdn.example.com/big.mp3', {
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          headers: { get: () => String(50 * 1024 * 1024) },
          body: null,
        }),
      }),
      /tối đa 25 MB/,
    );
  });

  it('HTTP lỗi thì báo lỗi', async () => {
    await assert.rejects(
      downloadDirectFile('https://cdn.example.com/x.mp3', {
        fetchImpl: async () => ({ ok: false, status: 404, headers: { get: () => null } }),
      }),
      /HTTP 404/,
    );
  });
});

describe('isPrivateHost — chặn link mạng nội bộ', () => {
  it('nhận ra localhost và dải IP riêng', () => {
    for (const host of ['localhost', '127.0.0.1', '10.0.0.5', '192.168.1.1', '172.16.9.9', '169.254.1.1', '::1']) {
      assert.equal(isPrivateHost(host), true, host);
    }
    assert.equal(isPrivateHost('soundcloud.com'), false);
    assert.equal(isPrivateHost('172.32.0.1'), false, '172.32 không thuộc dải riêng');
  });

  it('parseMusicUrl từ chối link nội bộ', () => {
    for (const link of ['http://localhost:3000/a.mp3', 'http://192.168.0.9/b.mp3', 'http://127.0.0.1/x']) {
      const parsed = parseMusicUrl(link);
      assert.equal(parsed.ok, false, link);
      assert.match(parsed.reason, /nội bộ/);
    }
  });

  it('downloadDirectFile từ chối khi bị chuyển hướng vào mạng nội bộ', async () => {
    await assert.rejects(
      downloadDirectFile('https://cdn.example.com/a.mp3', {
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          url: 'http://192.168.0.10/evil.mp3',
          headers: { get: () => null },
          body: Readable.from([Buffer.from('x')]),
        }),
      }),
      /nội bộ/,
    );
  });
});

describe('Deezer — đọc thông tin bài (API công khai)', () => {
  it('link bài lẻ: lấy tên, ca sĩ, thời lượng, ảnh', async () => {
    const tracks = await deezerTracks('https://www.deezer.com/track/3135556', {
      fetchImpl: async () => ({
        ok: true,
        json: async () => ({
          title: 'Harder, Better, Faster, Stronger',
          duration: 224,
          artist: { name: 'Daft Punk' },
          album: { cover_xl: 'https://cdn-images.deezer.com/x.jpg' },
        }),
      }),
    });
    assert.equal(tracks.length, 1);
    assert.equal(tracks[0].title, 'Harder, Better, Faster, Stronger');
    assert.equal(tracks[0].artist, 'Daft Punk');
    assert.equal(tracks[0].duration, 224);
  });

  it('link album: lấy danh sách bài', async () => {
    const tracks = await deezerTracks('https://www.deezer.com/album/302127', {
      fetchImpl: async () => ({
        ok: true,
        json: async () => ({
          title: 'Discovery',
          tracks: { data: [{ title: 'One More Time', duration: 320 }, { title: 'Aerodynamic', duration: 212 }] },
        }),
      }),
    });
    assert.equal(tracks.length, 2);
    assert.equal(tracks[0].title, 'One More Time');
  });

  it('Deezer báo lỗi thì nói rõ', async () => {
    await assert.rejects(
      deezerTracks('https://www.deezer.com/track/1', {
        fetchImpl: async () => ({ ok: true, json: async () => ({ error: { message: 'no data' } }) }),
      }),
      /Deezer báo lỗi/,
    );
  });
});

describe('spotifyTracks — nhiều bài từ Spotify', () => {
  it('không có API key: link bài lẻ vẫn đọc được qua oEmbed', async () => {
    const tracks = await spotifyTracks('https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT', {
      fetchImpl: async () => ({ ok: true, json: async () => ({ title: 'Spotify Embed: Chờ Đợi Có Đáng Sợ' }) }),
    });
    assert.equal(tracks.length, 1);
    assert.equal(tracks[0].title, 'Chờ Đợi Có Đáng Sợ');
  });

  it('không có API key: album/playlist báo cần 2 biến môi trường', async () => {
    await assert.rejects(
      spotifyTracks('https://open.spotify.com/album/1abcDEF2345', { fetchImpl: async () => ({ ok: true }) }),
      /SPOTIFY_CLIENT_ID/,
    );
  });

  it('có API key: album trả về danh sách bài đầy đủ', async () => {
    const calls = [];
    const tracks = await spotifyTracks('https://open.spotify.com/album/1abcDEF2345', {
      clientId: 'id',
      clientSecret: 'secret',
      fetchImpl: async (url) => {
        calls.push(String(url));
        if (String(url).includes('accounts.spotify.com')) {
          return { ok: true, json: async () => ({ access_token: 't' }) };
        }
        return {
          ok: true,
          json: async () => ({
            items: [
              { name: 'Bài Một', duration_ms: 200000, artists: [{ name: 'Ca Sĩ' }], album: { images: [{ url: 'https://i/x.jpg' }] } },
              { name: 'Bài Hai', duration_ms: 180000, artists: [] },
            ],
          }),
        };
      },
      maxTracks: 5,
    });
    assert.equal(tracks.length, 2);
    assert.equal(tracks[0].title, 'Bài Một');
    assert.equal(tracks[0].duration, 200);
    assert.equal(tracks[0].thumbnail, 'https://i/x.jpg');
    assert.ok(calls.some((url) => url.includes('/albums/1abcDEF2345/tracks')));
  });
});
