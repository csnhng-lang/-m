/**
 * Test ghi nhận ra/vào kênh thoại + định dạng giờ Việt Nam.
 */

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import {
  buildVoiceEventEmbed,
  buildVoiceStatsEmbed,
  embedLength,
  withReasonField,
} from '../src/embeds.js';
import {
  VoiceLogError,
  VoiceTracker,
  formatClock,
  formatSpokenTime,
  formatVnDate,
  formatVnDateLong,
  formatVnDateTime,
  formatVnTime,
  humanDurationSeconds,
  planVoiceSync,
  startOfVnDay,
  timeOfDay,
  vnDayKey,
  vnParts,
} from '../src/voice.js';

function tempPath() {
  return join(mkdtempSync(join(tmpdir(), 'voice-')), 'voice-log.json');
}

function fixedClock(iso) {
  let current = new Date(iso);
  const now = () => current;
  now.advance = (ms) => {
    current = new Date(current.getTime() + ms);
  };
  now.set = (nextIso) => {
    current = new Date(nextIso);
  };
  return now;
}

describe('định dạng giờ Việt Nam', () => {
  it('đổi UTC sang giờ VN (UTC+7)', () => {
    const date = new Date('2026-11-17T14:35:00Z'); // 21:35 VN
    const p = vnParts(date);
    assert.equal(p.hour, 21);
    assert.equal(p.minute, 35);
    assert.equal(p.day, 17);
    assert.equal(p.month, 11);
    assert.equal(p.year, 2026);
    assert.equal(p.weekday, 'Thứ Ba');
  });

  it('phân buổi trong ngày', () => {
    assert.Equal;
    assert.equal(timeOfDay(6), 'sáng');
    assert.equal(timeOfDay(10), 'sáng');
    assert.equal(timeOfDay(11), 'trưa');
    assert.equal(timeOfDay(13), 'chiều');
    assert.equal(timeOfDay(17), 'chiều');
    assert.equal(timeOfDay(19), 'tối');
    assert.equal(timeOfDay(23), 'đêm');
    assert.equal(timeOfDay(2), 'đêm');
  });

  it('in giờ 24h và cách nói tự nhiên', () => {
    assert.equal(formatClock('2026-11-17T14:35:00Z'), '21:35');
    assert.equal(formatSpokenTime('2026-11-17T14:35:00Z'), '9 giờ 35 tối');
    assert.equal(formatSpokenTime('2026-11-17T06:00:00Z'), '1 giờ chiều');
    assert.equal(formatSpokenTime('2026-11-17T00:05:00Z'), '7 giờ 05 sáng');
    assert.equal(formatVnTime('2026-11-17T14:35:00Z'), '21:35 (9 giờ 35 tối)');
  });

  it('ngày và ngày đầy đủ', () => {
    assert.equal(formatVnDate('2026-11-17T14:35:00Z'), '17/11/2026');
    assert.equal(formatVnDateLong('2026-11-17T14:35:00Z'), 'Thứ Ba, 17/11/2026');
    assert.equal(formatVnDateTime('2026-11-17T14:35:00Z'), '21:35 tối Thứ Ba 17/11/2026');
    assert.equal(vnDayKey('2026-11-17T14:35:00Z'), '2026-11-17');
  });

  it('thời lượng dạng tiếng Việt', () => {
    assert.equal(humanDurationSeconds(0), '0 giây');
    assert.equal(humanDurationSeconds(45), '45 giây');
    assert.equal(humanDurationSeconds(600), '10 phút');
    assert.equal(humanDurationSeconds(3725), '1 giờ 2 phút');
    assert.equal(humanDurationSeconds(7200), '2 giờ');
  });

  it('mốc bắt đầu ngày theo giờ VN là 17:00 UTC hôm trước', () => {
    const start = new Date(startOfVnDay(new Date('2026-11-17T14:35:00Z')));
    assert.equal(start.toISOString(), '2026-11-16T17:00:00.000Z');
  });
});

