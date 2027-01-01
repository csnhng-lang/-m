/**
 * Dựng embed từ dữ liệu thuần — tương đương `embeds.py`.
 * Tách khỏi phần kết nối Discord để test được độc lập.
 */

import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  StringSelectMenuBuilder,
} from 'discord.js';

import { visibleAccounts } from './accounts.js';
import {
  fitText,
  formatTimestampPair,
  humanDelta,
  plainText,
  sanitizeText,
} from './text.js';

import {
  formatVnDateLong,
  formatVnTime,
  humanDurationSeconds,
} from './voice.js';

export const DEFAULT_COLOR = 0x5865f2;
export const OK_COLOR = 0x57f287;
export const VOICE_JOIN_COLOR = 0x57f287;
export const VOICE_LEAVE_COLOR = 0xed4245;
export const VOICE_MOVE_COLOR = 0xfee75c;
export const VOICE_DISCONNECT_COLOR = 0x9b59b6;
export const ERROR_COLOR = 0xed4245;

export const FIELD_VALUE_LIMIT = 1024;
export const FIELD_NAME_LIMIT = 256;
export const DESCRIPTION_LIMIT = 4096;
export const EMBED_TOTAL_LIMIT = 5800; // Discord cho 6000, chừa biên
const MAX_FIELD_NOTE = 480;

export const STATUS_LABELS = {
  online: '🟢 Đang online',
  idle: '🌙 Treo máy (idle)',
  dnd: '⛔ Không làm phiền',
  offline: '⚫ Offline',
  invisible: '⚫ Ẩn (invisible)',
};

export const FLAG_LABELS = {
  Staff: 'Nhân viên Discord',
  Partner: 'Đối tác Discord',
  HypeSquad: 'HypeSquad Events',
  BugHunterLevel1: 'Bug Hunter',
  BugHunterLevel2: 'Bug Hunter Lv2',
  HypeSquadOnlineHouse1: 'HypeSquad Bravery',
  HypeSquadOnlineHouse2: 'HypeSquad Brilliance',
  HypeSquadOnlineHouse3: 'HypeSquad Balance',
  PremiumEarlySupporter: 'Early Supporter',
  VerifiedBot: 'Bot đã xác minh',
  VerifiedDeveloper: 'Nhà phát triển bot đã xác minh',
  ActiveDeveloper: 'Active Developer',
  System: 'System',
};

export const ACCOUNT_TYPE_LABELS = {
  github: 'GitHub',
  gitlab: 'GitLab',
  steam: 'Steam',
  riot: 'Riot Games',
  roblox: 'Roblox',
  minecraft: 'Minecraft',
  epic: 'Epic Games',
  facebook: 'Facebook',
  instagram: 'Instagram',
  tiktok: 'TikTok',
  youtube: 'YouTube',
  twitter: 'X / Twitter',
  discord: 'Discord khác',
  email: 'Email',
  website: 'Website',
  khac: 'Khác',
};

function safeUrl(url) {
  return String(url).replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/ /g, '%20');
}

