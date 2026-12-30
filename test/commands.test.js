import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ApplicationCommandType, ChannelType, PermissionFlagsBits } from 'discord.js';

import {
  CONTEXT_MENU_NAME,
  VOICE_CHANNEL_TYPES,
  commandData,
  isVoiceChannelType,
} from '../src/commands.js';
import { buildIntents, matchesPrefix } from '../src/index.js';

const data = commandData();
const byName = (name) => data.find((command) => command.name === name);

describe('commandData', () => {
  it('có đủ 11 lệnh', () => {
    assert.deepEqual(
      data.map((command) => command.name).sort(),
      [
        'chuyenkenh',
        'help',
        'kenhlog',
        'ngatketnoi',
        'taikhoan',
        'thoigian',
        'treothoat',
        'nhac',
        'luunhac',
        'whois',
        CONTEXT_MENU_NAME,
      ].sort(),
    );
  });

  it('/treothoat có kenh (chỉ kênh thoại) và tat', () => {
    const command = byName('treothoat');
    assert.ok(command);
    const kenh = command.options.find((option) => option.name === 'kenh');
    assert.deepEqual(kenh.channel_types, [ChannelType.GuildVoice, ChannelType.GuildStageVoice]);
    assert.ok(!kenh.required);
    assert.ok(command.options.find((option) => option.name === 'tat'));
    assert.equal(Number(command.default_member_permissions), Number(PermissionFlagsBits.ManageGuild));
  });

  it('/nhac có link + các cờ điều khiển, ai cũng dùng được', () => {
    const command = byName('nhac');
    assert.ok(command);
    const names = command.options.map((option) => option.name);
    assert.deepEqual(names, ['link', 'file', 'luu', 'hangdoi', 'bo', 'dung', 'roi']);
    const file = command.options.find((option) => option.name === 'file');
    assert.equal(file.type, 11, 'file là ATTACHMENT (11) — nhận file nhạc trong máy');
    const link = command.options.find((option) => option.name === 'link');
    assert.equal(link.type, 3); // STRING
    assert.ok(!link.required);
    for (const flag of ['hangdoi', 'bo', 'dung', 'roi']) {
      assert.equal(command.options.find((option) => option.name === flag).type, 5); // BOOLEAN
    }
    assert.ok(command.default_member_permissions === undefined);
  });

  it('/luunhac có link + xoa + danhsach, cần quyền Quản lý server', () => {
    const command = byName('luunhac');
    assert.ok(command);
    assert.deepEqual(
      command.options.map((option) => option.name),
      ['link', 'xoa', 'danhsach'],
    );
    assert.equal(Number(command.default_member_permissions), Number(PermissionFlagsBits.ManageGuild));
  });

  it('/ngatketnoi có user bắt buộc và ly_do tuỳ chọn', () => {
    const command = byName('ngatketnoi');
    assert.ok(command);
    const user = command.options.find((option) => option.name === 'user');
    assert.ok(user.required);
    const reason = command.options.find((option) => option.name === 'ly_do');
    assert.ok(reason);
    assert.ok(!reason.required);
    assert.equal(Number(command.default_member_permissions), Number(PermissionFlagsBits.MoveMembers));
  });

  it('/chuyenkenh cần user + kenh và có ly_do', () => {
    const command = byName('chuyenkenh');
    assert.ok(command);
    const names = command.options.map((option) => option.name).sort();
    assert.deepEqual(names, ['kenh', 'ly_do', 'user'].sort());
    assert.ok(command.options.find((option) => option.name === 'kenh').required);
  });

  it('isVoiceChannelType chỉ đúng kênh thoại/sân khấu (không dựa vào prototype)', () => {
    assert.deepEqual(VOICE_CHANNEL_TYPES, [ChannelType.GuildVoice, ChannelType.GuildStageVoice]);
    assert.equal(isVoiceChannelType(ChannelType.GuildVoice), true);
    assert.equal(isVoiceChannelType(ChannelType.GuildStageVoice), true);
    assert.equal(isVoiceChannelType(ChannelType.GuildText), false);
    assert.equal(isVoiceChannelType(ChannelType.GuildCategory), false);
    assert.equal(isVoiceChannelType('2'), true, 'chấp nhận type dạng chuỗi');
    assert.equal(isVoiceChannelType(undefined), false);
  });

  it('/chuyenkenh chỉ cho chọn kênh thoại (2) và kênh sân khấu (13)', () => {
    const kenh = byName('chuyenkenh').options.find((option) => option.name === 'kenh');
    assert.deepEqual(kenh.channel_types, [ChannelType.GuildVoice, ChannelType.GuildStageVoice]);
    assert.ok(!kenh.channel_types.includes(ChannelType.GuildText), 'không được cho chọn kênh chữ');
  });

  it('/kenhlog có option kenh (kênh chữ) và tat', () => {
    const command = byName('kenhlog');
    assert.ok(command);
    const names = command.options.map((option) => option.name);
    assert.deepEqual(names.sort(), ['kenh', 'tat'].sort());
    const kenh = command.options.find((option) => option.name === 'kenh');
    assert.ok(!kenh.required, 'kenh là tuỳ chọn (bỏ trống để xem kênh hiện tại)');
  });

  it('/thoigian có option user tuỳ chọn, không bắt buộc', () => {
    const command = byName('thoigian');
    assert.ok(command);
    const user = command.options.find((option) => option.name === 'user');
    assert.ok(user);
    assert.ok(!user.required, 'option user phải là tuỳ chọn');
    assert.equal(command.default_member_permissions, undefined, 'ai cũng xem được của chính mình');
  });

  it('mọi lệnh chat đều guild-only (contexts = [Guild])', () => {
    for (const command of data.filter((item) => item.type === ApplicationCommandType.ChatInput)) {
      assert.deepEqual(command.contexts, [0], `/${command.name} phải là guild-only`);
      assert.ok(command.description, `/${command.name} thiếu description`);
      assert.ok(command.description.length <= 100);
    }
  });

  it('/whois có option user bắt buộc + rieng_tu tuỳ chọn', () => {
    const options = byName('whois').options;
    const user = options.find((option) => option.name === 'user');
    const riengTu = options.find((option) => option.name === 'rieng_tu');
    assert.equal(user.required, true);
    assert.equal(user.type, 6); // USER
    assert.equal(riengTu.required, false);
    assert.equal(riengTu.type, 5); // BOOLEAN
  });

  it('/taikhoan có 4 lệnh con và gate quyền Quản lý server', () => {
    const command = byName('taikhoan');
    assert.deepEqual(
      command.options.map((option) => option.name),
      ['list', 'add', 'remove', 'note'],
    );
    assert.equal(Number(command.default_member_permissions), Number(PermissionFlagsBits.ManageGuild));
  });

  it('/taikhoan add có đủ option cần thiết', () => {
    const add = byName('taikhoan').options.find((option) => option.name === 'add');
    const names = add.options.map((option) => option.name);
    assert.deepEqual(names, [
      'user',
      'type',
      'handle',
      'label',
      'url',
      'visibility',
      'verified',
      'note',
    ]);
    const visibility = add.options.find((option) => option.name === 'visibility');
    assert.deepEqual(
      visibility.choices.map((choice) => choice.value),
      ['public', 'restricted'],
    );
  });

  it('menu chuột phải là loại USER', () => {
    const menu = byName(CONTEXT_MENU_NAME);
    assert.equal(menu.type, ApplicationCommandType.User);
    assert.deepEqual(menu.contexts, [0]);
  });

  it('JSON gửi lên Discord hợp lệ (serialize được)', () => {
    const encoded = JSON.stringify(data);
    assert.ok(encoded.includes('whois'));
    for (const command of data) {
      assert.equal(typeof command.name, 'string');
      assert.ok(command.name.length > 0 && command.name.length <= 32);
      if (command.type === ApplicationCommandType.ChatInput) {
        // Tên lệnh slash chỉ được gồm chữ thường, số, gạch dưới/gạch ngang.
        assert.match(command.name, /^[a-z0-9_-]+$/);
      }
    }
  });
});

describe('matchesPrefix', () => {
  const cases = [
    ['!info @user', true],
    ['!info', true],
    ['!info\n<@123>', true],
    ['!info <@!123>', true],
    ['!information @user', false],
    ['!infooo', false],
    ['hello !info @user', false],
    ['', false],
  ];
  for (const [content, expected] of cases) {
    it(`"${content}" -> ${expected}`, () => {
      assert.equal(matchesPrefix(content, '!info'), expected);
    });
  }
});

describe('buildIntents', () => {
  const base = { mentionTrigger: 'bot', presenceIntent: false };

  it('bật MessageContent khi cần đọc mention', () => {
    const intents = buildIntents(base);
    assert.ok(intents.includes(32768)); // MessageContent
  });

  it('tắt MessageContent khi MENTION_TRIGGER=off', () => {
    const intents = buildIntents({ ...base, mentionTrigger: 'off' });
    assert.ok(!intents.includes(32768));
  });

  it('chỉ bật presence khi được yêu cầu', () => {
    assert.ok(!buildIntents(base).includes(256)); // GuildPresences
    assert.ok(buildIntents({ ...base, presenceIntent: true }).includes(256));
  });
});