describe('VoiceTracker', () => {
  it('vào rồi ra: tính đúng thời lượng và lưu giờ', async () => {
    const path = tempPath();
    const now = fixedClock('2026-11-17T14:00:00Z'); // 21:00 VN
    const tracker = new VoiceTracker({ path, now });
    await tracker.load();

    const joined = await tracker.recordJoin({
      guildId: '1',
      userId: 'u1',
      channelId: 'c1',
      channelName: 'Phòng chung',
    });
    assert.equal(joined.joinedAt, '2026-11-17T14:00:00.000Z');

    now.advance(95 * 60 * 1000); // 1 giờ 35 phút
    const left = await tracker.recordLeave({ guildId: '1', userId: 'u1' });
    assert.equal(left.durationSeconds, 95 * 60);
    assert.equal(formatVnTime(left.joinedAt), '21:00 (9 giờ tối)');
    assert.equal(formatVnTime(left.leftAt), '22:35 (10 giờ 35 tối)');
  });

  it('bỏ qua bot, bỏ qua kênh AFK, bỏ qua đổi mute', async () => {
    const tracker = new VoiceTracker({ path: tempPath(), now: fixedClock('2026-11-17T14:00:00Z') });
    await tracker.load();

    const botEvent = await tracker.handleUpdate(
      { guildId: '1', channelId: null, member: { id: 'b1', bot: true } },
      { guildId: '1', channelId: 'c1', channelName: 'A', member: { id: 'b1', bot: true } },
    );
    assert.equal(botEvent.type, null);

    const afkEvent = await tracker.handleUpdate(
      { guildId: '1', channelId: null, member: { id: 'u1' }, isAfk: false },
      { guildId: '1', channelId: 'afk', channelName: 'AFK', member: { id: 'u1' }, isAfk: true },
    );
    assert.equal(afkEvent.type, null);

    const muteEvent = await tracker.handleUpdate(
      { guildId: '1', channelId: 'c1', member: { id: 'u1' } },
      { guildId: '1', channelId: 'c1', member: { id: 'u1' } },
    );
    assert.equal(muteEvent.type, null);
    assert.equal(tracker.size, 0);
  });

  it('vào -> chuyển kênh -> ra: đóng phiên cũ và mở phiên mới', async () => {
    const now = fixedClock('2026-11-17T14:00:00Z');
    const tracker = new VoiceTracker({ path: tempPath(), now });
    await tracker.load();

    const join = await tracker.handleUpdate(
      { guildId: '1', channelId: null, member: { id: 'u1' } },
      { guildId: '1', channelId: 'c1', channelName: 'A', member: { id: 'u1' } },
    );
    assert.equal(join.type, 'join');

    now.advance(10 * 60 * 1000);
    const move = await tracker.handleUpdate(
      { guildId: '1', channelId: 'c1', channelName: 'A', member: { id: 'u1' } },
      { guildId: '1', channelId: 'c2', channelName: 'B', member: { id: 'u1' } },
    );
    assert.equal(move.type, 'move');
    assert.equal(move.previous.durationSeconds, 600);
    assert.equal(move.session.channelName, 'B');
    assert.equal(tracker.openSession('u1').channelId, 'c2');

    now.advance(5 * 60 * 1000);
    const leave = await tracker.handleUpdate(
      { guildId: '1', channelId: 'c2', channelName: 'B', member: { id: 'u1' } },
      { guildId: '1', channelId: null, member: { id: 'u1' } },
    );
    assert.equal(leave.type, 'leave');
    assert.equal(leave.session.durationSeconds, 300);
    assert.equal(tracker.openSession('u1'), null);
  });

  it('thống kê hôm nay / 7 ngày / tổng cộng', async () => {
    const now = fixedClock('2026-11-17T14:00:00Z'); // 21:00 VN ngày 17
    const tracker = new VoiceTracker({ path: tempPath(), now: now });
    await tracker.load();

    // phiên hôm qua (16/11 VN) 30 phút
    now.set('2026-11-16T10:00:00Z');
    await tracker.recordJoin({ guildId: '1', userId: 'u1', channelId: 'c1' });
    now.advance(30 * 60 * 1000);
    await tracker.recordLeave({ guildId: '1', userId: 'u1' });

    // phiên hôm nay 45 phút
    now.set('2026-11-17T13:00:00Z');
    await tracker.recordJoin({ guildId: '1', userId: 'u1', channelId: 'c1' });
    now.advance(45 * 60 * 1000);
    await tracker.recordLeave({ guildId: '1', userId: 'u1' });

    now.set('2026-11-17T14:00:00Z');
    const summary = tracker.summary('u1', { guildId: '1' });
    assert.equal(summary.today.seconds, 45 * 60);
    assert.equal(summary.today.sessions, 1);
    assert.equal(summary.week.seconds, 75 * 60);
    assert.equal(summary.all.seconds, 75 * 60);
    assert.equal(summary.recent.length, 2);
    assert.equal(summary.open, null);
  });

  it('giữ phiên đang mở và hiện "đang trong kênh"', async () => {
    const now = fixedClock('2026-11-17T14:00:00Z');
    const tracker = new VoiceTracker({ path: tempPath(), now });
    await tracker.load();
    await tracker.recordJoin({ guildId: '1', userId: 'u1', channelId: 'c1' });
    now.advance(20 * 60 * 1000);
    const summary = tracker.summary('u1');
    assert.ok(summary.open);
    assert.equal(summary.open.channelId, 'c1');
    assert.equal(summary.today.sessions, 0, 'phiên chưa kết thúc thì chưa cộng vào tổng');
  });

  it('lưu file atomic và đọc lại được', async () => {
    const path = tempPath();
    const now = fixedClock('2026-11-17T14:00:00Z');
    const tracker = new VoiceTracker({ path, now });
    await tracker.load();
    await tracker.recordJoin({ guildId: '1', userId: 'u1', channelId: 'c1', channelName: 'A' });
    await tracker.recordLeave({ guildId: '1', userId: 'u1' });

    const raw = JSON.parse(readFileSync(path, 'utf8'));
    assert.equal(raw.version, 1);
    assert.equal(raw.sessions.length, 1);
    assert.equal(raw.sessions[0].durationSeconds, 0);

    const again = new VoiceTracker({ path, now: fixedClock('2026-11-17T15:00:00Z') });
    await again.load();
    assert.equal(again.size, 1);
    assert.equal(again.sessionsFor('u1')[0].channelName, 'A');
  });

  it('bot khởi động lại: phiên bỏ dở được đóng và ghi rõ lý do', async () => {
    const path = tempPath();
    writeFileSync(
      path,
      JSON.stringify({
        version: 1,
        sessions: [
          {
            id: 'x',
            guildId: '1',
            userId: 'u1',
            channelId: 'c1',
            joinedAt: '2026-11-17T10:00:00Z',
            leftAt: null,
            durationSeconds: null,
          },
        ],
      }),
      'utf8',
    );
    const tracker = new VoiceTracker({ path, now: fixedClock('2026-11-17T14:00:00Z') });
    await tracker.load();
    assert.equal(tracker.openSession('u1'), null);
    assert.equal(tracker.sessionsFor('u1')[0].leftReason, 'restart');
    assert.match(tracker.lastError ?? '', /bỏ dở/);
  });

  it('file hỏng: báo lỗi rõ ràng, không ghi đè', async () => {
    const path = tempPath();
    writeFileSync(path, '{ đây không phải json', 'utf8');
    const tracker = new VoiceTracker({ path });
    await assert.rejects(() => tracker.load(), (error) => {
      assert.ok(error instanceof VoiceLogError);
      assert.match(error.message, /không phải JSON hợp lệ/);
      return true;
    });
    assert.equal(readFileSync(path, 'utf8'), '{ đây không phải json');
  });

  it('dọn phiên cũ hơn số ngày cho phép', async () => {
    const path = tempPath();
    writeFileSync(
      path,
      JSON.stringify({
        version: 1,
        sessions: [
          {
            id: 'old',
            guildId: '1',
            userId: 'u1',
            joinedAt: '2020-01-01T00:00:00Z',
            leftAt: '2020-01-01T01:00:00Z',
            durationSeconds: 3600,
          },
          {
            id: 'new',
            guildId: '1',
            userId: 'u1',
            joinedAt: '2026-11-16T00:00:00Z',
            leftAt: '2026-11-16T01:00:00Z',
            durationSeconds: 3600,
          },
        ],
      }),
      'utf8',
    );
    const tracker = new VoiceTracker({ path, maxDays: 90, now: fixedClock('2026-11-17T14:00:00Z') });
    await tracker.load();
    assert.equal(tracker.size, 1);
    assert.equal(tracker.sessionsFor('u1')[0].id, 'new');
  });
});