function inlineCode(value, limit = 64) {
  const cleaned = sanitizeText(value, { maxLen: limit, escape: false }).replace(/`/g, "'");
  return `\`${cleaned}\``;
}

function typeLabel(type) {
  const key = String(type).toLowerCase();
  return ACCOUNT_TYPE_LABELS[key] ?? (key.length <= 4 ? key.toUpperCase() : key);
}

/** Một dòng mô tả tài khoản liên kết (đã escape mọi dữ liệu người dùng nhập). */
export function accountLine(account) {
  const label = sanitizeText(account.label || account.handle, { maxLen: 64 });
  const handle = account.label ? sanitizeText(account.handle, { maxLen: 64 }) : '';
  let head = `**${label}**${handle ? ` · ${inlineCode(account.handle)}` : ''}`;
  if (account.url) head = `[${head}](${safeUrl(account.url)})`;

  const marks = [`__${typeLabel(account.type)}__`];
  if (account.verified) marks.push('✅ đã xác minh');
  if (account.visibility !== 'public') marks.push('🔒 nội bộ');

  let line = `• ${head} — ${marks.join(' · ')}`;
  if (account.note) {
    line += `\n   ↳ ${sanitizeText(account.note, { maxLen: 200, singleLine: false })}`;
  }
  if (account.addedAt) {
    line += `\n   ↳ thêm ${humanDelta(new Date(account.addedAt))} trước`;
  }
  return line;
}

export function accountLines(accounts, { limit = FIELD_VALUE_LIMIT } = {}) {
  if (!accounts.length) return '_Chưa có tài khoản liên kết nào được lưu._';
  const lines = [];
  let used = 0;
  accounts.forEach((account, index) => {
    const line = accountLine(account);
    const remaining = accounts.length - index - 1;
    if (used + line.length > limit - 40) {
      lines.push(`_… còn ${remaining + 1} tài khoản nữa (xem bằng lệnh /taikhoan list)._`);
      return;
    }
    lines.push(line);
    used += line.length + 1;
  });
  return fitText(lines.join('\n'), limit);
}

export function githubLines(profiles = {}, errors = {}) {
  const lines = [];
  for (const login of Object.keys(profiles).sort()) {
    const profile = profiles[login];
    const bits = [`[**${sanitizeText(profile.login, { maxLen: 40 })}**](${safeUrl(profile.htmlUrl)})`];
    if (profile.name) bits.push(sanitizeText(profile.name, { maxLen: 60 }));
    bits.push(`${profile.publicRepos} repo · ${profile.followers} follower`);
    let line = `• ${bits.join(' — ')}`;
    const extra = [];
    if (profile.bio) extra.push(`_${sanitizeText(profile.bio, { maxLen: 160, singleLine: false })}_`);
    const place = [profile.company, profile.location].filter(Boolean).join(' · ');
    if (place) extra.push(sanitizeText(place, { maxLen: 120 }));
    if (profile.createdAt) {
      extra.push(`tạo tài khoản ${humanDelta(profile.createdAt)} trước`);
    }
    if (extra.length) line += `\n   ↳ ${extra.join('\n   ↳ ')}`;
    lines.push(line);
  }
  for (const login of Object.keys(errors).sort()) {
    lines.push(
      `• **${sanitizeText(login, { maxLen: 40 })}** — ⚠️ ${sanitizeText(errors[login], { maxLen: 120 })}`,
    );
  }
  return fitText(lines.join('\n'), FIELD_VALUE_LIMIT);
}

class Budget {
  constructor(limit = EMBED_TOTAL_LIMIT) {
    this.limit = limit;
    this.used = 0;
  }

  take(size) {
    const granted = Math.min(size, Math.max(0, this.limit - this.used));
    this.used += granted;
    return granted;
  }
}

/** Tổng số ký tự Discord tính cho một embed (dùng để test giới hạn 6000). */
export function embedLength(embed) {
  const data = typeof embed.toJSON === 'function' ? embed.toJSON() : embed;
  let total = 0;
  total += data.title?.length ?? 0;
  total += data.description?.length ?? 0;
  total += data.footer?.text?.length ?? 0;
  total += data.author?.name?.length ?? 0;
  for (const field of data.fields ?? []) {
    total += field.name.length + field.value.length;
  }
  return total;
}

function topRole(roles = []) {
  let top = null;
  for (const role of roles) {
    if (role.isDefault) continue;
    if (!top || role.position > top.position) top = role;
  }
  return top;
}

function roleNames(roles = [], limit = 12) {
  return roles
    .filter((role) => !role.isDefault)
    .sort((a, b) => b.position - a.position)
    .slice(0, limit)
    .map((role) => role.name);
}

/**
 * Embed hồ sơ người dùng.
 * @param {object} snapshot  dữ liệu Discord đã trích (xem src/snapshot.js)
 * @param {object|null} profile  hồ sơ trong store
 */
export function buildProfileEmbed(
  snapshot,
  profile,
  {
    isStaff = false,
    githubProfiles = {},
    githubErrors = {},
    requestedBy = null,
    showPrivate = true,
  } = {},
) {
  const staffView = isStaff && showPrivate;
  const budget = new Budget();
  const top = topRole(snapshot.roles);

  const titleName =
    sanitizeText(snapshot.displayName || snapshot.username, { maxLen: 80 }) || 'Người dùng';
  const title = fitText(`Hồ sơ: ${titleName}`, FIELD_NAME_LIMIT);
  budget.take(title.length);

  const embed = new EmbedBuilder()
    .setColor(top?.color || snapshot.accentColor || DEFAULT_COLOR)
    .setTitle(title)
    .setTimestamp(new Date());
  if (snapshot.avatarUrl) embed.setThumbnail(snapshot.avatarUrl);

  // --- Tài khoản Discord ------------------------------------------------- //
  const identity = [
    `**ID:** \`${snapshot.userId}\``,
    `**Username:** ${inlineCode(snapshot.username)}`,
  ];
  if (snapshot.nickname && snapshot.nickname !== snapshot.displayName) {
    identity.push(`**Biệt danh (server):** ${sanitizeText(snapshot.nickname, { maxLen: 64 })}`);
  }
  if (snapshot.isBot) identity.push('**Loại:** 🤖 Bot');
  if (snapshot.createdAt) {
    identity.push(`**Tạo tài khoản:** ${formatTimestampPair(snapshot.createdAt)}`);
  }
  if (snapshot.joinedAt) {
    identity.push(`**Vào server:** ${formatTimestampPair(snapshot.joinedAt)}`);
  } else if (snapshot.guildName) {
    identity.push('**Vào server:** _không có trong server này_');
  }
  if (snapshot.boostSince) {
    identity.push(`**Boost từ:** ${formatTimestampPair(snapshot.boostSince)}`);
  }
  if (snapshot.status) {
    identity.push(`**Trạng thái:** ${STATUS_LABELS[snapshot.status] ?? snapshot.status}`);
  }
  if (snapshot.activities?.length) {
    identity.push(
      `**Hoạt động:** ${snapshot.activities
        .slice(0, 3)
        .map((a) => sanitizeText(a, { maxLen: 40 }))
        .join(', ')}`,
    );
  }
  if (snapshot.publicFlags?.length) {
    identity.push(
      `**Huy hiệu:** ${snapshot.publicFlags
        .slice(0, 6)
        .map((flag) => FLAG_LABELS[flag] ?? flag)
        .join(', ')}`,
    );
  }

  const identityText = identity.join('\n');
  embed.addFields({
    name: '👤 Tài khoản Discord',
    value: fitText(identityText, Math.min(FIELD_VALUE_LIMIT, budget.take(identityText.length))) || '—',
    inline: false,
  });

  // --- Vai trò ----------------------------------------------------------- //
  const names = roleNames(snapshot.roles, 15);
  if (names.length || top) {
    const lines = [];
    if (top) lines.push(`**Vai trò cao nhất:** ${sanitizeText(top.name, { maxLen: 64 })}`);
    if (names.length) {
      const totalRoles = snapshot.roles.filter((role) => !role.isDefault).length;
      lines.push(
        `**Vai trò (${totalRoles}):** ${names.map((name) => sanitizeText(name, { maxLen: 40 })).join(', ')}`,
      );
      if (totalRoles > names.length) {
        lines.push(`_… và ${totalRoles - names.length} vai trò khác_`);
      }
    }
    const text = lines.join('\n');
    const granted = budget.take(text.length);
    if (granted >= 10) {
      embed.addFields({ name: '🎭 Vai trò', value: fitText(text, FIELD_VALUE_LIMIT), inline: false });
    }
  }

  // --- Tài khoản liên kết ------------------------------------------------ //
  const accounts = profile ? visibleAccounts(profile, { isStaff: staffView }) : [];
  let accountsText = accountLines(accounts);
  if (profile && isStaff && !showPrivate) {
    const hidden = profile.accounts.length - accounts.length;
    if (hidden > 0) accountsText += `\n_🔒 ${hidden} tài khoản nội bộ bị ẩn ở ngữ cảnh này._`;
  }
  const grantedAccounts = budget.take(accountsText.length);
  if (grantedAccounts < 20) accountsText = '_Không đủ chỗ hiển thị trong embed._';
  embed.addFields({
    name: '🔗 Tài khoản liên kết',
    value: fitText(accountsText, FIELD_VALUE_LIMIT),
    inline: false,
  });

  // --- Ghi chú nội bộ ---------------------------------------------------- //
  if (profile?.notes && staffView) {
    const escaped = sanitizeText(profile.notes, { maxLen: MAX_FIELD_NOTE, singleLine: false });
    const notes = fitText(escaped, Math.min(FIELD_VALUE_LIMIT, budget.take(escaped.length)));
    if (notes.trim()) {
      embed.addFields({ name: '📝 Ghi chú nội bộ', value: notes, inline: false });
    }
  }

  // --- GitHub công khai -------------------------------------------------- //
  if (Object.keys(githubProfiles).length || Object.keys(githubErrors).length) {
    const text = githubLines(githubProfiles, githubErrors);
    if (budget.take(text.length) >= 20) {
      embed.addFields({ name: '🐙 GitHub (công khai)', value: text, inline: false });
    }
  }

  // --- Footer ------------------------------------------------------------ //
  if (profile?.updatedAt) {
    const prefix = requestedBy ? `Yêu cầu bởi ${requestedBy} · ` : '';
    embed.setFooter({
      text: fitText(
        `${prefix}Dữ liệu nội bộ cập nhật ${humanDelta(new Date(profile.updatedAt))} trước`,
        200,
      ),
    });
  } else if (requestedBy) {
    embed.setFooter({ text: fitText(`Yêu cầu bởi ${requestedBy}`, 200) });
  }

  return embed;
}

/** Embed lỗi — `message` phải là văn bản an toàn (escape trước nếu từ người dùng). */
export function buildErrorEmbed(message, { title = 'Không xử lý được' } = {}) {
  return new EmbedBuilder()
    .setColor(ERROR_COLOR)
    .setTitle(plainText(title, 256) || 'Lỗi')
    .setDescription(plainText(message, DESCRIPTION_LIMIT));
}

export function buildSuccessEmbed(message, { title = 'Xong' } = {}) {
  return new EmbedBuilder()
    .setColor(OK_COLOR)
    .setTitle(plainText(title, 256) || 'Xong')
    .setDescription(plainText(message, DESCRIPTION_LIMIT));
}

/** Embed "đang phát" — thẻ nhạc có thanh tiến trình, bìa, và nút điều khiển. */
export const MUSIC_COLOR = 0x8b5cf6;

/** Số đốt của thanh tiến trình. */
export const PROGRESS_SEGMENTS = 20;

/**
 * Thanh tiến trình dạng chữ (Discord không có slider thật).
 *
 * Dùng ký tự khối đặc/rỗng để nhìn như thanh phát nhạc thật:
 * `▰▰▰▰▰▰🔘▱▱▱▱▱▱▱▱▱▱▱▱`
 */
export function buildProgressBar(position, duration, { segments = PROGRESS_SEGMENTS } = {}) {
  const total = Math.max(0, Number(duration) || 0);
  const now = Math.max(0, Math.min(total || 0, Number(position) || 0));
  const count = Math.max(5, Number(segments) || PROGRESS_SEGMENTS);
  if (!total) return `${'▱'.repeat(count)}`;

  const ratio = now / total;
  const filled = Math.max(0, Math.min(count - 1, Math.round(ratio * (count - 1))));
  return `${'▰'.repeat(filled)}🔘${'▱'.repeat(Math.max(0, count - 1 - filled))}`;
}

/**
 * Dựng thẻ "đang phát".
 *
 * Bố cục dồn thông tin vào mô tả (trên điện thoại mỗi field chiếm một dòng riêng nên thẻ rất
 * dài): thanh tiến trình → thời gian → kênh/hàng đợi → người yêu cầu, bìa video bên phải.
 */
export function buildNowPlayingEmbed(
  track,
  {
    queueLength = 0,
    channelName = null,
    state = null,
    paused = false,
    position = 0,
    barImage = null,
  } = {},
) {
  const name = plainText(track.title ?? 'Không rõ tên', 200);
  const url = typeof track.url === 'string' && /^https?:\/\//i.test(track.url) ? track.url : null;
  const duration = Math.max(0, Number(track.duration) || 0);

  const embed = new EmbedBuilder().setColor(MUSIC_COLOR);

  const mode = state ?? (paused ? 'paused' : 'playing');
  const HEADERS = {
    playing: '▸ ĐANG PHÁT',
    paused: '▸ TẠM DỪNG',
    stopped: '▸ ĐÃ DỪNG',
  };
  const header = HEADERS[mode] ?? HEADERS.playing;
  embed.setAuthor({
    name: fitText(channelName ? `${header} · ${channelName}` : header, 256),
  });

  if (url) embed.setTitle(fitText(name, 256)).setURL(url);
  else embed.setTitle(fitText(name, 256));

  // Bố cục theo kiểu các bot nhạc lớn: tên bài (tiêu đề) → người đăng → người yêu cầu →
  // thông tin ngắn → thanh tiến trình → mốc thời gian. Thanh tiến trình nằm sát dưới cùng nên
  // mắt thấy nó "nhích" rõ mỗi lần bot cập nhật.
  const lines = [];
  // Bỏ dòng "người đăng" nếu nguồn không trả tên (yt-dlp hay trả "?" / "Unknown" cho SoundCloud):
  // trước đây kênh hiện một dòng chỉ có dấu "?" trông như lỗi.
  const uploader = String(track.uploader ?? '').trim();
  const hasUploader = uploader !== '' && !/^[?.\-–—\s]+$/.test(uploader) && !/^unknown( artist)?$/i.test(uploader);
  if (hasUploader) lines.push(`**${plainText(uploader, 100)}**`);
  const requester = track.requesterName ?? track.requesterId ?? null;
  if (requester) lines.push(`✦ Thêm bởi **@${plainText(requester, 100)}**`);

  const chips = [`🎧 **${Math.max(0, Number(queueLength) || 0)}** bài chờ`];
  chips.push(duration ? `⏱ **${formatClock(duration)}**` : '⏱ **--:--**');
  lines.push(chips.join('   ·   '));
  lines.push('');
  // LUÔN có thanh ký tự: ảnh thanh tiến trình là phần thêm cho đẹp, nhưng có lúc Discord không
  // hiện ảnh (client điện thoại, thiếu quyền, ảnh lỗi) — khi đó thẻ sẽ **trắng thanh** nếu phụ
  // thuộc ảnh. Thanh ký tự thì kiểu gì cũng hiện.
  lines.push(buildProgressBar(position, duration));
  // Phần trăm giúp biết CHÍNH XÁC đang ở đâu kể cả khi bài dài hàng tiếng (thanh chỉ có 20 đốt).
  const percent = duration > 0 ? `${Math.min(100, Math.floor((Math.max(0, position) / duration) * 100))}%` : null;
  lines.push(
    `\`${formatClock(position)}\`  ⎯  \`${duration ? formatClock(duration) : '--:--'}\`` +
      (percent ? `   ·   ${percent}` : ''),
  );

  embed.setDescription(fitText(lines.join('\n'), DESCRIPTION_LIMIT));

  const thumb = typeof track.thumbnail === 'string' && /^https?:\/\//i.test(track.thumbnail)
    ? track.thumbnail
    : null;
  if (thumb) embed.setThumbnail(thumb);

  if (barImage) embed.setImage(`attachment://${barImage}`);

  embed.setFooter({ text: 'Bot nhạc' });
  embed.setTimestamp(new Date());
  return embed;
}

/**
 * Menu "Tua đến…" — Discord không cho kéo slider, nên chia bài thành các mốc bấm được
 * (tối đa 25 mốc, Discord giới hạn).
 */
export function buildMusicSeekMenu({ duration = 0, position = 0, steps = 20 } = {}) {
  const total = Math.max(0, Math.round(Number(duration) || 0));
  const count = Math.max(2, Math.min(25, Math.round(Number(steps) || 20)));
  const options = [];
  if (total > 0) {
    for (let index = 0; index < count; index += 1) {
      const seconds = Math.round((total * index) / (count - 1));
      // mốc cuối lùi lại 5 giây để không rơi vào đúng điểm kết thúc bài
      const target = index === count - 1 ? Math.max(0, total - 5) : seconds;
      options.push({
        label: formatClock(target),
        value: String(target),
        description:
          Math.abs(target - Number(position || 0)) < 2
            ? 'Đang phát ở đây'
            : `${Math.round((target / total) * 100)}% bài`,
      });
    }
  }
  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId('music:seek')
      .setPlaceholder('⏩ Tua đến đoạn khác…')
      .setMinValues(1)
      .setMaxValues(1)
      .addOptions(options.length ? options : [{ label: 'Chưa rõ thời lượng', value: '0' }]),
  );
}

