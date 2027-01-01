/**
 * Định nghĩa lệnh slash + xử lý tương tác.
 * Tách khỏi index.js để test được phần schema lệnh mà không cần kết nối Discord.
 */

import {
  ApplicationCommandType,
  ChannelType,
  ContextMenuCommandBuilder,
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';

import { createAccount, visibleAccounts } from './accounts.js';
import {
  DEFAULT_COLOR,
  buildErrorEmbed,
  formatClock,
  buildHelpEmbed,
  buildMusicButtons,
  buildMusicSeekMenu,
  buildMusicStoppedButtons,
  buildNowPlayingEmbed,
  buildSuccessEmbed,
  buildVoiceStatsEmbed,
} from './embeds.js';
import { describeDiscordError } from './errors.js';
import { formatDuration, parseMusicUrl } from './music.js';
import { isStaffMember, renderProfile } from './render.js';
import { ValidationError, fitText, sanitizeText } from './text.js';

export const CONTEXT_MENU_NAME = 'Xem tài khoản';

/** Loại kênh được coi là "kênh thoại". Dùng TYPE SỐ vì các helper isVoiceBased()/isTextBased()
 *  của discord.js dựa vào `'bitrate' in channel` — kênh lấy từ lệnh slash không có thuộc tính này
 *  nên chúng trả false dù là kênh thoại thật. */
export const VOICE_CHANNEL_TYPES = [ChannelType.GuildVoice, ChannelType.GuildStageVoice];

export function isVoiceChannelType(type) {
  return VOICE_CHANNEL_TYPES.includes(Number(type));
}

function guildOnly(builder) {
  if (typeof builder.setContexts === 'function') {
    return builder.setContexts(InteractionContextType.Guild);
  }
  return builder.setDMPermission(false);
}

const VISIBILITY_CHOICES = [
  { name: 'public — ai cũng thấy', value: 'public' },
  { name: 'restricted — chỉ staff', value: 'restricted' },
];

/** Payload đăng ký lệnh (đã ở dạng JSON gửi lên Discord). */
export function commandData() {
  const whois = guildOnly(
    new SlashCommandBuilder()
      .setName('whois')
      .setDescription('Xem hồ sơ chi tiết của một người dùng')
      .addUserOption((option) =>
        option.setName('user').setDescription('Người dùng cần xem (chọn hoặc dán ID)').setRequired(true),
      )
      .addBooleanOption((option) =>
        option.setName('rieng_tu').setDescription('Chỉ mình bạn thấy kết quả'),
      ),
  ).toJSON();

  const thoigian = guildOnly(
    new SlashCommandBuilder()
      .setName('thoigian')
      .setDescription('Xem giờ vào/ra kênh thoại (chỉ dành cho quản trị viên)')
      .addUserOption((option) =>
        option.setName('user').setDescription('Xem của người khác (cần quyền Quản lý server)'),
      )
      .addBooleanOption((option) =>
        option.setName('rieng_tu').setDescription('Chỉ mình bạn thấy kết quả'),
      ),
  ).toJSON();

  const kenhlog = guildOnly(
    new SlashCommandBuilder()
      .setName('kenhlog')
      .setDescription('Đặt kênh nhận thông báo vào/ra kênh thoại')
      .addChannelOption((option) =>
        option.setName('kenh').setDescription('Kênh chữ sẽ nhận thông báo (bỏ trống để xem hiện tại)'),
      )
      .addBooleanOption((option) =>
        option.setName('tat').setDescription('Tắt thông báo (chỉ lưu dữ liệu)'),
      ),
  ).toJSON();

  const ngatketnoi = guildOnly(
    new SlashCommandBuilder()
      .setName('ngatketnoi')
      .setDescription('Ngắt kết nối một người khỏi kênh thoại (kèm lý do)')
      .addUserOption((option) =>
        option.setName('user').setDescription('Người cần ngắt kết nối').setRequired(true),
      )
      .addStringOption((option) =>
        option
          .setName('ly_do')
          .setDescription('Lý do (sẽ hiện trong thông báo và Audit Log)')
          .setMaxLength(300),
      )
      .setDefaultMemberPermissions(PermissionFlagsBits.MoveMembers),
  ).toJSON();

  const chuyenkenh = guildOnly(
    new SlashCommandBuilder()
      .setName('chuyenkenh')
      .setDescription('Chuyển một người sang kênh thoại khác (kèm lý do)')
      .addUserOption((option) =>
        option.setName('user').setDescription('Người cần chuyển').setRequired(true),
      )
      .addChannelOption((option) =>
        option
          .setName('kenh')
          .setDescription('Kênh thoại đích')
          .setRequired(true)
          // Chỉ hiện kênh thoại trong danh sách chọn => không thể chọn nhầm kênh chữ.
          .addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice),
      )
      .addStringOption((option) =>
        option
          .setName('ly_do')
          .setDescription('Lý do (sẽ hiện trong thông báo và Audit Log)')
          .setMaxLength(300),
      )
      .setDefaultMemberPermissions(PermissionFlagsBits.MoveMembers),
  ).toJSON();

  const treothoat = guildOnly(
    new SlashCommandBuilder()
      .setName('treothoat')
      .setDescription('Treo bot 24/7 trong một kênh thoại (tự vào lại khi bị văng)')
      .addChannelOption((option) =>
        option
          .setName('kenh')
          .setDescription('Kênh thoại muốn treo (bỏ trống để xem hiện tại)')
          .addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice),
      )
      .addBooleanOption((option) =>
        option.setName('tat').setDescription('Tắt treo 24/7 và rời kênh thoại'),
      )
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
  ).toJSON();

  const nhac = guildOnly(
    new SlashCommandBuilder()
      .setName('nhac')
      .setDescription('Phát nhạc: YouTube, TikTok, SoundCloud, Spotify, Deezer, Bandcamp… hoặc gõ tên bài cần tìm')
      .addStringOption((option) =>
        option
          .setName('link')
          .setDescription('Dán link (YouTube, TikTok, SoundCloud, Spotify, Deezer, file .mp3…) hoặc gõ tên bài')
          .setMaxLength(500),
      )
      .addAttachmentOption((option) =>
        option
          .setName('file')
          .setDescription('Hoặc tải file nhạc lên: mp3, m4a, wav, ogg, flac (tối đa 25 MB)'),
      )
      .addStringOption((option) =>
        option
          .setName('luu')
          .setDescription('Phát một bài ĐÃ LƯU trong kho (nhập mã bài, ví dụ m1abc)')
          .setMaxLength(100),
      )
      .addBooleanOption((option) =>
        option.setName('hangdoi').setDescription('Xem bài đang phát và hàng đợi'),
      )
      .addBooleanOption((option) => option.setName('bo').setDescription('Bỏ bài đang phát'))
      .addBooleanOption((option) =>
        option.setName('dung').setDescription('Dừng nhạc và xoá hàng đợi'),
      )
      .addBooleanOption((option) => option.setName('roi').setDescription('Dừng nhạc và rời kênh thoại')),
  ).toJSON();

  const luunhac = guildOnly(
    new SlashCommandBuilder()
      .setName('luunhac')
      .setDescription('Lưu một bài vào kho để phát lại nhanh (không cần mạng, không cần tải lại)')
      .addStringOption((option) =>
        option
          .setName('link')
          .setDescription('Link bài cần lưu (YouTube, TikTok, SoundCloud, Bandcamp… hoặc file .mp3)')
          .setMaxLength(500),
      )
      .addStringOption((option) =>
        option.setName('xoa').setDescription('Xoá một bài khỏi kho (nhập mã bài)').setMaxLength(100),
      )
      .addBooleanOption((option) =>
        option.setName('danhsach').setDescription('Xem danh sách bài đã lưu'),
      )
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
  ).toJSON();

  const help = guildOnly(
    new SlashCommandBuilder().setName('help').setDescription('Hướng dẫn dùng bot'),
  ).toJSON();

  const taikhoan = guildOnly(
    new SlashCommandBuilder()
      .setName('taikhoan')
      .setDescription('Quản lý danh sách tài khoản liên kết đã lưu')
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
      .addSubcommand((sub) =>
        sub
          .setName('list')
          .setDescription('Liệt kê tài khoản đã lưu của một người')
          .addUserOption((option) =>
            option.setName('user').setDescription('Người dùng cần xem').setRequired(true),
          ),
      )
      .addSubcommand((sub) =>
        sub
          .setName('add')
          .setDescription('Thêm hoặc cập nhật một tài khoản liên kết')
          .addUserOption((option) =>
            option.setName('user').setDescription('Chủ sở hữu tài khoản').setRequired(true),
          )
          .addStringOption((option) =>
            option
              .setName('type')
              .setDescription('Loại tài khoản, ví dụ: github, steam, riot')
              .setRequired(true),
          )
          .addStringOption((option) =>
            option.setName('handle').setDescription('Tên đăng nhập / ID trên nền tảng đó').setRequired(true),
          )
          .addStringOption((option) => option.setName('label').setDescription('Nhãn hiển thị (tuỳ chọn)'))
          .addStringOption((option) =>
            option.setName('url').setDescription('Link tới hồ sơ (tuỳ chọn, phải là http/https)'),
          )
          .addStringOption((option) =>
            option
              .setName('visibility')
              .setDescription('public = ai cũng thấy, restricted = chỉ staff')
              .addChoices(...VISIBILITY_CHOICES),
          )
          .addBooleanOption((option) =>
            option.setName('verified').setDescription('Đã xác minh danh tính chưa'),
          )
          .addStringOption((option) => option.setName('note').setDescription('Ghi chú ngắn (tuỳ chọn)')),
      )
      .addSubcommand((sub) =>
        sub
          .setName('remove')
          .setDescription('Xoá một tài khoản liên kết')
          .addUserOption((option) =>
            option.setName('user').setDescription('Chủ sở hữu tài khoản').setRequired(true),
          )
          .addStringOption((option) =>
            option.setName('type').setDescription('Loại tài khoản').setRequired(true),
          )
          .addStringOption((option) =>
            option.setName('handle').setDescription('Tên đăng nhập / ID').setRequired(true),
          ),
      )
      .addSubcommand((sub) =>
        sub
          .setName('note')
          .setDescription('Đặt ghi chú nội bộ cho một người')
          .addUserOption((option) =>
            option.setName('user').setDescription('Người dùng').setRequired(true),
          )
          .addStringOption((option) =>
            option.setName('note').setDescription('Ghi chú (để trống để xoá)'),
          ),
      ),
  ).toJSON();

  const contextMenu = guildOnly(
    new ContextMenuCommandBuilder().setName(CONTEXT_MENU_NAME).setType(ApplicationCommandType.User),
  ).toJSON();

  return [
    whois,
    help,
    taikhoan,
    thoigian,
    kenhlog,
    treothoat,
    nhac,
    luunhac,
    ngatketnoi,
    chuyenkenh,
    contextMenu,
  ];
}