describe('planVoiceSync (nhận lại người đang trong kênh khi bot khởi động lại)', () => {
  function fakeGuild({ id = '1', afkChannelId = 'afk', states = [] } = {}) {
    return {
      id,
      afkChannelId,
      voiceStates: { cache: new Map(states.map((state, index) => [String(index), state])) },
    };
  }

  it('liệt kê người đang ở trong kênh, bỏ qua bot và kênh AFK', async () => {
    const tracker = new VoiceTracker({ path: tempPath(), now: fixedClock('2026-11-17T14:00:00Z') });
    await tracker.load();
    const guild = fakeGuild({
      states: [
        { channelId: 'c1', channel: { name: 'Phòng chung' }, member: { id: 'u1', user: { bot: false } } },
        { channelId: 'c2', channel: { name: 'Khác' }, member: { id: 'bot1', user: { bot: true } } },
        { channelId: 'afk', channel: { name: 'AFK' }, member: { id: 'u2', user: { bot: false } } },
        { channelId: null, member: { id: 'u3', user: { bot: false } } },
      ],
    });
    const plan = planVoiceSync([guild], tracker);
    assert.deepEqual(plan, [
      { guildId: '1', userId: 'u1', channelId: 'c1', channelName: 'Phòng chung' },
    ]);
  });

  it('bỏ qua người đã có phiên mở, và lọc theo GUILD_ID', async () => {
    const tracker = new VoiceTracker({ path: tempPath(), now: fixedClock('2026-11-17T14:00:00Z') });
    await tracker.load();
    await tracker.recordJoin({ guildId: '1', userId: 'u1', channelId: 'c1' });

    const guild1 = fakeGuild({
      states: [{ channelId: 'c1', member: { id: 'u1', user: { bot: false } } }],
    });
    const guild2 = fakeGuild({
      id: '2',
      states: [{ channelId: 'cx', member: { id: 'u9', user: { bot: false } } }],
    });

    assert.deepEqual(planVoiceSync([guild1], tracker), []);
    assert.deepEqual(planVoiceSync([guild1, guild2], tracker, '2'), [
      { guildId: '2', userId: 'u9', channelId: 'cx', channelName: null },
    ]);
  });

  it('sau khi sync, phiên đang mở được hiện trong thống kê', async () => {
    const now = fixedClock('2026-11-17T14:00:00Z');
    const tracker = new VoiceTracker({ path: tempPath(), now });
    await tracker.load();
    const plan = planVoiceSync(
      [
        fakeGuild({
          states: [{ channelId: 'c1', member: { id: 'u1', user: { bot: false } } }],
        }),
      ],
      tracker,
    );
    for (const item of plan) await tracker.recordJoin({ ...item, reason: 'sync' });
    now.advance(15 * 60 * 1000);
    const summary = tracker.summary('u1');
    assert.ok(summary.open);
    assert.equal(summary.open.startedBy, 'sync');
    assert.ok(summary.startedAt);
  });
});

