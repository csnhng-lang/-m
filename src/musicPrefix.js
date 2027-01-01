/**
 * Lệnh nhạc gõ bằng chữ (không cần dấu `/`): `!p`, `!play`, `!nhac`.
 *
 * Vì sao cần: trên điện thoại, gõ `/nhac` phải mở bảng lệnh rồi chọn ô, còn `!p <link>` chỉ gõ
 * một dòng là xong. Lệnh chữ dùng **chung toàn bộ logic** với `/nhac` (hàng đợi, thẻ điều khiển,
 * thanh tiến trình, kho nhạc) nhờ một lớp "giả lập interaction" bên dưới — không viết lại lần hai
 * nên không có nguy cơ hai bên lệch nhau.
 *
 * @module musicPrefix
 */

/**
 * Tiền tố mặc định: `P!`.
 *
 * Trước đây là `!p` nhưng trong server còn bot nhạc khác cũng dùng `!p`, gõ vào là hai bot tranh
 * nhau trả lời (bot kia đòi "phải ở cùng kênh thoại"). `P!` đặt dấu chấm than ở sau nên **không
 * trùng bot nào**. Không phân biệt hoa thường: `P!`, `p!` đều được.
 */
export const MUSIC_PREFIXES = ['P!'];

/** Chữ đầu tiên => việc cần làm. */
const ACTION_WORDS = new Map([
  ['bo', 'skip'],
  ['skip', 'skip'],
  ['bỏ', 'skip'],
  ['dung', 'stop'],
  ['stop', 'stop'],
  ['dừng', 'stop'],
  ['roi', 'leave'],
  ['leave', 'leave'],
  ['rời', 'leave'],
  ['hangdoi', 'queue'],
  ['queue', 'queue'],
  ['q', 'queue'],
  ['ds', 'queue'],
  ['danhsach', 'queue'],
  ['luu', 'saved'],
  ['saved', 'saved'],
  ['kho', 'saved'],
]);

/** Cắt dấu nháy bao quanh tên bài (người dùng hay dán kèm nháy). */
function unquote(text) {
  const trimmed = String(text ?? '').trim();
  const pairs = [
    ['"', '"'],
    ['“', '”'],
    ["'", "'"],
    ['`', '`'],
  ];
  for (const [open, close] of pairs) {
    if (trimmed.length > 2 && trimmed.startsWith(open) && trimmed.endsWith(close)) {
      return trimmed.slice(1, -1).trim();
    }
  }
  return trimmed;
}

/**
 * Đọc nội dung tin nhắn xem có phải lệnh nhạc không.
 *
 * Quy ước khoảng trắng: tiền tố kết thúc bằng chữ (`!p`) thì bắt buộc có khoảng trắng phía sau
 * (để `!playlist` không bị hiểu là `!play`); tiền tố kết thúc bằng dấu (`P!`) thì gõ dính liền
 * cũng được — `P!chờ đợi` và `P! chờ đợi` như nhau.
 *
 * @param {string} content nội dung tin nhắn
 * @param {{prefixes?: string[]}} [options]
 * @returns {null | {action: 'play'|'queue'|'skip'|'stop'|'leave'|'saved', link?: string|null,
 *   savedId?: string|null, prefix: string, rest: string}}
 */
export function parseMusicPrefixCommand(content, { prefixes = MUSIC_PREFIXES } = {}) {
  const raw = String(content ?? '').trim();
  if (!raw) return null;

  // Tiền tố dài ưu tiên trước để `!play` không bị `!p` nuốt mất chữ "lay".
  const sorted = [...prefixes].filter(Boolean).sort((a, b) => b.length - a.length);
  for (const prefix of sorted) {
    if (raw.length < prefix.length) continue;
    if (raw.slice(0, prefix.length).toLowerCase() !== prefix.toLowerCase()) continue;
    const after = raw.slice(prefix.length);
    // Tiền tố tận cùng bằng chữ cái thì phải có khoảng trắng (`!playlist` ≠ `!play`);
    // tiền tố tận cùng bằng dấu (`P!`) thì cho gõ dính liền.
    const endsWithLetter = /[a-z0-9]$/i.test(prefix);
    if (after && !/^\s/.test(after) && endsWithLetter) continue;

    const rest = after.trim();
    if (!rest) return { action: 'queue', link: null, savedId: null, prefix, rest: '' };

    const [head] = rest.split(/\s+/);
    const word = head.toLowerCase().replace(/[:：]$/, '');
    const action = ACTION_WORDS.get(word);
    if (!action) return { action: 'play', link: unquote(rest), savedId: null, prefix, rest };

    const tail = rest.slice(head.length).trim();
    if (action === 'saved') {
      // `!p luu m1abc` hoặc `!p kho` (xem kho) — không có mã thì coi như xem danh sách.
      return { action: 'saved', link: null, savedId: tail ? unquote(tail) : null, prefix, rest: tail };
    }
    if (action === 'queue') return { action: 'queue', link: null, savedId: null, prefix, rest: tail };
    return { action, link: null, savedId: null, prefix, rest: tail };
  }
  return null;
}