// --------------------------------------------------------------------------- //
// Xử lý tương tác
// --------------------------------------------------------------------------- //

function isEphemeral(interaction, config) {
  const opted = interaction.options?.getBoolean?.('rieng_tu');
  return Boolean(opted) || config.ephemeral;
}

async function sendError(interaction, message) {
  const embed = buildErrorEmbed(message);
  try {
    if (interaction.deferred || interaction.replied) {
      await interaction.editReply({ embeds: [embed] });
    } else {
      await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
    }
  } catch {
    /* người dùng đã đóng tương tác — bỏ qua */
  }
}

async function handleWhois(interaction, ctx) {
  const target = interaction.options.getUser('user', true);
  const ephemeral = isEphemeral(interaction, ctx.config);
  await interaction.deferReply({ flags: ephemeral ? MessageFlags.Ephemeral : undefined });

  const embed = await renderProfile({
    target,
    guild: interaction.guild,
    invokerMember: interaction.member,
    invokerName: interaction.user.globalName ?? interaction.user.username,
    store: ctx.store,
    config: ctx.config,
    github: ctx.github,
    client: ctx.client,
    showPrivate: ephemeral, // dữ liệu nội bộ chỉ hiện khi chỉ người gọi thấy
  });
  await interaction.editReply({ embeds: [embed], allowedMentions: { parse: [] } });
}