describe('withReasonField (sửa lý do ngắt kết nối)', () => {
  const base = {
    title: '🔇 Bị ngắt kết nối khỏi kênh thoại',
    description: 'ngbt (1406…)',
    fields: [{ name: 'Kênh bị ngắt', value: '<#1>', inline: true }],
  };

  it('thêm field Lý do khi chưa có', () => {
    const updated = withReasonField(base, 'ồn quá');
    const reason = updated.fields.find((field) => field.name === 'Lý do');
    assert.ok(reason);
    assert.equal(reason.value, 'ồn quá');
    assert.equal(updated.fields[0].name, 'Kênh bị ngắt', 'không phá field cũ');
  });

  it('thay lý do cũ thay vì thêm trùng', () => {
    const first = withReasonField(base, 'lý do cũ');
    const second = withReasonField(first, 'lý do mới');
    const reasons = second.fields.filter((field) => field.name === 'Lý do');
    assert.equal(reasons.length, 1);
    assert.equal(reasons[0].value, 'lý do mới');
  });

  it('ghi tên người sửa khi có updatedBy', () => {
    const updated = withReasonField(base, 'ồn quá', { updatedBy: 'Trung' });
    const reason = updated.fields.find((field) => field.name === 'Lý do');
    assert.match(reason.value, /sửa bởi Trung/);
  });

  it('chuỗi rỗng là xoá field Lý do', () => {
    const first = withReasonField(base, 'có lý do');
    const cleared = withReasonField(first, '   ');
    assert.equal(cleared.fields.find((field) => field.name === 'Lý do'), undefined);
  });

  it('không làm hỏng embed không có fields', () => {
    const updated = withReasonField({ title: 'x' }, 'abc');
    assert.equal(updated.fields.length, 1);
    assert.equal(updated.title, 'x');
  });

  it('cắt lý do quá dài theo giới hạn Discord', () => {
    const updated = withReasonField(base, 'a'.repeat(1000));
    const reason = updated.fields.find((field) => field.name === 'Lý do');
    assert.ok(reason.value.length <= 300);
  });
});