/**
 * Hàng nút dưới thẻ nhạc: ⏸ Tạm dừng · ⏪ 15 giây · 15 giây ⏩ · ⏭ Bỏ bài · ⏹ Dừng.
 *
 * Discord vẽ nút theo bộ style cố định (không cho thêm bóng/độ nổi), nên cảm giác "đầm" phải
 * đến từ: nhãn có đơn vị rõ ràng, emoji ở mọi nút, màu theo mức độ nguy hiểm, và nút tự xám đi
 * khi không bấm được (đầu bài thì không lùi được, gần hết bài thì không tiến được, đã dừng thì
 * cả hàng khoá lại) — bấm vào là thấy phản hồi ngay chứ không "câm".
 */
export function buildMusicButtons({ paused = false, position = 0, duration = 0, disabled = false } = {}) {
  const atStart = Number(position) <= 1;
  const atEnd = Number(duration) > 0 && Number(position) >= Number(duration) - 3;

  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('music:pause')
      .setLabel(paused ? 'Tiếp tục' : 'Tạm dừng')
      .setEmoji(paused ? '▶️' : '⏸️')
      // Xanh lá = nút "phát" (giống Spotify): bấm là nhạc chạy tiếp / tạm dừng.
      .setStyle(ButtonStyle.Success)
      .setDisabled(disabled),
    new ButtonBuilder()
      .setCustomId('music:back15')
      .setLabel('15 giây')
      .setEmoji('⏪')
      // Tua là thao tác phụ => xám, để nút chính nổi bật hơn.
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(disabled || atStart),
    new ButtonBuilder()
      .setCustomId('music:fwd15')
      .setLabel('15 giây')
      .setEmoji('⏩')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(disabled || atEnd),
    new ButtonBuilder()
      .setCustomId('music:skip')
      .setLabel('Bỏ bài')
      .setEmoji('⏭️')
      // Tím = đổi bài (hành động chính trong lúc nghe, nhưng không phá như Dừng).
      .setStyle(ButtonStyle.Primary)
      .setDisabled(disabled),
    new ButtonBuilder()
      .setCustomId('music:stop')
      .setLabel('Dừng')
      .setEmoji('⏹️')
      .setStyle(ButtonStyle.Danger)
      .setDisabled(disabled),
  );
}