async function handleHelp(interaction, ctx) {
  await interaction.reply({
    embeds: [
      buildHelpEmbed({
        prefix: ctx.config.commandPrefix,
        mentionTrigger: ctx.config.mentionTrigger,
        privacyEnabled: ctx.config.privacyRoleId !== null,
      }),
    ],
    flags: MessageFlags.Ephemeral,
  });
}

function requireManageGuild(interaction) {
  return Boolean(interaction.memberPermissions?.has?.(PermissionFlagsBits.ManageGuild));
}

async function handleAccountList(interaction, ctx, target) {
  const profile = ctx.store.get(target.id);
  if (!profile || !profile.accounts.length) {
    await interaction.editReply({
      embeds: [
        buildSuccessEmbed(`Chưa có tài khoản nào được lưu cho <@${target.id}>.`, {
          title: 'Danh sách trống',
        }),
      ],
    });
    return;
  }
  const lines = visibleAccounts(profile, { isStaff: true }).map((account) => {
    const flags = [];
    if (account.verified) flags.push('✅');
    if (account.visibility !== 'public') flags.push('🔒');
    const label = account.label ? ` · ${sanitizeText(account.label, { maxLen: 64 })}` : '';
    const mark = flags.length ? ` · ${flags.join(' ')}` : '';
    return `• \`${account.type}/${account.handle}\` — ${account.visibility}${mark}${label}`;
  });
  await interaction.editReply({
    embeds: [
      {
        color: DEFAULT_COLOR,
        title: `Tài khoản đã lưu của ${sanitizeText(target.displayName ?? target.username, { maxLen: 80 })}`,
        description: fitText(lines.join('\n'), 4000),
      },
    ],
  });
}

async function handleAccountAdd(interaction, ctx, target) {
  const options = interaction.options;
  let account;
  try {
    account = createAccount({
      type: options.getString('type', true),
      handle: options.getString('handle', true),
      label: options.getString('label') ?? '',
      url: options.getString('url') ?? '',
      visibility: options.getString('visibility') ?? 'public',
      verified: options.getBoolean('verified') ?? false,
      note: options.getString('note') ?? '',
    });
  } catch (error) {
    if (error instanceof ValidationError) {
      await sendError(interaction, sanitizeText(error.message, { maxLen: 300 }));
      return;
    }
    throw error;
  }

  const isNew = await ctx.store.upsertAccount(target.id, account);
  ctx.logger.info(
    `audit: ${interaction.user.username} (${interaction.user.id}) ` +
      `${isNew ? 'thêm' : 'cập nhật'} tài khoản ${account.type}/${account.handle} của ${target.id}`,
  );
  await interaction.editReply({
    embeds: [
      buildSuccessEmbed(
        `Đã ${isNew ? 'thêm' : 'cập nhật'} \`${account.type}/${sanitizeText(account.handle, { maxLen: 64, escape: false })}\` ` +
          `cho **${sanitizeText(target.displayName ?? target.username, { maxLen: 80 })}**.`,
      ),
    ],
  });
}

async function handleAccountRemove(interaction, ctx, target) {
  const type = interaction.options.getString('type', true);
  const handle = interaction.options.getString('handle', true);
  const removed = await ctx.store.removeAccount(target.id, type, handle);
  if (!removed) {
    await sendError(
      interaction,
      `Không tìm thấy \`${sanitizeText(type, { maxLen: 32 })}/${sanitizeText(handle, { maxLen: 64 })}\` ` +
        `của ${sanitizeText(target.displayName ?? target.username, { maxLen: 80 })}.`,
    );
    return;
  }
  ctx.logger.info(`audit: ${interaction.user.username} xoá tài khoản ${type}/${handle} của ${target.id}`);
  await interaction.editReply({
    embeds: [buildSuccessEmbed(`Đã xoá \`${sanitizeText(type, { maxLen: 32 })}/${sanitizeText(handle, { maxLen: 64 })}\`.`)],
  });
}

async function handleAccountNote(interaction, ctx, target) {
  const note = interaction.options.getString('note') ?? '';
  try {
    await ctx.store.setNotes(target.id, note);
  } catch (error) {
    if (error instanceof ValidationError) {
      await sendError(interaction, sanitizeText(error.message, { maxLen: 300 }));
      return;
    }
    throw error;
  }
  ctx.logger.info(`audit: ${interaction.user.username} đổi ghi chú của ${target.id}`);
  await interaction.editReply({
    embeds: [buildSuccessEmbed(note.trim() ? 'Đã lưu ghi chú.' : 'Đã xoá ghi chú.')],
  });
}

async function handleAccountCommand(interaction, ctx) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const sub = interaction.options.getSubcommand(true);
  const target = interaction.options.getUser('user', true);

  if (sub === 'list') {
    await handleAccountList(interaction, ctx, target);
    return;
  }
  if (!requireManageGuild(interaction)) {
    await sendError(interaction, 'Bạn cần quyền **Quản lý server** để dùng lệnh này.');
    return;
  }
  if (sub === 'add') return handleAccountAdd(interaction, ctx, target);
  if (sub === 'remove') return handleAccountRemove(interaction, ctx, target);
  if (sub === 'note') return handleAccountNote(interaction, ctx, target);
  await sendError(interaction, `Lệnh con không hỗ trợ: ${sanitizeText(sub, { maxLen: 32 })}`);
}

async function handleContextMenu(interaction, ctx) {
  await interaction.deferReply({ flags: ctx.config.ephemeral ? MessageFlags.Ephemeral : undefined });
  const target = interaction.targetUser ?? interaction.targetMember?.user;
  const embed = await renderProfile({
    target,
    guild: interaction.guild,
    invokerMember: interaction.member,
    invokerName: interaction.user.globalName ?? interaction.user.username,
    store: ctx.store,
    config: ctx.config,
    github: ctx.github,
    client: ctx.client,
    showPrivate: false,
  });
  await interaction.editReply({ embeds: [embed], allowedMentions: { parse: [] } });
}