describe('embed kênh thoại', () => {
  const session = {
    channelId: '123456789012345678',
    channelName: 'Phòng chung',
    joinedAt: '2026-11-17T14:35:00Z',
    leftAt: '2026-11-17T15:10:00Z',
    durationSeconds: 2100,
  };

  it('embed vào kênh có giờ Việt Nam', () => {
    const embed = buildVoiceEventEmbed({ type: 'join', session, memberLabel: 'Trung' }).toJSON();
    const text = JSON.stringify(embed);
    assert.match(text, /Vào kênh thoại/);
    assert.match(text, /21:35 \(9 giờ 35 tối\)/);
    assert.match(text, /<#123456789012345678>/);
    assert.equal(embed.color, 0x57f287);
  });

  it('embed rời kênh có thời lượng', () => {
    const embed = buildVoiceEventEmbed({ type: 'leave', session, memberLabel: 'Trung' }).toJSON();
    const fields = Object.fromEntries(embed.fields.map((field) => [field.name, field.value]));
    assert.equal(fields['Ra lúc'], '22:10 (10 giờ 10 tối)');
    assert.equal(fields['Thời gian trong kênh'], '35 phút');
    assert.equal(embed.color, 0xed4245);
  });

  it('embed chuyển kênh ghi cả kênh cũ', () => {
    const previous = { channelId: '999', joinedAt: '2026-11-17T13:00:00Z', durationSeconds: 300 };
    const embed = buildVoiceEventEmbed({ type: 'move', session, previous, memberLabel: 'Trung' }).toJSON();
    const names = embed.fields.map((field) => field.name);
    assert.ok(names.includes('Từ kênh'));
    assert.equal(embed.color, 0xfee75c);
  });

  it('rời kênh khi thiếu phiên: vẫn hiện tên kênh và ghi rõ không rõ thời lượng', () => {
    const fallback = {
      channelId: '123456789012345678',
      channelName: 'Phòng chung',
      joinedAt: null,
      leftAt: '2026-11-17T15:10:00Z',
      durationSeconds: null,
    };
    const embed = buildVoiceEventEmbed({ type: 'leave', session: fallback, memberLabel: 'ngbt' }).toJSON();
    const fields = Object.fromEntries(embed.fields.map((field) => [field.name, field.value]));
    assert.equal(fields['Kênh đã rời'], '<#123456789012345678>');
    assert.match(fields['Thời gian trong kênh'], /không rõ/);
    assert.equal(fields['Vào lúc'], undefined, 'không bịa giờ vào');
  });

  it('ghi tên server trong footer để phân biệt nhiều máy chủ', () => {
    const embed = buildVoiceEventEmbed({
      type: 'join',
      session,
      memberLabel: 'Trung',
      guildName: 'Bá khí',
    }).toJSON();
    assert.match(embed.footer.text, /server: Bá khí/);
  });

  it('bị ngắt kết nối: tiêu đề riêng + ghi người thực hiện', () => {
    const embed = buildVoiceEventEmbed({
      type: 'disconnect',
      session: { ...session, leftAt: '2026-11-17T15:10:00Z', durationSeconds: 2100 },
      memberLabel: 'ngbt (1406…)',
      guildName: 'Bá khí',
      moderator: {
        executorId: '999',
        executorName: 'Quản trị',
        reason: 'ồn ào quá',
        viaCommand: true,
        commandName: '/ngatketnoi',
      },
    }).toJSON();
    assert.match(embed.title, /Bị ngắt kết nối/);
    const fields = Object.fromEntries(embed.fields.map((f) => [f.name, f.value]));
    assert.match(fields['Người thực hiện'], /<@999>/);
    assert.match(fields['Người thực hiện'], /dùng lệnh \/ngatketnoi/);
    assert.equal(fields['Lý do'], 'ồn ào quá');
    assert.equal(fields['Kênh bị ngắt'], '<#123456789012345678>');
    assert.equal(embed.color, 0x9b59b6);
  });

  it('bị chuyển kênh: tiêu đề riêng, có kênh cũ và kênh mới', () => {
    const previous = {
      channelId: '999',
      joinedAt: '2026-11-17T13:00:00Z',
      leftAt: '2026-11-17T13:05:00Z',
      durationSeconds: 300,
    };
    const embed = buildVoiceEventEmbed({
      type: 'moved',
      session,
      previous,
      memberLabel: 'ngbt',
      moderator: { executorId: '999', executorName: 'Quản trị' },
    }).toJSON();
    assert.match(embed.title, /Bị chuyển sang kênh thoại khác/);
    const names = embed.fields.map((f) => f.name);
    assert.ok(names.includes('Từ kênh'));
    assert.ok(names.includes('Người thực hiện'));
    const fields = Object.fromEntries(embed.fields.map((f) => [f.name, f.value]));
    assert.equal(fields['Thời gian ở kênh cũ'], '5 phút', 'lấy thời lượng của kênh cũ');
    assert.equal(embed.color, 0xfee75c);
  });

  it('tự rời kênh thì ghi rõ "Tự rời kênh", không có người thực hiện', () => {
    const embed = buildVoiceEventEmbed({ type: 'leave', session, memberLabel: 'ngbt' }).toJSON();
    const fields = Object.fromEntries(embed.fields.map((f) => [f.name, f.value]));
    assert.equal(fields['Hình thức'], 'Tự rời kênh');
    assert.equal(fields['Người thực hiện'], undefined);
  });

  it('embed thống kê trong giới hạn Discord', () => {
    const summary = {
      today: { seconds: 3600, sessions: 2 },
      week: { seconds: 7200, sessions: 5 },
      all: { seconds: 36000, sessions: 40 },
      recent: Array.from({ length: 8 }, (_, i) => ({
        channelId: String(i),
        channelName: `kênh-${i}`,
        joinedAt: '2026-11-17T14:35:00Z',
        leftAt: '2026-11-17T15:10:00Z',
        durationSeconds: 2100,
      })),
      open: null,
      now: '2026-11-17T16:00:00Z',
    };
    const embed = buildVoiceStatsEmbed({ label: 'Của bạn', summary });
    assert.ok(embedLength(embed) <= 5800);
    const fields = Object.fromEntries(embed.toJSON().fields.map((f) => [f.name, f.value]));
    assert.equal(fields['Hôm nay'], '1 giờ · 2 phiên');
    assert.equal(fields['7 ngày gần nhất'], '2 giờ · 5 phiên');
    assert.equal(fields['Tổng cộng'], '10 giờ · 40 phiên');
    assert.equal(fields['Phiên gần đây'].split('\n').length, 8);
  });

  it('embed thống kê hiện phiên đang mở', () => {
    const summary = {
      today: { seconds: 0, sessions: 0 },
      week: { seconds: 0, sessions: 0 },
      all: { seconds: 0, sessions: 0 },
      recent: [],
      open: { channelId: '5', channelName: 'A', joinedAt: '2026-11-17T15:00:00Z' },
      now: '2026-11-17T15:30:00Z',
    };
    const embed = buildVoiceStatsEmbed({ label: 'Của bạn', summary }).toJSON();
    const open = embed.fields.find((field) => field.name === 'Đang ở trong kênh');
    assert.ok(open);
    assert.match(open.value, /đã 30 phút/);
  });
});
