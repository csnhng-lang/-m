import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createAccount } from '../src/accounts.js';
import {
  FIELD_NAME_LIMIT,
  FIELD_VALUE_LIMIT,
  buildErrorEmbed,
  buildHelpEmbed,
  buildMusicButtons,
  buildMusicSeekMenu,
  buildMusicStoppedButtons,
  buildNowPlayingEmbed,
  buildProgressBar,
  buildProfileEmbed,
  embedLength,
} from '../src/embeds.js';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.now();

function makeTarget(overrides = {}) {
  return {
    userId: '123456789012345678',
    username: 'csnhng',
    displayName: 'Cao Sỹ Nhân',
    nickname: 'nhan',
    isBot: false,
    createdAt: new Date(NOW - 900 * DAY),
    joinedAt: new Date(NOW - 120 * DAY),
    guildName: 'Test Guild',
    roles: [
      { name: '@everyone', position: 0, color: 0, isDefault: true },
      { name: 'Admin', position: 7, color: 0x00ff00, isDefault: false },
      { name: 'Dev', position: 3, color: 0x0000ff, isDefault: false },
    ],
    boostSince: new Date(NOW - 10 * DAY),
    status: 'online',
    activities: ['Visual Studio Code'],
    avatarUrl: 'https://cdn.discordapp.com/embed/avatars/0.png',
    bannerUrl: null,
    publicFlags: ['ActiveDeveloper', 'PremiumEarlySupporter'],
    accentColor: 0x123456,
    ...overrides,
  };
}

function makeProfile(accountCount = 3) {
  const accounts = [];
  for (let i = 0; i < accountCount; i += 1) {
    accounts.push(
      createAccount({
        type: i % 2 === 0 ? 'github' : 'steam',
        handle: `user${i}`,
        label: `Tài khoản ${i}`,
        url: `https://example.com/${i}`,
        visibility: i === accountCount - 1 ? 'restricted' : 'public',
      }),
    );
  }
  return {
    userId: '123456789012345678',
    displayName: '',
    notes: 'Ghi chú nội bộ: đã xác minh CCCD.',
    accounts,
    updatedAt: new Date().toISOString(),
  };
}

const fieldNames = (embed) => (embed.toJSON().fields ?? []).map((field) => field.name);
const fieldValue = (embed, needle) =>
  (embed.toJSON().fields ?? []).find((field) => field.name.includes(needle))?.value ?? '';

