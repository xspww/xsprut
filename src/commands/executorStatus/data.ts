import {
  ChannelType,
  PermissionFlagsBits,
  SlashCommandBuilder,
  SlashCommandSubcommandBuilder,
  SlashCommandSubcommandGroupBuilder,
} from "discord.js";

/**
 * Slash-command definition for `/ex`.
 *
 * Every subcommand is built by its own function. A single chained builder for
 * all of them ran past 500 lines, which made the option order — the part
 * Discord rejects when a required option follows an optional one — impossible
 * to check by eye.
 */

// ─── Choice sets ───────────────────────────────────────────────────────────
// Returned as fresh arrays so each builder call gets its own copy.

function displayChoices(long: boolean) {
  return long
    ? [
        { name: "💬 Text Channel — เปลี่ยนชื่อช่องตามสถานะ", value: "chat" },
        { name: "📊 Embed Status — โพสต์ embed สถานะที่อัปเดตอัตโนมัติ", value: "embed" },
        { name: "📢 Alert Message — ส่งข้อความเมื่อ Executor อัปเดต", value: "alert" },
      ]
    : [
        { name: "💬 Text Channel", value: "chat" },
        { name: "📊 Embed Status", value: "embed" },
        { name: "📢 Alert Message", value: "alert" },
      ];
}

function modeChoices() {
  return [
    { name: "✏️ Custom — ตั้งชื่อช่องเอง", value: "custom" },
    { name: "🎮 Roblox Version — แสดงเวอร์ชัน Roblox", value: "roblox-version" },
  ];
}

function robloxChannelChoices() {
  return [
    { name: "🟢 LIVE", value: "LIVE" },
    { name: "🟡 ZBeta", value: "ZBeta" },
  ];
}

// ─── /ex track ─────────────────────────────────────────────────────────────

function trackAddSub(): SlashCommandSubcommandBuilder {
  return new SlashCommandSubcommandBuilder()
    .setName("add")
    .setDescription("➕ เพิ่มตัวติดตาม Executor")
    .addStringOption((o) =>
      o
        .setName("display")
        .setDescription("🎨 รูปแบบการแสดงตัวติดตาม")
        .setRequired(true)
        .addChoices(displayChoices(true)),
    )
    .addStringOption((o) =>
      o
        .setName("executor")
        .setDescription("🔍 ชื่อ Executor (พิมพ์เพื่อค้นหา)")
        .setRequired(true)
        .setAutocomplete(true),
    )
    .addChannelOption((o) =>
      o
        .setName("channel")
        .setDescription("📨 ช่องปลายทาง — จำเป็นสำหรับ Embed Status / Alert Message")
        .setRequired(false)
        .addChannelTypes(ChannelType.GuildText),
    )
    .addStringOption((o) =>
      o
        .setName("content")
        .setDescription("💬 ข้อความกำหนดเองสำหรับโพสต์ — เฉพาะ Embed Status / Alert (ไม่บังคับ)")
        .setRequired(false)
        .setMaxLength(1500),
    )
    .addChannelOption((o) =>
      o
        .setName("category")
        .setDescription("📁 หมวดสำหรับช่องใหม่ — จำเป็นสำหรับโหมด Text")
        .setRequired(false)
        .addChannelTypes(ChannelType.GuildCategory),
    )
    .addStringOption((o) =>
      o
        .setName("interval")
        .setDescription("⏱️ ความถี่อัปเดต embed เช่น 30s, 1m, 5m (10s–1h)")
        .setRequired(false),
    );
}

function trackRemoveSub(): SlashCommandSubcommandBuilder {
  return new SlashCommandSubcommandBuilder()
    .setName("remove")
    .setDescription("🗑️ ลบตัวติดตาม Executor")
    .addStringOption((o) =>
      o
        .setName("display")
        .setDescription("🎨 ประเภทตัวติดตามที่ต้องการลบ")
        .setRequired(true)
        .addChoices(displayChoices(false)),
    )
    .addStringOption((o) =>
      o
        .setName("executor")
        .setDescription("🔍 ชื่อ Executor (พิมพ์เพื่อค้นหา)")
        .setRequired(true)
        .setAutocomplete(true),
    )
    .addChannelOption((o) =>
      o
        .setName("channel")
        .setDescription("📨 ช่องที่ตั้งตัวติดตามไว้ (Embed Status / Alert Message)")
        .setRequired(false)
        .addChannelTypes(ChannelType.GuildText),
    );
}

