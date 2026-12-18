/**
 * Test dịch lỗi Discord sang tiếng Việt.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { DISCORD_ERROR_HINTS, describeDiscordError } from '../src/errors.js';

function apiError(message, code) {
  return Object.assign(new Error(message), { code });
}

describe('describeDiscordError', () => {
  it('thiếu quyền (50013) hướng dẫn cấp Move Members + thứ tự vai trò', () => {
    const text = describeDiscordError(apiError('Missing Permissions', 50013));
    assert.match(text, /Di chuyển thành viên/);
    assert.match(text, /cao hơn hoặc bằng/);
  });

  it('thiếu quyền xem kênh (50001)', () => {
    assert.match(describeDiscordError(apiError('Missing Access', 50001)), /Xem kênh/);
  });

  it('người chưa vào kênh thoại (40032)', () => {
    assert.match(
      describeDiscordError(apiError('Target user is not connected to voice.', 40032)),
      /không ở trong kênh thoại/,
    );
  });

  it('nhận ra lỗi qua message khi không có mã', () => {
    assert.match(describeDiscordError(new Error('Missing Permissions')), /Di chuyển thành viên/);
    assert.match(describeDiscordError(new Error('Missing Access')), /Xem kênh/);
  });

  it('mã lạ vẫn hiện message + mã', () => {
    assert.match(describeDiscordError(apiError('Lỗi gì đó', 50123)), /Lỗi gì đó \(mã 50123\)/);
  });

  it('không có thông tin thì trả câu chung, không ném lỗi', () => {
    assert.match(describeDiscordError(null), /không rõ nguyên nhân/);
    assert.match(describeDiscordError(undefined), /không rõ nguyên nhân/);
  });

  it('đọc được rawError của discord.js', () => {
    const error = { rawError: { code: 50013, message: 'Missing Permissions' } };
    assert.match(describeDiscordError(error), /Di chuyển thành viên/);
  });

  it('mọi mã trong bảng đều có câu tiếng Việt', () => {
    for (const [code, hint] of Object.entries(DISCORD_ERROR_HINTS)) {
      assert.ok(hint.length > 10, `mã ${code} cần câu hướng dẫn`);
      assert.match(describeDiscordError({ code: Number(code) }), /\S/);
    }
  });
});