describe('buildProfileEmbed', () => {
  it('có đủ các mục cơ bản', () => {
    const embed = buildProfileEmbed(makeTarget(), makeProfile(), {});
    const names = fieldNames(embed);
    assert.ok(names.includes('👤 Tài khoản Discord'));
    assert.ok(names.includes('🔗 Tài khoản liên kết'));
    assert.ok(embed.toJSON().title.startsWith('Hồ sơ:'));
  });

  it('tài khoản restricted bị ẩn với người thường', () => {
    const embed = buildProfileEmbed(makeTarget(), makeProfile(3), { isStaff: false });
    const value = fieldValue(embed, 'liên kết');
    assert.ok(!value.includes('user2'));
    assert.ok(value.includes('user0'));
  });

  it('staff xem riêng tư thấy tài khoản restricted', () => {
    const embed = buildProfileEmbed(makeTarget(), makeProfile(3), {
      isStaff: true,
      showPrivate: true,
    });
    assert.ok(fieldValue(embed, 'liên kết').includes('user2'));
  });

  it('staff xem công khai: ẩn restricted kèm ghi chú', () => {
    const embed = buildProfileEmbed(makeTarget(), makeProfile(3), {
      isStaff: true,
      showPrivate: false,
    });
    const value = fieldValue(embed, 'liên kết');
    assert.ok(!value.includes('user2'));
    assert.ok(value.includes('bị ẩn'));
  });

  it('ghi chú chỉ hiện với staff', () => {
    const publicEmbed = buildProfileEmbed(makeTarget(), makeProfile(), { isStaff: false });
    const staffEmbed = buildProfileEmbed(makeTarget(), makeProfile(), { isStaff: true });
    assert.ok(!fieldNames(publicEmbed).some((name) => name.includes('Ghi chú')));
    assert.ok(fieldNames(staffEmbed).some((name) => name.includes('Ghi chú')));
  });

  it('không có hồ sơ vẫn render', () => {
    const embed = buildProfileEmbed(makeTarget(), null, {});
    assert.match(fieldValue(embed, 'liên kết'), /Chưa có tài khoản/);
  });

  it('người không ở trong server', () => {
    const embed = buildProfileEmbed(
      makeTarget({ joinedAt: null, roles: [], guildName: 'G' }),
      null,
      {},
    );
    assert.ok(fieldNames(embed).includes('👤 Tài khoản Discord'));
    assert.ok(!fieldNames(embed).includes('🎭 Vai trò'));
  });

  it('màu lấy theo vai trò cao nhất', () => {
    const embed = buildProfileEmbed(makeTarget(), null, {});
    assert.equal(embed.toJSON().color, 0x00ff00);
  });

  it('vô hiệu hoá markdown do người dùng nhập', () => {
    const target = makeTarget({ displayName: '@everyone **hacked**', nickname: null });
    const profile = {
      userId: '1',
      displayName: '',
      notes: '',
      accounts: [createAccount({ type: 'github', handle: '**x**' })],
      updatedAt: null,
    };
    const embed = buildProfileEmbed(target, profile, {});
    assert.ok(!embed.toJSON().title.includes('**hacked**'));
    assert.ok(fieldValue(embed, 'liên kết').includes('\\*\\*x\\*\\*'));
  });

  it('hiện phần GitHub công khai', () => {
    const profile = makeProfile(1);
    const embed = buildProfileEmbed(makeTarget(), profile, {
      githubProfiles: {
        user0: {
          login: 'user0',
          htmlUrl: 'https://github.com/user0',
          name: 'User Zero',
          bio: 'dev',
          company: '',
          location: '',
          publicRepos: 12,
          followers: 34,
          following: 1,
          createdAt: new Date(NOW - 400 * DAY),
        },
      },
    });
    const value = fieldValue(embed, 'GitHub');
    assert.ok(value.includes('12 repo'));
    assert.ok(value.includes('34 follower'));
  });

  it('báo lỗi GitHub mà không sập', () => {
    const embed = buildProfileEmbed(makeTarget(), makeProfile(1), {
      githubErrors: { user0: 'Hết quota GitHub API' },
    });
    assert.ok(fieldValue(embed, 'GitHub').includes('quota'));
  });

  it('footer ghi người yêu cầu', () => {
    const embed = buildProfileEmbed(makeTarget(), makeProfile(), { requestedBy: 'Admin' });
    assert.ok(embed.toJSON().footer.text.includes('Admin'));
  });
});

describe('giới hạn của Discord', () => {
  function stressProfile() {
    const accounts = Array.from({ length: 40 }, (_, i) =>
      createAccount({
        type: 'github',
        handle: `very-long-handle-${i}-${'x'.repeat(20)}`,
        label: `Nhãn dài ${'y'.repeat(40)}`,
        url: `https://example.com/${i}`,
        note: `ghi chú ${'z'.repeat(120)}`,
      }),
    );
    return { userId: '1', displayName: '', notes: 'n'.repeat(500), accounts, updatedAt: null };
  }

  it('tổng độ dài <= 6000 và từng field <= giới hạn', () => {
    const target = makeTarget({
      roles: Array.from({ length: 60 }, (_, i) => ({
        name: `Vai trò rất dài ${i}${'a'.repeat(20)}`,
        position: i,
        color: 0,
        isDefault: false,
      })),
      activities: ['a'.repeat(100), 'b'.repeat(100), 'c'.repeat(100)],
      publicFlags: Array(10).fill('ActiveDeveloper'),
    });
    const embed = buildProfileEmbed(target, stressProfile(), { isStaff: true });
    const data = embed.toJSON();
    assert.ok(embedLength(embed) <= 6000, `embed quá dài: ${embedLength(embed)}`);
    for (const field of data.fields) {
      assert.ok(field.name.length <= FIELD_NAME_LIMIT, `tên field quá dài: ${field.name.length}`);
      assert.ok(field.value.length <= FIELD_VALUE_LIMIT, `giá trị field quá dài: ${field.value.length}`);
    }
  });
});

describe('embed phụ trợ', () => {
  it('cắt ngắn mô tả lỗi', () => {
    const embed = buildErrorEmbed('x'.repeat(5000));
    assert.ok(embed.toJSON().description.length <= 4096);
  });

  it('bỏ ký tự vô hình', () => {
    const embed = buildErrorEmbed('a\u200bb\u202ec');
    assert.ok(!embed.toJSON().description.includes('\u200b'));
  });

  it('help embed cho mọi chế độ mention', () => {
    for (const trigger of ['bot', 'any', 'off']) {
      const embed = buildHelpEmbed({ prefix: '!info', mentionTrigger: trigger });
      assert.ok(embed.toJSON().title);
      assert.ok(embedLength(embed) <= 6000);
    }
  });

  it('help embed có mục Riêng tư khi bật privacy role', () => {
    const embed = buildHelpEmbed({
      prefix: '!info',
      mentionTrigger: 'bot',
      privacyEnabled: true,
    });
    assert.ok(fieldNames(embed).includes('Riêng tư'));
  });
});

