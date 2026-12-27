/**
 * Test đăng ký lệnh slash: đăng ký vào từng server để lệnh hiện NGAY, và XOÁ bản toàn cục
 * (nếu để cả hai thì Discord hiện mỗi lệnh 2 lần).
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { MIN_COMMAND_COUNT, registerSlashCommands } from '../src/index.js';

const COMMANDS = Array.from({ length: MIN_COMMAND_COUNT }, (_, index) => ({ name: `lenh-${index}` }));

function fakeGuild(name, id, { fail = false } = {}) {
  const record = { name, id, setCalls: [], commands: { set: null } };
  record.commands.set = async (data) => {
    if (fail) throw new Error('Missing Access');
    record.setCalls.push(data);
    return new Map(data.map((command) => [command.name, command]));
  };
  return record;
}

function fakeLogger() {
  const lines = [];
  return { lines, info: (m) => lines.push(m), warning: (m) => lines.push(`WARN ${m}`) };
}

describe('registerSlashCommands', () => {
  it('không có GUILD_ID => đăng ký mọi server + XOÁ bản toàn cục (chống trùng lệnh)', async () => {
    const guildA = fakeGuild('Cha mày', '1');
    const guildB = fakeGuild('Server 2', '2');
    const globalCalls = [];
    const client = {
      guilds: { cache: new Map([['1', guildA], ['2', guildB]]) },
      application: { commands: { set: async (data) => (globalCalls.push(data), new Map()) } },
    };
    const logger = fakeLogger();

    const result = await registerSlashCommands({ client, logger, data: COMMANDS });

    assert.equal(result.count, MIN_COMMAND_COUNT);
    assert.deepEqual(result.scopes, ['Cha mày', 'Server 2']);
    assert.equal(guildA.setCalls.length, 1);
    assert.equal(guildB.setCalls.length, 1);
    assert.equal(globalCalls.length, 1, 'phải gọi API toàn cục một lần');
    assert.deepEqual(globalCalls[0], [], 'phải XOÁ sạch lệnh toàn cục, không đăng ký lại');
    assert.equal(result.globalCleared, true);
    assert.match(result.message, /hiện ngay/);
    assert.match(result.message, /lệnh toàn cục: đã xoá/);
    assert.match(result.message, /không còn trùng/);
    assert.doesNotMatch(result.message, /THIẾU LỆNH/);
  });

  it('có GUILD_ID => đăng ký server đó VÀ vẫn xoá bản toàn cục', async () => {
    const guild = fakeGuild('Cha mày', '1');
    const globalCalls = [];
    const client = {
      guilds: { fetch: async () => guild, cache: new Map([['1', guild]]) },
      application: {
        commands: {
          set: async (data) => (globalCalls.push(data), new Map()),
          fetch: async () => new Map(),
        },
      },
    };
    const result = await registerSlashCommands({ client, guildId: '1', logger: fakeLogger(), data: COMMANDS });
    assert.equal(result.count, MIN_COMMAND_COUNT);
    assert.deepEqual(result.scopes, ['guild 1']);
    assert.match(result.message, /guild 1/);
    assert.deepEqual(globalCalls[0], [], 'GUILD_ID cũng phải xoá lệnh toàn cục');
    assert.equal(result.globalLeft, 0);
  });

  it('xoá global thất bại thì báo rõ trong log (không im lặng)', async () => {
    const guild = fakeGuild('Cha mày', '1');
    const client = {
      guilds: { fetch: async () => guild, cache: new Map([['1', guild]]) },
      application: {
        commands: {
          set: async () => {
            throw new Error('Missing Access');
          },
          fetch: async () => new Map([['a', {}]]),
        },
      },
    };
    const logger = fakeLogger();
    const result = await registerSlashCommands({
      client,
      guildId: '1',
      logger,
      data: COMMANDS,
    });
    assert.equal(result.globalCleared, false);
    assert.match(result.message, /CHƯA XOÁ ĐƯỢC/);
    assert.ok(logger.lines.some((line) => /toàn cục/.test(line)));
  });

  it('cảnh báo khi số lệnh ít hơn bản mới (bot chạy code cũ)', async () => {
    const guild = fakeGuild('Cha mày', '1');
    const client = {
      guilds: { fetch: async () => guild },
      application: { commands: { set: async () => new Map() } },
    };
    const result = await registerSlashCommands({
      client,
      guildId: '1',
      logger: fakeLogger(),
      data: COMMANDS.slice(0, 9),
    });
    assert.match(result.message, /THIẾU LỆNH/);
  });

  it('một server lỗi quyền thì các server khác vẫn được đăng ký', async () => {
    const bad = fakeGuild('Server lỗi', '2', { fail: true });
    const good = fakeGuild('Cha mày', '1');
    const client = {
      guilds: { cache: new Map([['1', good], ['2', bad]]) },
      application: { commands: { set: async () => new Map() } },
    };
    const logger = fakeLogger();
    const result = await registerSlashCommands({ client, logger, data: COMMANDS });

    assert.equal(good.setCalls.length, 1);
    assert.deepEqual(result.scopes, ['Cha mày']);
    assert.ok(logger.lines.some((line) => line.includes('Server lỗi')));
  });
});

describe('không còn lệnh trùng', () => {
  it('mỗi lệnh chỉ đăng ký 1 lần: không vừa guild vừa global', async () => {
    const guild = fakeGuild('Cha mày', '1');
    const globalCalls = [];
    const client = {
      guilds: { cache: new Map([['1', guild]]) },
      application: { commands: { set: async (data) => (globalCalls.push(data), new Map()) } },
    };
    await registerSlashCommands({ client, logger: fakeLogger(), data: COMMANDS });

    const registeredNames = guild.setCalls.flat().map((command) => command.name);
    const globalNames = globalCalls.flat().map((command) => command.name);
    const duplicates = registeredNames.filter((name) => globalNames.includes(name));
    assert.deepEqual(duplicates, [], 'không được có lệnh nào nằm ở cả 2 phạm vi');
  });
});