/**
 * Thẻ nhạc ở trạng thái "đã dừng / đã bỏ" — giữ nguyên nội dung nhưng khoá hết nút, để ai bấm
 * nhầm vào thẻ cũ cũng hiểu là bài đó không còn điều khiển được nữa.
 */
export function buildMusicStoppedButtons() {
  return buildMusicButtons({ disabled: true });
}

/** "3:07" */
/**
 * Đồng hồ dạng `m:ss`, và `h:mm:ss` khi bài dài từ 1 giờ trở lên.
 *
 * Trước đây bài 3 tiếng hiện `184:25` — nhìn không ra thời lượng thật. Giờ hiện `3:04:25`,
 * đúng như thanh phát của YouTube/Spotify.
 */
export function formatClock(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = total % 60;
  const pad = (value) => String(value).padStart(2, '0');
  if (hours > 0) return `${hours}:${pad(minutes)}:${pad(rest)}`;
  return `${minutes}:${pad(rest)}`;
}

export function buildHelpEmbed({ prefix, mentionTrigger = 'bot', privacyEnabled = false }) {
  const triggers = {
    bot: `Mention bot rồi mention người cần xem: \`@Bot @user\`\nHoặc \`${prefix} @user\``,
    any: `Mention bất kỳ ai: \`@user\` (bot sẽ trả lời)\nHoặc \`${prefix} @user\``,
    off: `Đã tắt chế độ mention. Dùng \`${prefix} @user\` hoặc \`/whois\`.`,
  };
  const embed = new EmbedBuilder()
    .setColor(DEFAULT_COLOR)
    .setTitle('Bot giới thiệu tài khoản')
    .setDescription(
      'Mention một người để xem hồ sơ chi tiết, hoặc dùng lệnh bên dưới.\n' +
        'Bot chỉ đọc dữ liệu công khai của Discord và dữ liệu do admin của server nhập vào — ' +
        'không truy cập tài khoản riêng tư của ai.',
    )
    .addFields({ name: 'Cách dùng', value: triggers[mentionTrigger] ?? triggers.bot, inline: false })
    .addFields({
      name: 'Lệnh',
      value:
        '`/whois user:@ai_do` — xem hồ sơ\n' +
        '`/taikhoan list user:@ai_do` — liệt kê tài khoản đã lưu\n' +
        '`/taikhoan add` `/taikhoan remove` `/taikhoan note` — quản lý (cần quyền Quản lý server)\n' +
        '`/thoigian [user:@ai_do]` — giờ vào/ra kênh thoại, tổng thời gian hôm nay/7 ngày\n' +
        '`/treothoat kenh:#kênh` — bot treo 24/7 trong kênh thoại, tự vào lại khi bị văng/kéo ra\n' +
        '`/treothoat tat:true` — tắt treo 24/7 và rời kênh\n' +
        '`/nhac link:<link hoặc tên bài>` — phát nhạc trong kênh thoại (có hàng đợi)\n' +
        '`/nhac bo:true` `/nhac dung:true` `/nhac roi:true` — bỏ bài / dừng / rời kênh\n' +
        '`/luunhac link:<link>` — lưu nhạc vào kho để phát lại nhanh\n' +
        '`/luunhac` — xem kho nhạc · `/luunhac xoa:<mã>` — xoá · `/nhac luu:<mã>` — phát lại\n' +
        '`/ngatketnoi` `/chuyenkenh` — ngắt kết nối / chuyển người sang kênh thoại khác (kèm lý do)\n' +
        '`/help` — trợ giúp này',
      inline: false,
    })
    .addFields({
      name: 'Lệnh gõ chữ (nhanh trên điện thoại)',
      value:
        '`P! <link TikTok/YouTube/SoundCloud/Spotify…>` — phát link\n' +
        '`P! <tên bài>` — tự tìm rồi phát · hoặc gửi kèm **file nhạc** sau `P!`\n' +
        '`P! bo` bỏ bài · `P! dung` dừng · `P! roi` rời kênh · `P!` hàng đợi · `P! kho` kho nhạc',
      inline: false,
    })
    .setFooter({ text: 'Dữ liệu do server tự quản lý · không chia sẻ ra ngoài' });
  if (privacyEnabled) {
    embed.addFields({
      name: 'Riêng tư',
      value: 'Mục `🔒 nội bộ` chỉ hiển thị với người có role được cấu hình (`PRIVACY_ROLE_ID`).',
      inline: false,
    });
  }
  return embed;
}

