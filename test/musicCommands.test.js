/**
 * Test phần lệnh của nhạc: nút ⏹ Dừng / ⏭ Bỏ bài và lệnh /luunhac.
 * Dùng interaction + ctx giả, không gọi Discord, không gọi mạng.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { handleLibraryCommand, handleMusicButton, handleMusicCommand } from '../src/commands.js';

function fakeInteraction({ customId = null, options = {}, userInChannel = 'C1' } = {}) {
  const replies = [];
  const edits = [];
  return {
    replies,
    edits,
    customId,
    guildId: 'G1',
    channelId: 'T1',
    user: { id: 'U1', username: 'nngbt' },
    member: {
      voice: { channelId: userInChannel },
      permissions: { has: () => false },
    },
    guild: { voiceAdapterCreator: () => {} },
    isButton: () => Boolean(customId),
    isChatInputCommand: () => !customId,
    options: {
      getString: (name) => options[name] ?? null,
      getBoolean: (name) => options[name] ?? null,
    },
    message: {
      async edit(payload) {
        this.edits.push(payload);
      },
      async delete() {
        this.deleted = true;
      },
      edits: [],
      deleted: false,
    },
    async reply(payload) {
      replies.push(payload);
    },
    async deferReply() {
      replies.push({ deferred: true });
    },
    async editReply(payload) {
      edits.push(payload);
    },
  };
}

function fakeCtx({ libraryItems = [], overrides = {} } = {}) {
  const calls = { stop: 0, skip: 0, pause: 0, paused: false, seek: [], removed: [], saved: [], enqueued: [] };
  const items = [...libraryItems];
  const ctx = {
    config: { privacyRoleId: null, voiceAllowedIds: null, musicMaxMinutes: 120 },
    settings: { get: () => null },
    logger: { info() {}, warning() {}, error() {} },
    music: {
      library: {
        get: (id) => items.find((item) => item.id === id) ?? null,
        list: () => items,
      },
      status: () => ({ current: { title: 'Bài A' }, tracks: [], channelId: 'C1' }),
      skip: () => {
        calls.skip += 1;
        return true;
      },
      position: () => 0,
      seek: async (guildId, seconds) => {
        calls.seek.push(seconds);
        return seconds;
      },
      isPaused: () => Boolean(calls.paused),
      togglePause: () => {
        calls.pause += 1;
        calls.paused = !calls.paused;
        return calls.paused ? 'paused' : 'resumed';
      },
      stop: async () => {
        calls.stop += 1;
        return true;
      },
      listSaved: () => items,
      removeSaved: async (id) => {
        calls.removed.push(id);
        const item = items.find((entry) => entry.id === id);
        return item ?? null;
      },
      saveToLibrary: async ({ url, savedBy }) => {
        calls.saved.push({ url, savedBy });
        return { id: 'm9', title: 'Ca khúc mới', sizeBytes: 2 * 1024 * 1024, duration: 100 };
      },
      enqueue: async (input) => {
        calls.enqueued.push(input);
        return { position: 1, track: { title: 'Bài A' } };
      },
      // link thường: trả về đúng 1 bài (Spotify/playlist do music.resolveInputs lo)
      resolveInputs: async (parsed) => [{ url: parsed.url, source: parsed.source ?? 'tiktok' }],
    },
    ...overrides,
  };
  return { ctx, calls };
}

describe('Nút trên thông báo đang phát', () => {
  it('nút Dừng gọi music.stop()', async () => {
    const interaction = fakeInteraction({ customId: 'music:stop' });
    const { ctx, calls } = fakeCtx();
    await handleMusicButton(interaction, ctx);
    assert.equal(calls.stop, 1);
    assert.match(interaction.replies[0].embeds[0].data.description, /dừng nhạc/i);
  });

  it('nút Bỏ bài gọi music.skip()', async () => {
    const interaction = fakeInteraction({ customId: 'music:skip' });
    const { ctx, calls } = fakeCtx();
    await handleMusicButton(interaction, ctx);
    assert.equal(calls.skip, 1);
    assert.equal(calls.stop, 0);
    assert.match(interaction.replies[0].embeds[0].data.description, /bỏ bài/i);
  });

  it('nút Tạm dừng: đổi sang Tiếp tục và cập nhật thẻ nhạc', async () => {
    const interaction = fakeInteraction({ customId: 'music:pause' });
    const { ctx, calls } = fakeCtx();
    await handleMusicButton(interaction, ctx);

    assert.equal(calls.pause, 1);
    assert.match(interaction.replies[0].embeds[0].data.description, /tạm dừng/i);

    const edited = interaction.message.edits.at(-1);
    assert.ok(edited, 'phải sửa lại thẻ nhạc đang hiện');
    assert.match(edited.embeds[0].data.author.name, /TẠM DỪNG/);
    const labels = edited.components[0].components.map((button) => button.data.label);
    assert.deepEqual(labels, ['Tiếp tục', '15 giây', '15 giây', 'Bỏ bài', 'Dừng']);
  });

  it('bấm Tạm dừng lần 2 thì phát tiếp', async () => {
    const interaction = fakeInteraction({ customId: 'music:pause' });
    const { ctx, calls } = fakeCtx();
    await handleMusicButton(interaction, ctx);
    const second = fakeInteraction({ customId: 'music:pause' });
    await handleMusicButton(second, ctx);

    assert.equal(calls.paused, false);
    assert.match(second.replies[0].embeds[0].data.description, /tiếp tục/i);
  });

  it('bấm Bỏ bài thì thẻ cũ bị khoá nút ngay', async () => {
    const interaction = fakeInteraction({ customId: 'music:skip' });
    const { ctx } = fakeCtx();
    await handleMusicButton(interaction, ctx);
    const edited = interaction.message.edits.at(-1);
    assert.ok(edited, 'phải cập nhật thẻ cũ');
    for (const button of edited.components[0].components) {
      assert.equal(button.data.disabled, true, 'nút phải xám đi để không bấm lại được');
    }
  });

  it('bấm Dừng thì XOÁ thẻ nhạc (không để lại thẻ rác)', async () => {
    const interaction = fakeInteraction({ customId: 'music:stop' });
    const { ctx } = fakeCtx();
    await handleMusicButton(interaction, ctx);
    assert.equal(interaction.message.deleted, true, 'phải xoá tin nhắn thẻ nhạc');
    assert.equal(interaction.message.edits.length, 0, 'không sửa thẻ nữa, xoá luôn');
  });

  it('tắt MUSIC_CARD_AUTO_DELETE thì chỉ đổi thành ĐÃ DỪNG và khoá nút', async () => {
    const interaction = fakeInteraction({ customId: 'music:stop' });
    const { ctx } = fakeCtx({ overrides: { config: { musicCardAutoDelete: false } } });
    await handleMusicButton(interaction, ctx);
    assert.equal(interaction.message.deleted, false);
    const edited = interaction.message.edits.at(-1);
    assert.match(edited.embeds[0].data.author.name, /ĐÃ DỪNG/);
    for (const button of edited.components[0].components) {
      assert.equal(button.data.disabled, true);
    }
  });

  it('nút tua 15 giây gọi seek đúng vị trí', async () => {
    const interaction = fakeInteraction({ customId: 'music:fwd15' });
    const { ctx, calls } = fakeCtx();
    await handleMusicButton(interaction, ctx);
    assert.equal(calls.seek.at(-1), 15, 'đang ở 0:00 + 15 giây');
    assert.match(interaction.replies[0].embeds[0].data.description, /0:15/);
  });

  it('người ở kênh khác bấm thì bị chặn', async () => {
    const interaction = fakeInteraction({ customId: 'music:stop', userInChannel: 'C-khác' });
    const { ctx, calls } = fakeCtx();
    await handleMusicButton(interaction, ctx);
    assert.equal(calls.stop, 0);
    assert.match(interaction.replies[0].embeds[0].data.description, /cùng kênh thoại/i);
  });
});

describe('/nhac — neo thẻ điều khiển vào tin nhắn lệnh', () => {
  it('nhận link thì nhớ tin nhắn để sau này sửa thành thẻ', async () => {
    const remembered = [];
    const { ctx, calls } = fakeCtx({
      overrides: { musicCardAnchors: { remember: (guildId, interaction) => remembered.push({ guildId, interaction }) } },
    });
    const interaction = fakeInteraction({ options: { link: 'https://www.tiktok.com/@a/video/1' } });

    await handleMusicCommand(interaction, ctx);

    assert.equal(calls.enqueued.length, 1, 'phải đưa bài vào hàng đợi');
    assert.equal(remembered.length, 1, 'phải nhớ tin nhắn /nhac');
    assert.equal(remembered[0].guildId, 'G1');
    assert.equal(remembered[0].interaction, interaction);
  });

  it('link sai thì không nhớ gì (không có thẻ để sửa)', async () => {
    const remembered = [];
    const { ctx } = fakeCtx({
      overrides: { musicCardAnchors: { remember: (guildId, interaction) => remembered.push({ guildId, interaction }) } },
    });
    const interaction = fakeInteraction({ options: { link: 'http://localhost/nhac.mp3' } });

    await handleMusicCommand(interaction, ctx);

    assert.equal(remembered.length, 0);
    assert.ok(interaction.edits.length >= 1, 'vẫn phải trả lời lỗi cho người dùng');
  });
});

describe('/luunhac', () => {
  it('không có link => xem kho nhạc', async () => {
    const interaction = fakeInteraction({ options: {} });
    const { ctx } = fakeCtx({
      libraryItems: [{ id: 'm1', title: 'Bài Một', duration: 200 }],
    });
    await handleLibraryCommand(interaction, ctx);
    const text = interaction.edits[0].embeds[0].data.description;
    assert.match(text, /Bài Một/);
    assert.match(text, /`m1`/);
  });

  it('kho trống thì hướng dẫn cách lưu', async () => {
    const interaction = fakeInteraction({ options: {} });
    const { ctx } = fakeCtx({ libraryItems: [] });
    await handleLibraryCommand(interaction, ctx);
    assert.match(interaction.edits[0].embeds[0].data.description, /Kho nhạc đang trống/);
  });

  it('có link => lưu vào kho và trả mã bài', async () => {
    const interaction = fakeInteraction({ options: { link: 'https://www.tiktok.com/@a/video/1' } });
    const { ctx, calls } = fakeCtx();
    await handleLibraryCommand(interaction, ctx);
    assert.equal(calls.saved.length, 1);
    assert.equal(calls.saved[0].savedBy, 'U1');
    const text = interaction.edits.at(-1).embeds[0].data.description;
    assert.match(text, /m9/);
    assert.match(text, /2\.0 MB/);
  });

  it('lưu được link YouTube vào kho', async () => {
    const interaction = fakeInteraction({ options: { link: 'https://youtube.com/watch?v=1' } });
    const { ctx, calls } = fakeCtx();
    await handleLibraryCommand(interaction, ctx);
    assert.equal(calls.saved.length, 1, 'phải tải và lưu bài YouTube');
  });

  it('link mạng nội bộ thì báo lỗi ngay', async () => {
    const interaction = fakeInteraction({ options: { link: 'http://127.0.0.1/a.mp3' } });
    const { ctx, calls } = fakeCtx();
    await handleLibraryCommand(interaction, ctx);
    assert.equal(calls.saved.length, 0);
    assert.match(interaction.edits[0].embeds[0].data.description, /mạng nội bộ/);
  });

  it('xoa:<id> thì xoá bài', async () => {
    const interaction = fakeInteraction({ options: { xoa: 'm1' } });
    const { ctx, calls } = fakeCtx({ libraryItems: [{ id: 'm1', title: 'Bài Một' }] });
    await handleLibraryCommand(interaction, ctx);
    assert.deepEqual(calls.removed, ['m1']);
    assert.match(interaction.edits[0].embeds[0].data.description, /Đã xoá/);
  });

  it('xoá mã không tồn tại thì báo không tìm thấy', async () => {
    const interaction = fakeInteraction({ options: { xoa: 'khong-co' } });
    const { ctx } = fakeCtx({ libraryItems: [] });
    await handleLibraryCommand(interaction, ctx);
    assert.match(interaction.edits[0].embeds[0].data.description, /Không tìm thấy/);
  });
});
