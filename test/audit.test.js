/**
 * Test đọc Audit Log để biết ai ngắt kết nối / chuyển kênh thoại.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  VOICE_AUDIT,
  describeVoiceAuditEntry,
  lookupVoiceAction,
  pickVoiceAuditEntry,
} from '../src/audit.js';

const NOW = new Date('2026-12-11T14:00:00Z').getTime();

function entry({ action = VOICE_AUDIT.MemberDisconnect, targetId = 'U1', secondsAgo = 2, executorId = 'ADMIN', name = 'Quản trị' } = {}) {
  return {
    action,
    target: { id: targetId },
    executor: { id: executorId, username: name, displayName: name },
    createdAt: new Date(NOW - secondsAgo * 1000),
  };
}

describe('pickVoiceAuditEntry', () => {
  it('khớp đúng loại hành động và đúng người', () => {
    const found = pickVoiceAuditEntry([entry()], {
      userId: 'U1',
      types: [VOICE_AUDIT.MemberDisconnect],
      now: NOW,
    });
    assert.ok(found);
  });

  it('bỏ qua sai loại hành động', () => {
    const found = pickVoiceAuditEntry([entry({ action: VOICE_AUDIT.MemberMove })], {
      userId: 'U1',
      types: [VOICE_AUDIT.MemberDisconnect],
      now: NOW,
    });
    assert.equal(found, null);
  });

  it('bỏ qua người khác', () => {
    const found = pickVoiceAuditEntry([entry({ targetId: 'U2' })], {
      userId: 'U1',
      types: [VOICE_AUDIT.MemberDisconnect],
      now: NOW,
    });
    assert.equal(found, null);
  });

  it('bỏ qua entry quá cũ (ngoài cửa sổ thời gian)', () => {
    const found = pickVoiceAuditEntry([entry({ secondsAgo: 120 })], {
      userId: 'U1',
      types: [VOICE_AUDIT.MemberDisconnect],
      now: NOW,
      windowMs: 20000,
    });
    assert.equal(found, null);
  });

  it('chọn entry mới nhất khi có nhiều entry', () => {
    const found = pickVoiceAuditEntry(
      [entry({ secondsAgo: 10, executorId: 'OLD' }), entry({ secondsAgo: 1, executorId: 'NEW' })],
      { userId: 'U1', types: [VOICE_AUDIT.MemberDisconnect], now: NOW },
    );
    assert.equal(found.executor.id, 'NEW');
  });

  it('chịu được danh sách rỗng hoặc phần tử rác', () => {
    assert.equal(pickVoiceAuditEntry([], { userId: 'U1', types: [26], now: NOW }), null);
    assert.equal(pickVoiceAuditEntry([null, undefined, {}], { userId: 'U1', types: [26], now: NOW }), null);
    assert.equal(pickVoiceAuditEntry([entry()], { userId: null, types: [26], now: NOW }), null);
  });
});

describe('describeVoiceAuditEntry', () => {
  it('rút gọn thông tin người thực hiện', () => {
    const info = describeVoiceAuditEntry(entry({ name: 'Trung' }));
    assert.equal(info.executorId, 'ADMIN');
    assert.equal(info.executorName, 'Trung');
    assert.equal(info.action, VOICE_AUDIT.MemberDisconnect);
    assert.ok(info.createdAt);
  });

  it('trả null khi không có entry', () => {
    assert.equal(describeVoiceAuditEntry(null), null);
  });
});

describe('lookupVoiceAction', () => {
  it('trả null khi guild không hỗ trợ fetchAuditLogs', async () => {
    assert.equal(await lookupVoiceAction({}, { userId: 'U1', action: 27 }), null);
  });

  it('trả thông tin khi tìm thấy entry', async () => {
    const guild = {
      fetchAuditLogs: async () => ({ entries: new Map([['a', entry({ secondsAgo: 1, name: 'Trung' })]]) }),
    };
    const info = await lookupVoiceAction(guild, {
      userId: 'U1',
      action: VOICE_AUDIT.MemberDisconnect,
      now: NOW,
    });
    assert.equal(info.executorName, 'Trung');
  });

  it('không ném lỗi khi thiếu quyền View Audit Log', async () => {
    const warnings = [];
    const guild = {
      fetchAuditLogs: async () => {
        throw new Error('Missing Permissions');
      },
    };
    const info = await lookupVoiceAction(guild, {
      userId: 'U1',
      action: VOICE_AUDIT.MemberDisconnect,
      logger: { warning: (message) => warnings.push(message) },
    });
    assert.equal(info, null);
    assert.match(warnings[0], /View Audit Log/);
  });
});
