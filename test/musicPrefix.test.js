/**
 * Test lệnh nhạc gõ chữ (`P!`, `p!`).
 *
 * Trọng tâm:
 * - Đọc đúng câu người dùng gõ (link, tên bài có dấu cách, file đính kèm, bo/dung/roi/kho).
 * - Tiền tố `P!` **không trùng bot khác**: `!p`, `!play`… không còn bị bot mình nhận.
 * - Không nuốt nhầm tin nhắn thường, và giữ luật cũ cho tiền tố kết thúc bằng chữ (`!playlist` ≠ `!play`).
 * - Lớp giả lập interaction: trả lời lần đầu bằng reply, các lần sau SỬA chính tin đó
 *   (để thẻ điều khiển neo đúng chỗ như `/nhac`).
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  MUSIC_PREFIXES,
  MessageMusicInteraction,
  parseMusicPrefixCommand,
} from '../src/musicPrefix.js';
import { handleMusicCommand } from '../src/commands.js';

function fakeMessage(content = '', { attachments = [], memberChannel = 'V1' } = {}) {
  const edits = [];
  const replyPayloads = [];
  const sent = {
    id: 'MSG-BOT-1',
    edits,
    edit: async (payload) => {
      edits.push(payload);
      return sent;
    },
    delete: async () => {
      sent.deleted = true;
    },
  };
  const message = {
    id: 'MSG-USER-1',
    content,
    guildId: 'G1',
    channelId: 'C1',
    guild: { id: 'G1', voiceAdapterCreator: () => {} },
    author: { id: 'U1', username: 'trung' },
    member: { id: 'U1', voice: memberChannel ? { channelId: memberChannel } : {} },
    channel: { id: 'C1', send: async () => sent },
    attachments: new Map(attachments.map((item, index) => [String(index), item])),
    reply: async (payload) => {
      replyPayloads.push(payload);
      return sent;
    },
  };
  message.attachments.first = () => message.attachments.values().next().value ?? null;
  return { message, sent, replyPayloads };
}

describe('parseMusicPrefixCommand — đọc câu người dùng gõ', () => {
  it('tiền tố mặc định là P! (đổi khỏi !p vì trùng bot khác)', () => {
    assert.deepEqual(MUSIC_PREFIXES, ['P!']);
  });

  it('nhận P! và p! (không phân biệt hoa thường)', () => {
    for (const prefix of ['P!', 'p!']) {
      const parsed = parseMusicPrefixCommand(`${prefix} https://youtu.be/abc`);
      assert.equal(parsed.action, 'play');
      assert.equal(parsed.link, 'https://youtu.be/abc');
    }
  });

  it('gõ dính liền cũng được: P!chờ đợi', () => {
    const parsed = parseMusicPrefixCommand('P!chờ đợi có đáng sợ');
    assert.equal(parsed.action, 'play');
    assert.equal(parsed.link, 'chờ đợi có đáng sợ');
  });

  it('KHÔNG còn nhận !p / !play (để không tranh lệnh với bot khác)', () => {
    assert.equal(parseMusicPrefixCommand('!p https://youtu.be/abc'), null);
    assert.equal(parseMusicPrefixCommand('!play abc'), null);
    assert.equal(parseMusicPrefixCommand('!nhac abc'), null);
  });

  it('link TikTok vẫn nhận như cũ', () => {
    const parsed = parseMusicPrefixCommand('P! https://www.tiktok.com/@a/video/1');
    assert.equal(parsed.action, 'play');
    assert.match(parsed.link, /tiktok\.com/);
  });

  it('tên bài có dấu cách thì lấy nguyên cả câu', () => {
    const parsed = parseMusicPrefixCommand('P! Chờ Đợi Có Đáng Sợ Andiez');
    assert.equal(parsed.action, 'play');
    assert.equal(parsed.link, 'Chờ Đợi Có Đáng Sợ Andiez');
  });

  it('tên bài bọc trong nháy thì bỏ nháy', () => {
    assert.equal(parseMusicPrefixCommand('P! "Chờ Đợi Có Đáng Sợ"').link, 'Chờ Đợi Có Đáng Sợ');
    assert.equal(parseMusicPrefixCommand("P! 'Nơi Này Có Anh'").link, 'Nơi Này Có Anh');
  });

  it('không phân biệt hoa thường và khoảng trắng thừa', () => {
    const parsed = parseMusicPrefixCommand('   p!    https://youtu.be/abc   ');
    assert.equal(parsed.action, 'play');
    assert.equal(parsed.link, 'https://youtu.be/abc');
  });

  it('các lệnh điều khiển: bo / dung / roi / hangdoi', () => {
    assert.equal(parseMusicPrefixCommand('P! bo').action, 'skip');
    assert.equal(parseMusicPrefixCommand('P! skip').action, 'skip');
    assert.equal(parseMusicPrefixCommand('P! bỏ').action, 'skip');
    assert.equal(parseMusicPrefixCommand('P! dung').action, 'stop');
    assert.equal(parseMusicPrefixCommand('P! dừng').action, 'stop');
    assert.equal(parseMusicPrefixCommand('P! roi').action, 'leave');
    assert.equal(parseMusicPrefixCommand('P! hangdoi').action, 'queue');
    assert.equal(parseMusicPrefixCommand('P! q').action, 'queue');
  });

  it('gõ dính liền với lệnh điều khiển: P!bo', () => {
    assert.equal(parseMusicPrefixCommand('P!bo').action, 'skip');
    assert.equal(parseMusicPrefixCommand('P!dung').action, 'stop');
  });

  it('không có gì sau tiền tố => xem hàng đợi', () => {
    assert.equal(parseMusicPrefixCommand('P!').action, 'queue');
    assert.equal(parseMusicPrefixCommand('p!   ').action, 'queue');
  });

  it('luu <mã> => phát bài trong kho; kho => xem danh sách', () => {
    const saved = parseMusicPrefixCommand('P! luu m1abc');
    assert.equal(saved.action, 'saved');
    assert.equal(saved.savedId, 'm1abc');
    const list = parseMusicPrefixCommand('P! kho');
    assert.equal(list.action, 'saved');
    assert.equal(list.savedId, null);
  });

  it('KHÔNG nuốt nhầm tin nhắn thường', () => {
    assert.equal(parseMusicPrefixCommand('!playlist hay quá'), null, '`!playlist` không phải lệnh bot');
    assert.equal(parseMusicPrefixCommand('!info @ai'), null, 'lệnh hồ sơ vẫn của bot');
    assert.equal(parseMusicPrefixCommand('mình thích bài này'), null);
    assert.equal(parseMusicPrefixCommand(''), null);
    assert.equal(parseMusicPrefixCommand('!'), null);
    assert.equal(parseMusicPrefixCommand('P'), null);
  });

  it('tiền tố kết thúc bằng CHỮ vẫn phải có khoảng trắng (luật cũ giữ nguyên)', () => {
    // ai đặt MUSIC_PREFIXES="!p" thì `!playlist` vẫn không bị hiểu nhầm
    assert.equal(parseMusicPrefixCommand('!playlist hay', { prefixes: ['!p'] }), null);
    assert.equal(parseMusicPrefixCommand('!p hay', { prefixes: ['!p'] }).action, 'play');
  });

  it('tắt được bằng danh sách rỗng', () => {
    assert.equal(parseMusicPrefixCommand('P! abc', { prefixes: [] }), null);
  });
});

describe('MessageMusicInteraction — giả lập interaction cho tin nhắn chữ', () => {
  it('trả lời lần đầu bằng reply, lần sau SỬA chính tin đó', async () => {
    const { message, sent, replyPayloads } = fakeMessage('P! https://youtu.be/abc');
    const adapter = new MessageMusicInteraction(message, { link: 'https://youtu.be/abc' });

    await adapter.deferReply();
    const first = await adapter.editReply({ embeds: [{ a: 1 }] });
    assert.equal(first, sent);
    assert.equal(replyPayloads.length, 1, 'phải reply vào tin nhắn của người dùng');
    assert.deepEqual(replyPayloads[0].allowedMentions, { parse: [], repliedUser: false });

    await adapter.editReply({ embeds: [{ a: 2 }], components: [] });
    assert.equal(replyPayloads.length, 1, 'lần sau không gửi tin mới');
    assert.equal(sent.edits.length, 1, 'mà sửa tin cũ (để thẻ nhạc neo đúng chỗ)');
  });

  it('bỏ cờ ephemeral (Discord không cho cờ này ở tin nhắn thường)', async () => {
    const { message, sent, replyPayloads } = fakeMessage();
    const adapter = new MessageMusicInteraction(message, {});
    await adapter.editReply({ content: 'x', flags: 64 });
    assert.equal(replyPayloads[0].flags, undefined, 'lần reply đầu cũng phải bỏ cờ');
    await adapter.editReply({ content: 'y', flags: 64 });
    assert.equal(sent.edits[0].flags, undefined);
    assert.equal(sent.edits[0].content, 'y');
  });

  it('message/fetchReply/deleteReply trỏ đúng tin của bot', async () => {
    const { message, sent } = fakeMessage();
    const adapter = new MessageMusicInteraction(message, {});
    assert.equal(adapter.message, null);
    await adapter.editReply({ content: 'Đã nhận link' });
    assert.equal(adapter.message, sent);
    assert.equal(await adapter.fetchReply(), sent);
    assert.equal(adapter.id, 'MSG-USER-1');
    assert.equal(adapter.guildId, 'G1');
    assert.equal(adapter.channelId, 'C1');
    assert.equal(adapter.member.voice.channelId, 'V1');
    assert.equal(await adapter.deleteReply(), true);
    assert.equal(sent.deleted, true);
  });

  it('options trả đúng link / file / cờ điều khiển', async () => {
    const file = { url: 'https://cdn.discordapp.com/a.mp3', size: 1024, name: 'a.mp3' };
    const { message } = fakeMessage();
    const play = new MessageMusicInteraction(message, { action: 'play', link: 'abc', attachment: file });
    assert.equal(play.options.getString('link'), 'abc');
    assert.equal(play.options.getAttachment('file'), file);
    assert.equal(play.options.getBoolean('bo'), null);

    const skip = new MessageMusicInteraction(message, { action: 'skip' });
    assert.equal(skip.options.getBoolean('bo'), true);
    assert.equal(skip.options.getBoolean('dung'), null);

    const queue = new MessageMusicInteraction(message, { action: 'queue' });
    assert.equal(queue.options.getBoolean('hangdoi'), true);

    const list = new MessageMusicInteraction(message, { action: 'saved', savedId: null });
    assert.equal(list.options.getBoolean('danhsach'), true);
    const saved = new MessageMusicInteraction(message, { action: 'saved', savedId: 'm1' });
    assert.equal(saved.options.getString('luu'), 'm1');
    assert.equal(saved.options.getBoolean('danhsach'), null);
  });
});

describe('P! — chạy đúng logic của /nhac', () => {
  function fakeCtx(overrides = {}) {
    const calls = { enqueued: [] };
    const ctx = {
      settings: { get: () => null },
      config: {},
      logger: { info: () => {}, warning: () => {} },
      music: {
        status: () => ({ current: null, tracks: [], channelId: null }),
        resolveInputs: async (parsed) => [{ url: parsed.url, source: parsed.source }],
        enqueue: async (input) => {
          calls.enqueued.push(input);
          return { position: calls.enqueued.length, track: { title: 'Bài', url: input.url } };
        },
      },
      musicCardAnchors: { remember: (guildId, interaction) => calls.anchored = { guildId, interaction } },
      ...overrides,
    };
    return { ctx, calls };
  }

  it('P! kèm link YouTube => vào hàng đợi + neo thẻ vào tin trả lời', async () => {
    const { message, sent, replyPayloads } = fakeMessage('P! https://youtu.be/abc');
    const { ctx, calls } = fakeCtx();
    const parsed = parseMusicPrefixCommand(message.content);
    const adapter = new MessageMusicInteraction(message, { link: parsed.link, action: parsed.action });

    await handleMusicCommand(adapter, ctx);

    assert.equal(calls.enqueued.length, 1, 'phải xếp bài');
    assert.equal(calls.enqueued[0].url, 'https://youtu.be/abc');
    assert.equal(replyPayloads.length, 1);
    assert.equal(calls.anchored.interaction, adapter, 'thẻ phải neo vào tin trả lời của P!');
    assert.equal(adapter.message, sent);
  });

  it('P! kèm TÊN BÀI => chuyển nguyên tên cho bước tìm nhạc', async () => {
    const { message } = fakeMessage('P! Chờ Đợi Có Đáng Sợ');
    const { ctx, calls } = fakeCtx();
    let queried = null;
    ctx.music.resolveInputs = async (parsed) => {
      queried = parsed;
      return [{ url: 'https://soundcloud.com/a/b', source: 'soundcloud' }];
    };
    const parsed = parseMusicPrefixCommand(message.content);
    const adapter = new MessageMusicInteraction(message, { link: parsed.link, action: parsed.action });

    await handleMusicCommand(adapter, ctx);

    assert.equal(queried.kind, 'search');
    assert.equal(queried.query, 'Chờ Đợi Có Đáng Sợ');
    assert.equal(calls.enqueued.length, 1);
  });

  it('P! kèm FILE nhạc => gọi enqueueAttachment (không cần link)', async () => {
    const file = { url: 'https://cdn.discordapp.com/a.mp3', size: 2048, name: 'a.mp3' };
    const { message } = fakeMessage('P!', { attachments: [file] });
    const { ctx, calls } = fakeCtx();
    calls.attachments = [];
    ctx.music.enqueueAttachment = async ({ attachment, ...rest }) => {
      calls.attachments.push({ attachment, rest });
      return { position: 1, track: { title: 'a.mp3' } };
    };
    const adapter = new MessageMusicInteraction(message, { action: 'play', attachment: file });

    await handleMusicCommand(adapter, ctx);

    assert.equal(calls.attachments.length, 1, 'phải nhận file đính kèm');
    assert.equal(calls.attachments[0].attachment.name, 'a.mp3');
    assert.equal(calls.enqueued.length, 0);
  });

  it('P! bo => bỏ bài đang phát (không xếp bài mới)', async () => {
    const { message } = fakeMessage('P! bo');
    const { ctx, calls } = fakeCtx();
    calls.skipped = 0;
    ctx.music.status = () => ({ current: { title: 'Bài cũ' }, tracks: [], channelId: 'V1' });
    ctx.music.skip = () => { calls.skipped += 1; };
    const adapter = new MessageMusicInteraction(message, { action: 'skip' });

    await handleMusicCommand(adapter, ctx);

    assert.equal(calls.skipped, 1);
    assert.equal(calls.enqueued.length, 0);
  });
});