// --------------------------------------------------------------------------- //
// Kênh thoại
// --------------------------------------------------------------------------- //

const VOICE_TITLES = {
  join: '🔊 Vào kênh thoại',
  leave: '🔈 Rời kênh thoại',
  move: '🔀 Chuyển kênh thoại',
  disconnect: '🔇 Bị ngắt kết nối khỏi kênh thoại',
  moved: '➡️ Bị chuyển sang kênh thoại khác',
};

const VOICE_COLORS = {
  join: VOICE_JOIN_COLOR,
  leave: VOICE_LEAVE_COLOR,
  move: VOICE_MOVE_COLOR,
  disconnect: VOICE_DISCONNECT_COLOR,
  moved: VOICE_MOVE_COLOR,
};

function channelLabel(session) {
  if (session?.channelId) return `<#${session.channelId}>`;
  return plainText(session?.channelName ?? 'không rõ', 100) || 'không rõ';
}

/**
 * Embed thông báo ra/vào kênh thoại, ghi rõ giờ Việt Nam (24h + cách nói "9 giờ 35 tối").
 * @param {{type: 'join'|'leave'|'move', session: object, previous?: object|null, memberLabel?: string}} input
 */
export function buildVoiceEventEmbed({
  type,
  session,
  previous = null,
  memberLabel = '',
  guildName = null,
  moderator = null,
}) {
  const kind = VOICE_TITLES[type] ? type : 'join';
  const byOther = Boolean(moderator?.executorId);
  const when = session?.leftAt ?? session?.joinedAt ?? new Date();
  const serverLabel = guildName ? ` · server: ${plainText(guildName, 60)}` : '';
  const embed = new EmbedBuilder()
    .setColor(VOICE_COLORS[kind])
    .setTitle(VOICE_TITLES[kind])
    .setFooter({ text: `${formatVnDateLong(when)} · giờ Việt Nam (UTC+7)${serverLabel}` });

  if (memberLabel) embed.setDescription(plainText(memberLabel, 200));

  if (byOther) {
    // Chỉ hiện mention: Discord đã render sẵn tên, thêm tên nữa sẽ bị lặp.
    embed.addFields({
      name: 'Người thực hiện',
      value: `<@${moderator.executorId}>`,
      inline: false,
    });
    if (moderator.reason) {
      embed.addFields({ name: 'Lý do', value: plainText(moderator.reason, 300), inline: false });
    }
  }

  if ((kind === 'move' || kind === 'moved') && previous) {
    embed.addFields({
      name: 'Từ kênh',
      value: channelLabel(previous),
      inline: true,
    });
  }

  const leftTitle =
    kind === 'leave' ? 'Kênh đã rời' : kind === 'disconnect' ? 'Kênh bị ngắt' : 'Kênh';
  embed.addFields({ name: leftTitle, value: channelLabel(session ?? previous), inline: true });

  // Với chuyển kênh: mốc thời gian cần lấy của KÊNH CŨ (phiên vừa đóng).
  const isMoveKind = kind === 'move' || kind === 'moved';
  const timing = isMoveKind ? (previous ?? session) : (session ?? previous);

  const joinedAt = timing?.joinedAt ?? null;
  if (joinedAt) {
    embed.addFields({
      name: 'Vào lúc',
      value: `${formatVnTime(joinedAt)}\n${formatVnDateLong(joinedAt)}`,
      inline: false,
    });
  }

  if (kind === 'leave' && !byOther) {
    embed.addFields({ name: 'Hình thức', value: 'Tự rời kênh', inline: false });
  }

  if (kind !== 'join' && timing?.leftAt) {
    embed.addFields({
      name: 'Ra lúc',
      value: formatVnTime(timing.leftAt),
      inline: false,
    });
    const seconds = timing.durationSeconds;
    embed.addFields({
      name: isMoveKind ? 'Thời gian ở kênh cũ' : 'Thời gian trong kênh',
      value:
        seconds === null || seconds === undefined
          ? 'không rõ (bot không thấy lúc vào — ví dụ bot vừa khởi động lại)'
          : humanDurationSeconds(seconds),
      inline: false,
    });
  }

  return embed;
}