describe('thẻ nhạc "đang phát"', () => {
  const TRACK = {
    title: 'LIST NHẠC MÙA ĐÔNG - OCEAN MUSIC',
    url: 'https://www.tiktok.com/@omns57/video/123',
    uploader: 'omns57',
    duration: 3502,
    requesterName: 'nguyenductrung0023',
    thumbnail: 'https://p16-sign.tiktokcdn.com/cover.jpg',
  };

  it('hiện đủ tiêu đề, kênh, thời lượng, hàng đợi và người yêu cầu', () => {
    const data = buildNowPlayingEmbed(TRACK, { queueLength: 0, channelName: 'nhac-chill' }).data;

    assert.equal(data.title, TRACK.title);
    assert.equal(data.url, TRACK.url);
    assert.match(data.author.name, /ĐANG PHÁT/);
    assert.match(data.author.name, /^▸/, 'icon đầu thẻ dùng mũi tên mảnh');
    assert.match(data.author.name, /nhac-chill/);
    assert.match(data.description, /omns57/);
    assert.match(data.description, /58:22/);
    assert.match(data.description, /0\*\* bài chờ/);
    assert.match(data.description, /nguyenductrung0023/);
    assert.equal(data.thumbnail.url, TRACK.thumbnail);
    assert.ok(data.timestamp, 'có mốc thời gian');
  });

  it('nguồn không trả tên người đăng thì KHÔNG hiện dòng "?"', () => {
    // yt-dlp hay trả uploader = "?" hoặc "Unknown" (SoundCloud) — trước đây thẻ có một dòng chỉ
    // có dấu "?" trông như lỗi.
    for (const uploader of ['?', 'Unknown', 'Unknown artist', ' . ', null, undefined, '']) {
      const data = buildNowPlayingEmbed({ ...TRACK, uploader }, { queueLength: 1 }).data;
      assert.doesNotMatch(data.description, /^\?\*\*$/m, `uploader=${uploader}`);
      assert.doesNotMatch(data.description.split('\n')[0], /^[...]$/, `uploader=${uploader}`);
    }
    // Có tên thật thì vẫn hiện.
    const real = buildNowPlayingEmbed(TRACK, { queueLength: 1 }).data;
    assert.match(real.description, /\*\*omns57\*\*/);
  });

  it('LUÔN có thanh tiến trình bằng ký tự, kể cả khi đính kèm ảnh thanh', () => {
    // Lỗi thật: thẻ nhạc trên điện thoại không hiện thanh nào vì bot chỉ dựa vào ảnh thanh tiến
    // trình (ảnh không hiển thị được là mất luôn thanh). Giờ thanh ký tự có mặt trong mọi thẻ.
    const withImage = buildNowPlayingEmbed(TRACK, {
      position: 100,
      barImage: 'bar.png',
      queueLength: 1,
    }).data;
    assert.match(withImage.description, /▰*🔘▱+/, 'phải còn thanh ký tự trong mô tả');
    assert.match(withImage.image?.url ?? '', /attachment:\/\/bar\.png/, 'ảnh thanh vẫn được đính');

    const withoutImage = buildNowPlayingEmbed(TRACK, { position: 100, queueLength: 1 }).data;
    assert.match(withoutImage.description, /▰*🔘▱+/, 'không có ảnh thì càng phải có thanh ký tự');
  });

  it('có thanh tiến trình theo vị trí đang phát', () => {
    const data = buildNowPlayingEmbed(TRACK, { position: 1751 }).data;
    assert.match(data.description, /▰+🔘▱+/);
    assert.match(data.description, /29:11/);   // vị trí
    assert.match(data.description, /58:22/);   // tổng thời lượng

    // Thanh tiến trình phải "chạy": cùng một bài, khác vị trí => khác số ô đã tô.
    const start = buildProgressBar(0, 100);
    const middle = buildProgressBar(50, 100);
    const end = buildProgressBar(100, 100);
    assert.match(start, /^🔘▱+/, 'ở đầu bài thì núm nằm ngoài cùng bên trái');
    assert.match(end, /^▰+🔘$/, 'gần hết bài thì núm nằm ngoài cùng bên phải');
    assert.ok(
      (middle.match(/▰/g) ?? []).length > (start.match(/▰/g) ?? []).length,
      'càng về sau càng nhiều ô sáng',
    );
    assert.ok(
      (end.match(/▰/g) ?? []).length > (middle.match(/▰/g) ?? []).length,
      'ô sáng tăng dần theo thời gian',
    );
  });

  it('có ảnh thanh tiến trình thì gắn ảnh VÀ vẫn giữ thanh ký tự dự phòng', () => {
    const data = buildNowPlayingEmbed(TRACK, { position: 10, barImage: 'bar.png' }).data;
    assert.equal(data.image.url, 'attachment://bar.png', 'gắn ảnh làm thanh phát');
    assert.match(data.description, /🔘/, 'thanh ký tự vẫn còn (phòng khi client không hiện ảnh)');
    assert.match(data.description, /0:10/);
  });

  it('tạm dừng thì đổi tiêu đề thẻ', () => {
    const data = buildNowPlayingEmbed(TRACK, { paused: true }).data;
    assert.match(data.author.name, /TẠM DỪNG/);
  });

  it('không có ảnh bìa / tiêu đề rỗng thì không làm hỏng thẻ', () => {
    const data = buildNowPlayingEmbed(
      { title: 'Bài không bìa', url: null, uploader: null, duration: 0, thumbnail: 'javascript:alert(1)' },
      {},
    ).data;
    assert.equal(data.thumbnail, undefined, 'không nhận URL lạ');
    assert.equal(data.url, undefined);
    assert.match(data.description, /0\*\* bài chờ/);
  });
});