/**
 * Lớp giả lập "interaction" cho tin nhắn chữ.
 *
 * `/nhac` được viết cho interaction (deferReply/editReply/options…). Lớp này bọc một tin nhắn
 * Discord lại cho giống hình dạng đó, nên lệnh `!p` dùng lại được **nguyên vẹn** logic cũ:
 * hàng đợi, kiểm tra kênh thoại, kho nhạc, thẻ điều khiển neo vào tin trả lời.
 */
export class MessageMusicInteraction {
  #source;
  #options;
  #replyMessage = null;
  #logger;
  #deferred = false;
  #action;
  #savedId;

  /**
   * @param {object} message tin nhắn Discord (messageCreate)
   * @param {{action?: string, link?: string|null, savedId?: string|null, attachment?: object|null,
   *   logger?: object, flow?: object}} [config]
   */
  constructor(message, { action = 'play', link = null, savedId = null, attachment = null, logger = null, flow = null } = {}) {
    this.#source = message;
    this.#logger = logger;
    this.#action = action;
    this.#savedId = savedId;
    this.flow = flow;
    this.#options = {
      getString: (name) => {
        if (name === 'link') return link;
        if (name === 'luu') return savedId;
        return null;
      },
      getBoolean: (name) => {
        if (name === 'danhsach') {
          // `!p kho` (không kèm mã) => xem danh sách kho nhạc đầy đủ hơn.
          return action === 'saved' && !savedId ? true : null;
        }
        if (name === 'hangdoi') return action === 'queue' ? true : null;
        if (name === 'bo') return action === 'skip' ? true : null;
        if (name === 'dung') return action === 'stop' ? true : null;
        if (name === 'roi') return action === 'leave' ? true : null;
        return null;
      },
      getAttachment: (name) => (name === 'file' ? attachment : null),
      getUser: () => null,
    };
  }

  // --- hình dạng của interaction ---------------------------------------- //
  get id() {
    return this.#source.id;
  }

  get guildId() {
    return this.#source.guildId ?? null;
  }

  get guild() {
    return this.#source.guild ?? null;
  }

  get channelId() {
    return this.#source.channelId ?? null;
  }

  get channel() {
    return this.#source.channel ?? null;
  }

  get member() {
    return this.#source.member ?? null;
  }

  get user() {
    return this.#source.author ?? null;
  }

  get options() {
    return this.#options;
  }

  /** Tin nhắn bot đã trả lời (bản tin bị biến thành thẻ điều khiển). */
  get message() {
    return this.#replyMessage;
  }

  get deferred() {
    return this.#deferred;
  }

  // --- các hàm interaction mà /nhac gọi -------------------------------- //
  async deferReply() {
    this.#deferred = true;
    return null;
  }

  async editReply(payload = {}) {
    // `flags` (ephemeral) chỉ có nghĩa với interaction — tin nhắn thường sẽ bị Discord từ chối.
    const { flags: _flags, ...body } = payload ?? {};
    if (this.#replyMessage) {
      return this.#replyMessage.edit(body);
    }
    const sent = await this.#source.reply({
      ...body,
      allowedMentions: { parse: [], repliedUser: false },
    });
    this.#replyMessage = sent;
    return sent;
  }

  async fetchReply() {
    return this.#replyMessage;
  }

  async deleteReply() {
    if (!this.#replyMessage) return false;
    const target = this.#replyMessage;
    this.#replyMessage = null;
    await target.delete().catch((error) => {
      this.#logger?.warning?.(`Nhạc: không xoá được tin nhắn lệnh !p (${error?.message ?? error}).`);
    });
    return true;
  }

  /** Nhắc trong log là lệnh gõ chữ (để phân biệt với `/nhac`). */
  toString() {
    return 'MessageMusicInteraction(!p)';
  }
}