/** Embed thống kê thời gian trong kênh thoại của một người. */
export function buildVoiceStatsEmbed({ label, summary }) {
  const embed = new EmbedBuilder()
    .setColor(DEFAULT_COLOR)
    .setTitle('⏱️ Thời gian trong kênh thoại')
    .setFooter({ text: 'Giờ Việt Nam (UTC+7) · lưu tối đa theo cấu hình VOICE_LOG_MAX_DAYS' });

  if (label) embed.setDescription(plainText(label, 200));

  embed.addFields({
    name: 'Hôm nay',
    value: `${humanDurationSeconds(summary.today.seconds)} · ${summary.today.sessions} phiên`,
    inline: true,
  });
  embed.addFields({
    name: '7 ngày gần nhất',
    value: `${humanDurationSeconds(summary.week.seconds)} · ${summary.week.sessions} phiên`,
    inline: true,
  });
  embed.addFields({
    name: 'Tổng cộng',
    value: `${humanDurationSeconds(summary.all.seconds)} · ${summary.all.sessions} phiên`,
    inline: true,
  });

  if (summary.open) {
    const start = summary.open.joinedAt;
    const seconds = Math.max(0, Math.round((new Date(summary.now) - new Date(start)) / 1000));
    embed.addFields({
      name: 'Đang ở trong kênh',
      value: `${channelLabel(summary.open)} từ ${formatVnTime(start)} — đã ${humanDurationSeconds(seconds)}`,
      inline: false,
    });
  }

  const lines = [];
  for (const session of summary.recent ?? []) {
    const when = formatVnTime(session.joinedAt);
    if (session.leftAt) {
      lines.push(`• ${when} → ${formatVnTime(session.leftAt)} · ${humanDurationSeconds(session.durationSeconds ?? 0)}`);
    } else {
      lines.push(`• ${when} → đang trong kênh`);
    }
  }
  if (lines.length) {
    embed.addFields({ name: 'Phiên gần đây', value: fitText(lines.join('\n'), FIELD_VALUE_LIMIT), inline: false });
  } else {
    embed.addFields({
      name: 'Phiên gần đây',
      value:
        'Chưa có phiên nào. Bot chỉ ghi từ lúc được bật và chỉ tính khi có người **vào rồi rời** kênh thoại ' +
        '(đang ở trong kênh thì chưa cộng).',
      inline: false,
    });
  }

  if (summary.startedAt) {
    embed.addFields({
      name: 'Bot bắt đầu ghi nhận',
      value: `${formatVnTime(summary.startedAt)} — ${formatVnDateLong(summary.startedAt)}`,
      inline: false,
    });
  }

  return embed;
}