describe('nút điều khiển nhạc', () => {
  it('nút mặc định: Tạm dừng · ⏪15 giây · 15 giây⏩ · Bỏ bài · Dừng', () => {
    const labels = buildMusicButtons().components.map((button) => button.data.label);
    assert.deepEqual(labels, ['Tạm dừng', '15 giây', '15 giây', 'Bỏ bài', 'Dừng']);
  });

  it('đang tạm dừng thì nút đầu thành Tiếp tục', () => {
    const labels = buildMusicButtons({ paused: true }).components.map((button) => button.data.label);
    assert.deepEqual(labels, ['Tiếp tục', '15 giây', '15 giây', 'Bỏ bài', 'Dừng']);
  });

  it('mọi nút đều có emoji (nhìn "đầm" hơn nút chữ trơn)', () => {
    for (const button of buildMusicButtons().components) {
      assert.ok(button.data.emoji?.name, `${button.data.label} phải có emoji`);
    }
  });

  it('ở đầu bài thì nút lùi bị khoá, gần hết bài thì nút tiến bị khoá', () => {
    const atStart = buildMusicButtons({ position: 0, duration: 100 }).components;
    assert.equal(atStart[1].data.disabled, true, 'đầu bài: không lùi được');
    assert.equal(atStart[2].data.disabled, false);

    const atEnd = buildMusicButtons({ position: 99, duration: 100 }).components;
    assert.equal(atEnd[2].data.disabled, true, 'gần hết: không tiến được');
  });

  it('màu nút: xanh lá phát · xám tua · tím bỏ bài · đỏ dừng', () => {
    const styles = buildMusicButtons({ position: 30, duration: 100 }).components.map(
      (button) => button.data.style,
    );
    // 3 = Success (xanh lá), 2 = Secondary (xám), 1 = Primary (tím), 4 = Danger (đỏ)
    assert.deepEqual(styles, [3, 2, 2, 1, 4]);
  });

  it('đã dừng thì cả hàng nút khoá lại', () => {
    for (const button of buildMusicStoppedButtons().components) {
      assert.equal(button.data.disabled, true);
    }
  });

  it('menu tua có các mốc bấm được, mốc cuối không vượt thời lượng', () => {
    const row = buildMusicSeekMenu({ duration: 3502, position: 100 });
    const options = row.components[0].options ?? row.components[0].data.options;
    assert.ok(options.length >= 5);
    assert.equal(row.components[0].data.custom_id, 'music:seek');
    assert.equal(options[0].data.value, '0');
    const last = Number(options.at(-1).data.value);
    assert.ok(last <= 3502, 'không vượt quá thời lượng bài');
    assert.ok(last >= 3400, 'mốc cuối phải gần hết bài');
  });
});