function trackEditSub(): SlashCommandSubcommandBuilder {
  return new SlashCommandSubcommandBuilder()
    .setName("edit")
    .setDescription("✏️ เปลี่ยนข้อความหรือความถี่อัปเดตของ Embed Status / Alert")
    .addStringOption((o) =>
      o
        .setName("executor")
        .setDescription("🔍 ชื่อ Executor (พิมพ์เพื่อค้นหา)")
        .setRequired(true)
        .setAutocomplete(true),
    )
    .addStringOption((o) =>
      o
        .setName("content")
        .setDescription("💬 ข้อความกำหนดเองใหม่สำหรับโพสต์ (ไม่บังคับ)")
        .setRequired(false)
        .setMaxLength(1500),
    )
    .addStringOption((o) =>
      o
        .setName("interval")
        .setDescription("⏱️ ความถี่อัปเดต embed ใหม่ เช่น 30s, 1m, 5m (10s–1h)")
        .setRequired(false),
    );
}

function trackGroup(): SlashCommandSubcommandGroupBuilder {
  return new SlashCommandSubcommandGroupBuilder()
    .setName("track")
    .setDescription("📡 ระบบติดตามสถานะและการอัปเดต Executor")
    .addSubcommand(trackAddSub())
    .addSubcommand(trackRemoveSub())
    .addSubcommand(trackEditSub())
    .addSubcommand(
      new SlashCommandSubcommandBuilder()
        .setName("list")
        .setDescription("📋 ดู Executor ที่ตั้งไว้ทั้งหมด (แยกตามรูปแบบ)"),
    )
    .addSubcommand(
      new SlashCommandSubcommandBuilder()
        .setName("refresh")
        .setDescription("🔄 บังคับอัปเดตสถานะและ embed ทั้งหมดทันที"),
    );
}

// ─── /ex chat ──────────────────────────────────────────────────────────────
// This group configures a text channel the bot renames by Roblox version.

function botChannelAddSub(params: {
  description: string;
  channelDescription: string;
}): SlashCommandSubcommandBuilder {
  return new SlashCommandSubcommandBuilder()
    .setName("add")
    .setDescription(params.description)
    .addStringOption((o) =>
      o
        .setName("mode")
        .setDescription("🎨 วิธีสร้างชื่อช่อง")
        .setRequired(true)
        .addChoices(modeChoices()),
    )
    .addChannelOption((o) =>
      o
        .setName("channel")
        .setDescription(params.channelDescription)
        .setRequired(false)
        .addChannelTypes(ChannelType.GuildText),
    )
    .addChannelOption((o) =>
      o
        .setName("category")
        .setDescription("📁 หรือหมวดที่ให้สร้างช่องใหม่")
        .setRequired(false)
        .addChannelTypes(ChannelType.GuildCategory),
    )
    .addStringOption((o) =>
      o
        .setName("display_name")
        .setDescription("✏️ ชื่อช่องที่ต้องการใช้ (เฉพาะโหมด Custom)")
        .setRequired(false),
    )
    .addStringOption((o) =>
      o
        .setName("roblox_channel")
        .setDescription("📡 ช่อง Roblox ที่ต้องการติดตาม (เฉพาะโหมด Roblox Version)")
        .setRequired(false)
        .addChoices(robloxChannelChoices()),
    );
}

function botChatGroup(): SlashCommandSubcommandGroupBuilder {
  return new SlashCommandSubcommandGroupBuilder()
    .setName("chat")
    .setDescription("💬 ช่องแชทที่บอทเปลี่ยนชื่อตามเวอร์ชัน Roblox หรือชื่อกำหนดเอง")
    .addSubcommand(
      botChannelAddSub({
        description: "➕ ตั้งช่องแชทที่บอทจะเปลี่ยนชื่อให้",
        channelDescription: "💬 ช่องข้อความที่มีอยู่แล้วที่ต้องการใช้",
      }),
    )
    .addSubcommand(
      new SlashCommandSubcommandBuilder()
        .setName("remove")
        .setDescription("🗑️ ลบช่องแชทของบอท"),
    )
    .addSubcommand(
      new SlashCommandSubcommandBuilder()
        .setName("list")
        .setDescription("📋 ดูการตั้งค่าช่องแชทของบอท"),
    )
    .addSubcommand(
      new SlashCommandSubcommandBuilder()
        .setName("refresh")
        .setDescription("🔄 บังคับอัปเดตชื่อช่องแชททันที"),
    );
}

export const data = new SlashCommandBuilder()
  .setName("ex")
  .setDescription("🎛️ จัดการระบบติดตามสถานะ Executor")
  .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
  .addSubcommandGroup(trackGroup())
  .addSubcommandGroup(botChatGroup());