/** Điểm vào duy nhất cho mọi interaction. */
/** `/thoigian` — giờ vào/ra kênh thoại + tổng thời gian. */
export async function handleVoiceStats(interaction, ctx) {
  const tracker = ctx.voice;
  if (!tracker) {
    await interaction.reply({
      embeds: [buildErrorEmbed('Tính năng ghi nhận kênh thoại đang tắt (VOICE_LOG=false).')],
      flags: ctx.config.ephemeral ? MessageFlags.Ephemeral : undefined,
    });
    return;
  }

  // Chỉ những ID trong THOIGIAN_ALLOWED_IDS được dùng lệnh này (null = mọi người).
  const allowed = ctx.config.voiceAllowedIds ?? null;
  if (Array.isArray(allowed) && !allowed.includes(String(interaction.user.id))) {
    await interaction.reply({
      embeds: [buildErrorEmbed('Bạn không có quyền dùng lệnh này.')],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const target = interaction.options.getUser('user') ?? interaction.user;
  const ephemeral = interaction.options.getBoolean('rieng_tu') ?? ctx.config.ephemeral;
  const invoker = interaction.member ?? (await interaction.guild?.members.fetch(interaction.user.id).catch(() => null));

  // Người trong whitelist xem được của bất kỳ ai; người khác chỉ xem của chính mình.
  const whitelisted = !Array.isArray(allowed) || allowed.includes(String(interaction.user.id));
  if (target.id !== interaction.user.id && !whitelisted && !isStaffMember(invoker, ctx.config)) {
    await interaction.reply({
      embeds: [
        buildErrorEmbed(
          'Bạn chỉ xem được thời gian của chính mình. Xem của người khác cần quyền **Quản lý server**.',
        ),
      ],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const guildId = interaction.guildId ?? null;
  const summary = tracker.summary(target.id, { guildId });
  const label = target.id === interaction.user.id ? 'Của bạn' : `Của ${sanitizeText(target.username, { maxLen: 100 })}`;
  await interaction.reply({
    embeds: [buildVoiceStatsEmbed({ label, summary })],
    flags: ephemeral ? MessageFlags.Ephemeral : undefined,
  });
}

/** `/kenhlog` — đặt hoặc tắt kênh nhận thông báo kênh thoại (chỉ ID được phép). */
export async function handleSetLogChannel(interaction, ctx) {
  const allowed = ctx.config.voiceAllowedIds ?? null;
  const invoker = interaction.member ?? null;
  const permitted =
    (Array.isArray(allowed) && allowed.includes(String(interaction.user.id))) ||
    isStaffMember(invoker, ctx.config);

  if (!permitted) {
    await interaction.reply({
      embeds: [buildErrorEmbed('Bạn không có quyền đặt kênh thông báo.')],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  if (!ctx.settings) {
    await interaction.reply({
      embeds: [buildErrorEmbed('Chưa nạp được file cấu hình (data/settings.json).')],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const turnOff = interaction.options.getBoolean('tat') ?? false;
  const channel = interaction.options.getChannel('kenh');

  if (turnOff) {
    await ctx.settings.set('voiceLogChannelId', null);
    await interaction.reply({
      embeds: [buildSuccessEmbed('Đã tắt thông báo kênh thoại. Dữ liệu giờ vào/ra **vẫn được lưu**.')],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (!channel) {
    const current = ctx.settings.get('voiceLogChannelId') ?? ctx.config.voiceLogChannelId ?? null;
    await interaction.reply({
      embeds: [
        buildSuccessEmbed(
          current
            ? `Kênh nhận thông báo hiện tại: <#${current}>`
            : 'Chưa đặt kênh thông báo. Dùng `/kenhlog kenh:#ten-kenh` để đặt.',
        ),
      ],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (typeof channel.isTextBased === 'function' && !channel.isTextBased()) {
    await interaction.reply({
      embeds: [buildErrorEmbed('Chỉ đặt được kênh chữ (không phải kênh thoại hay danh mục).')],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await ctx.settings.set('voiceLogChannelId', String(channel.id));
  await interaction.reply({
    embeds: [
      buildSuccessEmbed(
        `Từ giờ mỗi lần có người **vào/rời kênh thoại**, bot sẽ gửi thông báo vào <#${channel.id}> kèm giờ vào, giờ ra và tổng thời gian.`,
      ),
    ],
    flags: MessageFlags.Ephemeral,
  });
}

/** `/ngatketnoi` — ngắt kết nối kèm lý do (lý do được ghi vào Audit Log của Discord). */
export async function handleDisconnect(interaction, ctx) {
  // Trả lời ngay để không bị Discord báo "Ứng dụng không phản hồi" sau 3 giây.
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const target = interaction.options.getUser('user');
  const reason = (interaction.options.getString('ly_do') ?? '').trim() || null;

  const member = await interaction.guild?.members.fetch(target.id).catch(() => null);
  if (!member) {
    await interaction.editReply({
      embeds: [buildErrorEmbed('Không tìm thấy người này trong server.')],
    });
    return;
  }
  if (!member.voice?.channel) {
    await interaction.editReply({
      embeds: [buildErrorEmbed('Người này hiện không ở trong kênh thoại nào.')],
    });
    return;
  }

  const channelName = member.voice.channel.name;
  // Nhớ ai đã dùng lệnh + lý do, để thông báo hiện đúng người (Audit Log sẽ ghi là BOT).
  ctx?.voiceActions?.remember({
    guildId: interaction.guildId,
    userId: target.id,
    action: 'disconnect',
    executorId: interaction.user.id,
    executorName: interaction.member?.displayName ?? interaction.user.username,
    reason,
  });
  try {
    await member.voice.disconnect(reason ?? undefined);
  } catch (error) {
    ctx?.logger?.error(`/ngatketnoi thất bại: ${error?.stack ?? error}`);
    await interaction.editReply({ embeds: [buildErrorEmbed(describeDiscordError(error))] });
    return;
  }

  await interaction.editReply({
    embeds: [
      buildSuccessEmbed(
        `Đã ngắt kết nối **${sanitizeText(member.displayName ?? member.user.username, { maxLen: 80 })}** ` +
          `khỏi **${sanitizeText(channelName, { maxLen: 80 })}**.` +
          (reason
            ? `\nLý do: ${sanitizeText(reason, { maxLen: 300 })}`
            : '\nChưa ghi lý do — có thể sửa bằng nút ✏️ trên thông báo.'),
      ),
    ],
  });
}

/** `/chuyenkenh` — chuyển sang kênh thoại khác kèm lý do. */
export async function handleMoveMember(interaction, ctx) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const target = interaction.options.getUser('user');
  const channel = interaction.options.getChannel('kenh');
  const reason = (interaction.options.getString('ly_do') ?? '').trim() || null;

  const member = await interaction.guild?.members.fetch(target.id).catch(() => null);
  if (!member) {
    await interaction.editReply({
      embeds: [buildErrorEmbed('Không tìm thấy người này trong server.')],
    });
    return;
  }
  if (!member.voice?.channel) {
    await interaction.editReply({
      embeds: [buildErrorEmbed('Người này hiện không ở trong kênh thoại nào.')],
    });
    return;
  }
  if (!channel?.id) {
    await interaction.editReply({
      embeds: [buildErrorEmbed('Không đọc được kênh đã chọn — hãy gõ lại lệnh và chọn kênh thoại.')],
    });
    return;
  }

  // Kiểm tra bằng TYPE SỐ (xem chú thích ở isVoiceChannelType). Nếu không đọc được type
  // thì cứ thử chuyển — Discord sẽ trả lỗi chính xác và ta dịch lại.
  const channelType = Number(channel.type);
  ctx?.logger?.info(
    `[chuyenkenh] kênh đích: ${channel.name} · id ${channel.id} · type ${channel.type}`,
  );
  if (Number.isInteger(channelType) && !isVoiceChannelType(channelType)) {
    await interaction.editReply({
      embeds: [
        buildErrorEmbed(
          `Kênh <#${channel.id}> là kênh loại \`${channelType}\` — cần kênh thoại (loại 2) hoặc sân khấu (13). ` +
            'Hãy chọn kênh có biểu tượng 🔊.',
        ),
      ],
    });
    return;
  }

  ctx?.voiceActions?.remember({
    guildId: interaction.guildId,
    userId: target.id,
    action: 'move',
    executorId: interaction.user.id,
    executorName: interaction.member?.displayName ?? interaction.user.username,
    reason,
  });
  try {
    await member.voice.setChannel(channel, reason ?? undefined);
  } catch (error) {
    ctx?.logger?.error(`/chuyenkenh thất bại: ${error?.stack ?? error}`);
    await interaction.editReply({ embeds: [buildErrorEmbed(describeDiscordError(error))] });
    return;
  }

  await interaction.editReply({
    embeds: [
      buildSuccessEmbed(
        `Đã chuyển **${sanitizeText(member.displayName ?? member.user.username, { maxLen: 80 })}** ` +
          `sang <#${channel.id}>.` +
          (reason ? `\nLý do: ${sanitizeText(reason, { maxLen: 300 })}` : ''),
      ),
    ],
  });
}

/** Người gõ lệnh có quyền điều khiển nhạc không (đang ở cùng kênh hoặc là staff). */
function canControlMusic(interaction, ctx, channelId) {
  const memberChannel = interaction.member?.voice?.channelId ?? null;
  if (channelId && memberChannel && String(memberChannel) === String(channelId)) return true;
  return isStaffMember(interaction.member, ctx.config);
}

function buildQueueText(status) {
  const lines = [];
  if (status.current) {
    const name = status.current.title ?? 'đang tải…';
    const length = status.current.duration ? ` · ${formatDuration(status.current.duration)}` : '';
    lines.push(`▶️ Đang phát: ${name}${length}`);
  } else {
    lines.push('⏸️ Chưa phát bài nào.');
  }
  if (status.tracks.length) {
    lines.push('');
    lines.push(`Hàng đợi (${status.tracks.length}):`);
    status.tracks.slice(0, 10).forEach((track, index) => {
      lines.push(`${index + 1}. ${track.title ?? track.url}`);
    });
    if (status.tracks.length > 10) lines.push(`… và ${status.tracks.length - 10} bài nữa`);
  }
  return lines.join('\n');
}

/** Đoạn thông báo chung cho các trường hợp không cần gọi mạng. */
async function replyMusic(interaction, embed) {
  await interaction.editReply({ embeds: [embed] });
}

/** `/nhac` — phát nhạc trong kênh thoại (link hoặc tên bài, có hàng đợi). */
export async function handleMusicCommand(interaction, ctx) {
  const link = interaction.options.getString('link');
  const file = interaction.options.getAttachment?.('file') ?? null;
  const showQueue = interaction.options.getBoolean('hangdoi') ?? false;
  const skip = interaction.options.getBoolean('bo') ?? false;
  const stop = interaction.options.getBoolean('dung') ?? false;
  const leave = interaction.options.getBoolean('roi') ?? false;

  await interaction.deferReply({ flags: link || file ? undefined : MessageFlags.Ephemeral });

  const music = ctx.music ?? null;
  if (!music) {
    await replyMusic(interaction, buildErrorEmbed('Tính năng phát nhạc chưa bật trên bot này.'));
    return;
  }

  const guildId = interaction.guildId;
  const status = music.status(guildId);

  if (leave || stop) {
    if (!status.current && !status.tracks.length) {
      await replyMusic(interaction, buildSuccessEmbed('Hiện không có bài nào đang phát.'));
      return;
    }
    if (!canControlMusic(interaction, ctx, status.channelId)) {
      await replyMusic(
        interaction,
        buildErrorEmbed(
          'Bạn phải ở cùng kênh thoại với bot (hoặc có quyền Quản lý server) mới dừng được nhạc.',
        ),
      );
      return;
    }
    const stayChannel = ctx.settings?.get('stayChannelId') ?? ctx.config.voiceStayChannelId ?? null;
    if (leave && stayChannel) {
      await music.stop(guildId);
      await replyMusic(
        interaction,
        buildSuccessEmbed(
          'Đã dừng nhạc. Bot vẫn treo 24/7 ở kênh thoại — muốn cho bot rời hẳn thì dùng lệnh /treothoat tat:true.',
        ),
      );
      return;
    }
    await music.leave(guildId);
    await replyMusic(
      interaction,
      buildSuccessEmbed(
        leave ? 'Đã dừng nhạc và cho bot rời kênh thoại.' : 'Đã dừng nhạc và xoá hàng đợi.',
      ),
    );
    return;
  }

  if (skip) {
    if (!status.current) {
      await replyMusic(interaction, buildSuccessEmbed('Hiện không có bài nào đang phát.'));
      return;
    }
    if (!canControlMusic(interaction, ctx, status.channelId)) {
      await replyMusic(
        interaction,
        buildErrorEmbed(
          'Bạn phải ở cùng kênh thoại với bot (hoặc có quyền Quản lý server) mới bỏ bài được.',
        ),
      );
      return;
    }
    music.skip(guildId);
    await replyMusic(interaction, buildSuccessEmbed('Đã bỏ bài đang phát.'));
    return;
  }

  if (file) {
    const stayChannel = ctx.settings?.get('stayChannelId') ?? ctx.config.voiceStayChannelId ?? null;
    const memberChannel = interaction.member?.voice?.channelId ?? null;
    const targetChannel = stayChannel ?? memberChannel;
    if (!targetChannel) {
      await replyMusic(
        interaction,
        buildErrorEmbed('Bạn chưa vào kênh thoại nào. Vào một kênh thoại rồi gõ lại.'),
      );
      return;
    }
    try {
      const { position, track } = await music.enqueueAttachment({
        attachment: file,
        guildId,
        guild: interaction.guild,
        channelId: targetChannel,
        adapterCreator: interaction.guild?.voiceAdapterCreator ?? null,
        textChannelId: interaction.channelId,
        requesterId: interaction.user.id,
        requesterName: interaction.user.username,
      });
      await replyMusic(
        interaction,
        buildSuccessEmbed(
          `Đã thêm file **${track.title}** vào hàng đợi (vị trí ${position}).\n` +
            `Bot sẽ phát trong <#${targetChannel}> ngay khi xong.`,
          { title: '🎵 Đã nhận file nhạc' },
        ),
      );
      ctx.musicCardAnchors?.remember?.(guildId, interaction);
    } catch (error) {
      await replyMusic(interaction, buildErrorEmbed(error?.message ?? String(error)));
    }
    return;
  }

  if (!link) {
    await replyMusic(
      interaction,
      buildSuccessEmbed(buildQueueText(status), {
        title: showQueue ? '🎶 Hàng đợi nhạc' : '🎶 Nhạc trong kênh thoại',
      }),
    );
    return;
  }

  const savedId = interaction.options.getString('luu');
  if (savedId) {
    const item = music.library?.get(savedId) ?? null;
    if (!item) {
      await replyMusic(
        interaction,
        buildErrorEmbed(`Không tìm thấy bài "${savedId}" trong kho. Xem danh sách bằng /luunhac`),
      );
      return;
    }
    const channelId = ctx.settings?.get('stayChannelId') ?? ctx.config.voiceStayChannelId ?? null;
    const memberChannel = interaction.member?.voice?.channelId ?? null;
    const targetChannel = channelId ?? memberChannel;
    if (!targetChannel) {
      await replyMusic(
        interaction,
        buildErrorEmbed('Bạn chưa vào kênh thoại nào. Vào một kênh thoại rồi gõ lại.'),
      );
      return;
    }
    try {
      const { position } = await music.enqueue({
        guildId,
        guild: interaction.guild,
        channelId: targetChannel,
        adapterCreator: interaction.guild?.voiceAdapterCreator ?? null,
        textChannelId: interaction.channelId,
        savedItem: item,
        requesterId: interaction.user.id,
        requesterName: interaction.user.username,
      });
      await replyMusic(
        interaction,
        buildSuccessEmbed(`Đã thêm "${item.title}" vào hàng đợi (vị trí ${position}).`, {
          title: '💾 Bài đã lưu',
        }),
      );
      ctx.musicCardAnchors?.remember?.(guildId, interaction);
    } catch (error) {
      await replyMusic(interaction, buildErrorEmbed(error?.message ?? String(error)));
    }
    return;
  }

  const parsed = parseMusicUrl(link);
  if (!parsed.ok) {
    await replyMusic(interaction, buildErrorEmbed(parsed.reason));
    return;
  }

  const stayChannel = ctx.settings?.get('stayChannelId') ?? ctx.config.voiceStayChannelId ?? null;
  const memberChannel = interaction.member?.voice?.channelId ?? null;
  const channelId = stayChannel ?? memberChannel;
  if (!channelId) {
    await replyMusic(
      interaction,
      buildErrorEmbed(
        'Bạn chưa vào kênh thoại nào. Vào một kênh thoại rồi gõ lại, hoặc bật treo 24/7 bằng /treothoat.',
      ),
    );
    return;
  }

  try {
    // Link có thể là playlist (SoundCloud set, playlist YouTube) / Spotify / link file → tách nhiều bài.
    // Gõ tên bài (kind:'search') thì tự tìm trên SoundCloud → YouTube.
    const inputs = await music.resolveInputs(parsed);
    let position = 0;
    let firstTrack = null;
    for (const input of inputs) {
      const result = await music.enqueue({
        guildId,
        guild: interaction.guild,
        channelId,
        adapterCreator: interaction.guild?.voiceAdapterCreator ?? null,
        textChannelId: interaction.channelId,
        requesterId: interaction.user.id,
        requesterName: interaction.user.username,
        ...input,
      });
      position = result.position;
      firstTrack ??= result.track;
    }

    if (inputs.length > 1) {
      await replyMusic(
        interaction,
        buildSuccessEmbed(
          `Đã xếp **${inputs.length}** bài vào hàng đợi (bài cuối ở vị trí ${position}).\n` +
            `Bot sẽ phát lần lượt trong <#${channelId}>.`,
          { title: '🎵 Đã nhận danh sách' },
        ),
      );
      ctx.musicCardAnchors?.remember?.(guildId, interaction);
      return;
    }

    const sourceLabel = ['spotify', 'deezer'].includes(parsed.source)
      ? ` (bản trên SoundCloud: **${firstTrack?.title ?? 'đang tìm'}**)`
      : parsed.kind === 'search'
        ? ` (**${firstTrack?.title ?? parsed.query}**)`
        : '';
    await replyMusic(
      interaction,
      buildSuccessEmbed(
        `Đã thêm bài vào hàng đợi (vị trí ${position})${sourceLabel}.\nĐang lấy nhạc — bot sẽ phát trong <#${channelId}> ngay khi xong, kèm thẻ có nút Tạm dừng / Tua / Bỏ bài.`,
        { title: parsed.kind === 'search' ? '🔎 Đã tìm thấy bài' : '🎵 Đã nhận link' },
      ),
    );
    // Ghi nhớ tin nhắn này: khi có tiếng, bot sửa chính nó thành thẻ điều khiển
    // (không phải gửi tin mới — gửi tin mới có thể hỏng và sếp không thấy thẻ nào).
    ctx.musicCardAnchors?.remember?.(guildId, interaction);
  } catch (error) {
    await replyMusic(interaction, buildErrorEmbed(error?.message ?? String(error)));
  }
}

/** Nút bấm trên thông báo "đang phát": ⏹ Dừng / ⏭ Bỏ bài. */
export async function handleMusicButton(interaction, ctx) {
  const music = ctx.music ?? null;
  if (!music) {
    await interaction.reply({ embeds: [buildErrorEmbed('Tính năng phát nhạc chưa bật.')], flags: MessageFlags.Ephemeral });
    return;
  }

  const action = String(interaction.customId).split(':')[1];
  const status = music.status(interaction.guildId);
  if (!status.current && !status.tracks.length) {
    await interaction.reply({
      embeds: [buildSuccessEmbed('Hiện không có bài nào đang phát.')],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (!canControlMusic(interaction, ctx, status.channelId)) {
    await interaction.reply({
      embeds: [
        buildErrorEmbed('Bạn phải ở cùng kênh thoại với bot (hoặc có quyền Quản lý server) mới bấm được.'),
      ],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  // Menu "Tua đến…" (dùng thay thanh kéo) — và 2 nút tua nhanh 15 giây.
  if (action === 'seek' || action === 'back15' || action === 'fwd15') {
    const current = Number(music.position?.(interaction.guildId) ?? 0);
    const picked =
      action === 'seek'
        ? Number(interaction.values?.[0] ?? 0)
        : action === 'back15'
          ? current - 15
          : current + 15;

    const moved = await music.seek(interaction.guildId, picked);
    if (moved === null) {
      await interaction.reply({
        embeds: [buildErrorEmbed('Không có bài nào đang phát để tua.')],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const fresh = music.status(interaction.guildId);
    await interaction.message
      ?.edit?.({
        embeds: [
          buildNowPlayingEmbed(fresh.current, {
            queueLength: fresh.tracks.length,
            position: moved,
            paused: music.isPaused?.(interaction.guildId) ?? false,
          }),
        ],
        components: [
          buildMusicButtons({
            paused: music.isPaused?.(interaction.guildId) ?? false,
            position: moved,
            duration: fresh.current?.duration ?? 0,
          }),
          buildMusicSeekMenu({ duration: fresh.current?.duration ?? 0, position: moved }),
        ],
      })
      .catch(() => {});
    await interaction.reply({
      embeds: [buildSuccessEmbed(`Đã tua tới **${formatClock(moved)}**.`)],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (action === 'pause') {
    const result = music.togglePause(interaction.guildId);
    if (!result) {
      await interaction.reply({
        embeds: [buildSuccessEmbed('Không có bài nào đang phát để tạm dừng.')],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    const paused = result === 'paused';
    const updatedPosition = Number(music.position?.(interaction.guildId) ?? 0);
    // Cập nhật luôn thẻ nhạc + đổi nút thành ▶️ Tiếp tục / ⏸️ Tạm dừng
    await interaction.message
      ?.edit?.({
        embeds: [
          buildNowPlayingEmbed(status.current, {
            queueLength: status.tracks.length,
            paused,
            position: updatedPosition,
          }),
        ],
        components: [
          buildMusicButtons({
            paused,
            position: updatedPosition,
            duration: status.current?.duration ?? 0,
          }),
          buildMusicSeekMenu({ duration: status.current?.duration ?? 0, position: updatedPosition }),
        ],
      })
      .catch(() => {});
    await interaction.reply({
      embeds: [buildSuccessEmbed(paused ? 'Đã tạm dừng nhạc.' : 'Đã tiếp tục phát.')],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (action === 'skip') {
    music.skip(interaction.guildId);
    await interaction.message
      ?.edit?.({ components: [buildMusicStoppedButtons()] })
      .catch(() => {});
    await interaction.reply({
      embeds: [buildSuccessEmbed(`Đã bỏ bài "${status.current?.title ?? 'đang phát'}".`)],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  // mặc định: dừng hẳn
  await music.stop(interaction.guildId);

  // Dừng hẳn => xoá thẻ nhạc luôn (khác với Tạm dừng: thẻ vẫn còn để bấm Tiếp tục).
  if (ctx.config?.musicCardAutoDelete !== false) {
    await interaction.message?.delete?.().catch(() => {});
  } else {
    await interaction.message
      ?.edit?.({
        embeds: [
          buildNowPlayingEmbed(status.current ?? { title: 'Đã dừng nhạc' }, {
            queueLength: 0,
            state: 'stopped',
          }),
        ],
        components: [buildMusicStoppedButtons()],
      })
      .catch(() => {});
  }
  await interaction.reply({
    embeds: [buildSuccessEmbed('Đã dừng nhạc và xoá hàng đợi.')],
    flags: MessageFlags.Ephemeral,
  });
}

function buildLibraryText(items) {
  if (!items.length) {
    return 'Kho nhạc đang trống. Dùng `/luunhac link:<link bài>` để lưu bài đầu tiên.';
  }
  const lines = [`Đã lưu ${items.length} bài (mới nhất trước):`];
  items.forEach((item) => {
    const length = item.duration ? ` · ${formatDuration(item.duration)}` : '';
    lines.push(`\`${item.id}\` — ${item.title}${length}`);
  });
  lines.push('');
  lines.push('Phát lại: `/nhac luu:<mã bài>`');
  return lines.join('\n');
}

/** `/luunhac` — lưu nhạc vào kho / xoá / xem danh sách. */
export async function handleLibraryCommand(interaction, ctx) {
  const link = interaction.options.getString('link');
  const removeId = interaction.options.getString('xoa');
  const showList = interaction.options.getBoolean('danhsach') ?? false;

  await interaction.deferReply({ flags: link ? undefined : MessageFlags.Ephemeral });

  const music = ctx.music ?? null;
  if (!music || !music.library) {
    await interaction.editReply({ embeds: [buildErrorEmbed('Kho nhạc chưa bật trên bot này.')] });
    return;
  }

  if (removeId) {
    const removed = await music.removeSaved(removeId).catch((error) => {
      ctx.logger.warning?.(`Kho nhạc: không xoá được ${removeId} (${error?.message ?? error})`);
      return null;
    });
    await interaction.editReply({
      embeds: [
        removed
          ? buildSuccessEmbed(`Đã xoá "${removed.title}" khỏi kho.`)
          : buildErrorEmbed(`Không tìm thấy bài "${removeId}" trong kho.`),
      ],
    });
    return;
  }

  if (link) {
    const parsed = parseMusicUrl(link);
    if (!parsed.ok) {
      await interaction.editReply({ embeds: [buildErrorEmbed(parsed.reason)] });
      return;
    }
    await interaction.editReply({
      embeds: [buildSuccessEmbed('Đang tải và lưu bài này vào kho — chờ em chút nhé…', { title: '💾 Đang lưu' })],
    });
    try {
      const item = await music.saveToLibrary({ url: parsed.url, savedBy: interaction.user.id });
      const size = item.sizeBytes ? ` · ${(item.sizeBytes / (1024 * 1024)).toFixed(1)} MB` : '';
      await interaction.editReply({
        embeds: [
          buildSuccessEmbed(
            `Đã lưu: ${item.title}\nMã bài: \`${item.id}\`${size}\nPhát lại bằng: \`/nhac luu:${item.id}\``,
            { title: '💾 Đã lưu vào kho' },
          ),
        ],
      });
    } catch (error) {
      await interaction.editReply({ embeds: [buildErrorEmbed(error?.message ?? String(error))] });
    }
    return;
  }

  const items = music.listSaved({ limit: showList ? 25 : 10 });
  await interaction.editReply({
    embeds: [buildSuccessEmbed(buildLibraryText(items), { title: '💾 Kho nhạc đã lưu' })],
  });
}

/** `/treothoat` — bật/tắt treo 24/7 trong kênh thoại. */
export async function handleStayCommand(interaction, ctx) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const allowed = ctx.config.voiceAllowedIds ?? null;
  const permitted =
    (Array.isArray(allowed) && allowed.includes(String(interaction.user.id))) ||
    isStaffMember(interaction.member, ctx.config);
  if (!permitted) {
    await interaction.editReply({ embeds: [buildErrorEmbed('Bạn không có quyền dùng lệnh này.')] });
    return;
  }

  const turnOff = interaction.options.getBoolean('tat') ?? false;
  const channel = interaction.options.getChannel('kenh');

  if (turnOff) {
    await ctx.settings?.set('stayChannelId', null);
    ctx.voiceStay?.stop();
    await interaction.editReply({
      embeds: [buildSuccessEmbed('Đã tắt treo 24/7 và rời kênh thoại.')],
    });
    return;
  }

  if (!channel) {
    const current = ctx.settings?.get('stayChannelId') ?? ctx.config.voiceStayChannelId ?? null;
    await interaction.editReply({
      embeds: [
        buildSuccessEmbed(
          current
            ? `Đang treo 24/7 ở <#${current}>.`
            : 'Chưa bật treo 24/7. Dùng `/treothoat kenh:#kênh-thoại` để bật.',
        ),
      ],
    });
    return;
  }

  await ctx.settings?.set('stayChannelId', String(channel.id));
  const connection = await ctx.voiceStay?.join('bật bằng lệnh', { force: true });
  await interaction.editReply({
    embeds: [
      connection
        ? buildSuccessEmbed(
            `Đã treo 24/7 ở <#${channel.id}>. Bot sẽ tự vào lại nếu bị văng hoặc bị kéo ra.`,
          )
        : buildErrorEmbed(
            'Đã lưu kênh nhưng chưa vào được. Kiểm tra bot có quyền **Xem kênh** + **Kết nối** ở kênh thoại đó.',
          ),
    ],
  });
}

export async function handleInteraction(interaction, ctx) {
  try {
    if (interaction.isUserContextMenuCommand?.() && interaction.commandName === CONTEXT_MENU_NAME) {
      await handleContextMenu(interaction, ctx);
      return;
    }
    const isMusicControl =
      (interaction.isButton?.() || interaction.isStringSelectMenu?.()) &&
      String(interaction.customId ?? '').startsWith('music:');
    if (isMusicControl) {
      await handleMusicButton(interaction, ctx);
      return;
    }
    if (!interaction.isChatInputCommand?.()) return;

    switch (interaction.commandName) {
      case 'whois':
        await handleWhois(interaction, ctx);
        return;
      case 'help':
        await handleHelp(interaction, ctx);
        return;
      case 'taikhoan':
        await handleAccountCommand(interaction, ctx);
        return;
      case 'thoigian':
        await handleVoiceStats(interaction, ctx);
        return;
      case 'kenhlog':
        await handleSetLogChannel(interaction, ctx);
        return;
      case 'treothoat':
        await handleStayCommand(interaction, ctx);
        return;
      case 'nhac':
        await handleMusicCommand(interaction, ctx);
        return;
      case 'luunhac':
        await handleLibraryCommand(interaction, ctx);
        return;
      case 'ngatketnoi':
        await handleDisconnect(interaction, ctx);
        return;
      case 'chuyenkenh':
        await handleMoveMember(interaction, ctx);
        return;
      default:
        ctx.logger.warning(`Lệnh không xác định: ${interaction.commandName}`);
    }
  } catch (error) {
    ctx.logger.error(`Lỗi xử lý tương tác: ${error.stack ?? error}`);
    const message = describeDiscordError(error);
    try {
      if (interaction.deferred || interaction.replied) {
        await interaction.editReply({ embeds: [buildErrorEmbed(message)] });
      } else {
        await sendError(interaction, message);
      }
    } catch {
      /* interaction đã hết hạn — bỏ qua */
    }
  }
}
