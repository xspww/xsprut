import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelSelectMenuBuilder,
  ContainerBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  ModalBuilder,
  RoleSelectMenuBuilder,
  SeparatorBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  TextDisplayBuilder,
  TextInputStyle,
} from "discord.js";
import db from "../db";
import { getProtectedRoom } from "../dbCache";
import { getVerificationConfig, type VerificationMode } from "../verifyManager";
import { panelImageDisplayUrl } from "../panelImage";
import { PROTECT_ACTION_META, type ProtectAction } from "../protectRoom";
import { textInputRow, type ProtectedRoomRow } from "./shared";
import type { VerifyDraft } from "./draft";

/** The containers and modals the panel renders. */

// ─── Shared panel chrome ────────────────────────────────────────────────────

/** Separator + "Powered by" footer that closes a panel page. */
export function addPanelFooter(container: ContainerBuilder) {
  container.addSeparatorComponents(new SeparatorBuilder());
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent("-# Powered by xspww"),
  );
}

/** The Back (+ optional Refresh) button row most panel pages end with. */
export function addBackButtonRow(container: ContainerBuilder, refreshCustomId?: string) {
  const buttons = [
    new ButtonBuilder()
      .setCustomId("panel:back")
      .setLabel("⬅️ Back")
      .setStyle(ButtonStyle.Secondary),
  ];
  if (refreshCustomId) {
    buttons.push(
      new ButtonBuilder()
        .setCustomId(refreshCustomId)
        .setLabel("🔄 Refresh")
        .setStyle(ButtonStyle.Secondary),
    );
  }
  container.addActionRowComponents(
    new ActionRowBuilder<ButtonBuilder>().addComponents(...buttons),
  );
}

// ─── Main menu ──────────────────────────────────────────────────────────────
export function buildMainMenu() {
  const container = new ContainerBuilder().setAccentColor(0x5865f2);
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent("# 🎛️ Server Panel"),
    new TextDisplayBuilder().setContent("เลือกหมวดที่ต้องการตั้งค่า"),
  );
  container.addSeparatorComponents(new SeparatorBuilder());
  container.addActionRowComponents(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId("panel:verify").setLabel("🔐 Verification").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId("panel:protect").setLabel("🔒 Protected Room").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId("panel:alerts").setLabel("📡 Roblox Alerts").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId("panel:executor").setLabel("🤖 Executor Status").setStyle(ButtonStyle.Secondary),
    ),
  );
  container.addActionRowComponents(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId("panel:join").setLabel("👋 Join Alert").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId("panel:config").setLabel("⚙️ General Config").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId("panel:status").setLabel("📊 Status").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId("panel:cleanup").setLabel("🧹 Cleanup").setStyle(ButtonStyle.Secondary),
    ),
  );
  addPanelFooter(container);
  return container;
}

// ─── Public verify panel container (shared with /verify setup) ───────────────
export function buildVerifyPublicContainer(opts: {
  embedTitle: string;
  embedDescription: string;
  mode: VerificationMode;
  imageUrl?: string | null;
}) {
  const container = new ContainerBuilder().setAccentColor(0x22c55e);
  const bannerUrl = panelImageDisplayUrl(opts.imageUrl);
  if (bannerUrl) {
    container
      .addMediaGalleryComponents(
        new MediaGalleryBuilder().addItems(
          new MediaGalleryItemBuilder().setURL(bannerUrl).setDescription("Verification banner"),
        ),
      )
      .addSeparatorComponents(new SeparatorBuilder());
  }
  container
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`# ${opts.embedTitle}`),
      new TextDisplayBuilder().setContent(opts.embedDescription),
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addActionRowComponents(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId("verify_start")
          .setLabel(opts.mode === "code" ? "Enter code" : "Verify")
          .setStyle(ButtonStyle.Success)
          .setEmoji(opts.mode === "code" ? "🔑" : "✅"),
      ),
    );
  return container;
}

// ─── Verification panel ─────────────────────────────────────────────────────
export function buildVerifyPanel(guildId: string) {
  const cfg = getVerificationConfig(guildId);
  const container = new ContainerBuilder().setAccentColor(0x22c55e);

  if (!cfg) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent("# 🔐 Verification"),
      new TextDisplayBuilder().setContent("❌ ยังไม่ได้ตั้งค่า — กดปุ่ม **Set up** ด้านล่าง หรือใช้ `/verify setup`"),
    );
    container.addSeparatorComponents(new SeparatorBuilder());
    container.addActionRowComponents(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId("panel:verify:setup").setLabel("⚙️ Set up").setStyle(ButtonStyle.Primary),
      ),
    );
    addBackButtonRow(container);
    addPanelFooter(container);
    return container;
  }

  const modeLine = cfg.verificationMode === "code" ? "🔑 Code (invite + code)" : "🔐 Captcha (image code)";
  const roleList = cfg.unverifiedRoleId
    ? `Verified: <@&${cfg.verifiedRoleId}>\nUnverified: <@&${cfg.unverifiedRoleId}>`
    : `Verified: <@&${cfg.verifiedRoleId}>\nUnverified: ไม่ได้ตั้ง`;
  const bannerLine = cfg.imageUrl ? "🖼️ มี banner" : "🖼️ ไม่มี banner";

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent("# 🔐 Verification"),
    new TextDisplayBuilder().setContent(
      `สถานะ: ✅ เปิดอยู่\nMode: ${modeLine}\n${roleList}\nChannel: <#${cfg.channelId}>\n${bannerLine}\nTitle: ${cfg.embedTitle}`,
    ),
  );
  container.addSeparatorComponents(new SeparatorBuilder());
  container.addActionRowComponents(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId("panel:verify:edit").setLabel("✏️ Edit").setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId("panel:verify:repost").setLabel("🔄 Re-post").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId("panel:verify:disable").setLabel("⛔ Disable").setStyle(ButtonStyle.Danger),
    ),
  );
  container.addSeparatorComponents(new SeparatorBuilder());

  addVerifySelectors(container, cfg.verificationMode);

  addBackButtonRow(container, "panel:refresh:verify");
  addPanelFooter(container);
  return container;
}

/** The mode, role and channel pickers of the verification panel. */
function addVerifySelectors(container: ContainerBuilder, mode: VerificationMode) {
  // Mode selector
  const modeSelect = new StringSelectMenuBuilder()
    .setCustomId("panel:verify:mode")
    .setPlaceholder("Verification mode");
  modeSelect.addOptions(
    new StringSelectMenuOptionBuilder().setLabel("🔐 Captcha (image code)").setValue("captcha").setDefault(mode === "captcha"),
    new StringSelectMenuOptionBuilder().setLabel("🔑 Code (invite + code)").setValue("code").setDefault(mode === "code"),
  );
  container.addActionRowComponents(
    new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(modeSelect),
  );

  // Verified + unverified role selectors share one row.
  const verifiedRoleSelect = new RoleSelectMenuBuilder()
    .setCustomId("panel:verify:role:verified")
    .setPlaceholder("Verified role")
    .setMinValues(1)
    .setMaxValues(1);
  const unverifiedRoleSelect = new RoleSelectMenuBuilder()
    .setCustomId("panel:verify:role:unverified")
    .setPlaceholder("Unverified role")
    .setMinValues(1)
    .setMaxValues(1);
  container.addActionRowComponents(
    new ActionRowBuilder<RoleSelectMenuBuilder>().addComponents(verifiedRoleSelect, unverifiedRoleSelect),
  );

  // Panel channel selector
  const channelSelect = new ChannelSelectMenuBuilder()
    .setCustomId("panel:verify:channel")
    .setPlaceholder("Panel channel")
    .setMinValues(1)
    .setMaxValues(1)
    .setChannelTypes([0]);
  container.addActionRowComponents(
    new ActionRowBuilder<ChannelSelectMenuBuilder>().addComponents(channelSelect),
  );
}

// ─── Protected Room panel ────────────────────────────────────────────────────
export async function buildProtectPanel(guildId: string, channelId?: string | null) {
  const container = new ContainerBuilder().setAccentColor(0xef4444);

  // List protected rooms in this guild (for the channel selector)
  const rooms = db
    .prepare(`SELECT channelId FROM protectedRooms WHERE guildId = ?`)
    .all(guildId) as { channelId: string }[];

  // Fetch channel names for nicer labels (best-effort)
  const nameMap = await fetchChannelNames(guildId);

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent("# 🔒 Protected Room"),
  );

  if (rooms.length === 0) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent("ยังไม่มี protected room — ใช้ `/protectroom setup` ใน channel ที่ต้องการ"),
    );
    container.addSeparatorComponents(new SeparatorBuilder());
    addBackButtonRow(container);
    addPanelFooter(container);
    return container;
  }

  addProtectRoomSelector(container, rooms, nameMap, channelId);

  // If a valid channelId is selected, show details + actions
  const selectedId = channelId ?? null;
  const room = selectedId ? (getProtectedRoom(guildId, selectedId) as ProtectedRoomRow | null) : null;
  if (!room || !selectedId) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent("เลือก channel จาก dropdown ด้านบน หรือใช้ `/protectroom setup`"),
    );
    container.addSeparatorComponents(new SeparatorBuilder());
    addBackButtonRow(container, "panel:refresh:protect");
    addPanelFooter(container);
    return container;
  }

  addProtectRoomDetails(container, room, selectedId);
  return container;
}

/** The channel names of a guild, for nicer select-menu labels. */
export async function fetchChannelNames(guildId: string): Promise<Map<string, string>> {
  const nameMap = new Map<string, string>();
  try {
    const { client } = await import("../client.js");
    const guild = await client.guilds.fetch(guildId);
    const channels = await guild.channels.fetch();
    for (const [id, ch] of channels) {
      if (ch?.name) nameMap.set(id, ch.name);
    }
  } catch {
    // ignore — fall back to channelId
  }
  return nameMap;
}

/** The dropdown that picks which protected room to show. */
function addProtectRoomSelector(
  container: ContainerBuilder,
  rooms: { channelId: string }[],
  nameMap: Map<string, string>,
  channelId?: string | null,
) {
  const select = new StringSelectMenuBuilder()
    .setCustomId("panel:protect:select")
    .setPlaceholder("เลือก protected room channel");
  const shown = rooms.slice(0, 25);
  for (const room of shown) {
    const name = nameMap.get(room.channelId) ?? room.channelId;
    select.addOptions(
      new StringSelectMenuOptionBuilder()
        .setLabel(`#${name}`.slice(0, 100))
        .setValue(room.channelId)
        .setDefault(room.channelId === channelId),
    );
  }
  if (rooms.length > 25) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`⚠️ แสดง 25/${rooms.length} channels (Discord จำกัด 25 ต่อ select menu)`),
    );
  }
  container.addActionRowComponents(
    new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select),
  );
}

/** The details and action buttons of the selected protected room. */
function addProtectRoomDetails(
  container: ContainerBuilder,
  room: ProtectedRoomRow,
  channelId: string,
) {
  const meta = PROTECT_ACTION_META[room.actionType as ProtectAction];
  const bannerLine = room.imageUrl ? "🖼️ มี banner" : "🖼️ ไม่มี banner";
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `Channel: <#${channelId}>\nAction: ${meta.displayName}\nTimeout: ${room.timeoutDuration ? room.timeoutDuration / 60000 + " นาที" : "-"}\nPunished: ${room.actionCount ?? 0}\n${bannerLine}`,
    ),
  );
  container.addSeparatorComponents(new SeparatorBuilder());
  const otherAction: ProtectAction = room.actionType === "ban" ? "timeout" : "ban";
  container.addActionRowComponents(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(`panel:protect:edit:${channelId}`).setLabel("✏️ Edit Banner").setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId(`panel:protect:action:${channelId}`).setLabel(`Switch to ${PROTECT_ACTION_META[otherAction].displayName}`).setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`panel:protect:timeout:${channelId}`).setLabel("⏱️ Timeout").setStyle(ButtonStyle.Secondary),
    ),
  );
  container.addActionRowComponents(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(`panel:protect:repost:${channelId}`).setLabel("🔄 Re-post").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`panel:protect:disable:${channelId}`).setLabel("⛔ Disable").setStyle(ButtonStyle.Danger),
    ),
  );
  container.addActionRowComponents(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId("panel:back").setLabel("⬅️ Back").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`panel:refresh:protect:${channelId}`).setLabel("🔄 Refresh").setStyle(ButtonStyle.Secondary),
    ),
  );
  addPanelFooter(container);
}

// ─── Status panel (overview) ─────────────────────────────────────────────────
export function buildStatusPanel(guildId: string) {
  const container = new ContainerBuilder().setAccentColor(0x3b82f6);
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent("# 📊 Server Status"),
  );

  const cfg = getVerificationConfig(guildId);
  const vLine = cfg
    ? `🔐 Verification: ✅ เปิด (${cfg.verificationMode})`
    : "🔐 Verification: ❌ ปิด";

  const protectedCount = countRows(`SELECT COUNT(*) AS c FROM protectedRooms WHERE guildId = ?`, guildId);
  const alertCount = countRows(`SELECT COUNT(*) AS c FROM alerts WHERE guildId = ?`, guildId);
  const executorCount = countRows(
    `SELECT COUNT(*) AS c FROM executorChatStatusChannels WHERE guildId = ? AND enabled = 1`,
    guildId,
  );

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `${vLine}\n🔒 Protected Rooms: ${protectedCount}\n📡 Roblox Alerts: ${alertCount}\n🤖 Executor Status: ${executorCount} channels`,
    ),
  );
  container.addSeparatorComponents(new SeparatorBuilder());
  container.addActionRowComponents(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId("panel:verify").setLabel("🔐 Verification").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId("panel:protect").setLabel("🔒 Protected Room").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId("panel:alerts").setLabel("📡 Alerts").setStyle(ButtonStyle.Secondary),
    ),
  );
  container.addActionRowComponents(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId("panel:executor").setLabel("🤖 Executor").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId("panel:join").setLabel("👋 Join Alert").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId("panel:config").setLabel("⚙️ Config").setStyle(ButtonStyle.Secondary),
    ),
  );
  addBackButtonRow(container, "panel:refresh:status");
  addPanelFooter(container);
  return container;
}

/** Count the rows a `SELECT COUNT(*)` query returns. */
function countRows(sql: string, guildId: string): number {
  const row = db.prepare(sql).get(guildId) as { c: number } | undefined;
  return row?.c ?? 0;
}

// ─── Coming soon stub ────────────────────────────────────────────────────────
export function buildComingSoonPanel(title: string, hint?: string) {
  const container = new ContainerBuilder().setAccentColor(0x6b7280);
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(`# ${title}`),
    new TextDisplayBuilder().setContent("🚧 กำลังพัฒนา"),
  );
  if (hint) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(hint),
    );
  }
  container.addSeparatorComponents(new SeparatorBuilder());
  container.addActionRowComponents(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId("panel:back").setLabel("⬅️ Back").setStyle(ButtonStyle.Secondary),
    ),
  );
  addPanelFooter(container);
  return container;
}

// ─── Edit modal: Verification ────────────────────────────────────────────────
export function buildVerifyEditModal(cfg: ReturnType<typeof getVerificationConfig>) {
  const modal = new ModalBuilder()
    .setCustomId("panel:verify:edit:modal")
    .setTitle("Edit Verification Panel");

  modal.addComponents(
    textInputRow({
      customId: "title",
      label: "Panel title",
      required: true,
      maxLength: 100,
      value: cfg?.embedTitle ?? "Verify yourself",
    }),
    textInputRow({
      customId: "description",
      label: "Panel description",
      required: false,
      maxLength: 500,
      value: cfg?.embedDescription ?? "",
      style: TextInputStyle.Paragraph,
    }),
    textInputRow({
      customId: "success",
      label: "Success message ({server})",
      required: false,
      maxLength: 200,
      value: cfg?.successMessage ?? "You're verified. Welcome to {server}!",
    }),
    textInputRow({
      customId: "banner",
      label: "Banner URL (หรือ 'clear')",
      required: false,
      maxLength: 500,
      value: cfg?.imageUrl ?? "",
    }),
    textInputRow({
      customId: "unverified",
      label: "Unverified role ID (หรือ 'clear')",
      required: false,
      maxLength: 30,
      value: cfg?.unverifiedRoleId ?? "",
    }),
  );
  return modal;
}

// ─── Setup picker + modal: Verification (not configured yet) ─────────────────

/** Role, channel and mode are picked before the modal — modals cannot hold selects. */
export function buildVerifySetupPicker(
  currentChannelId?: string | null,
  draft: VerifyDraft = {},
): ContainerBuilder {
  const container = new ContainerBuilder().setAccentColor(0x22c55e);
  const channelId = draft.channelId ?? currentChannelId;
  const mode = draft.mode ?? "captcha";
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `# ⚙️ Set up Verification\nเลือก Verified role, Panel channel และ Mode ด้านล่าง แล้วกด **Continue**${
        channelId ? `\nChannel ปัจจุบัน: <#${channelId}>` : ""
      }`,
    ),
  );
  container.addSeparatorComponents(new SeparatorBuilder());
  container.addActionRowComponents(
    new ActionRowBuilder<RoleSelectMenuBuilder>().addComponents(
      new RoleSelectMenuBuilder()
        .setCustomId("panel:verify:setup:role")
        .setPlaceholder("Verified role")
        .setMinValues(1)
        .setMaxValues(1),
    ),
  );
  container.addActionRowComponents(
    new ActionRowBuilder<ChannelSelectMenuBuilder>().addComponents(
      new ChannelSelectMenuBuilder()
        .setCustomId("panel:verify:setup:channel")
        .setPlaceholder("Panel channel")
        .setMinValues(1)
        .setMaxValues(1)
        .setChannelTypes([0]),
    ),
  );
  const modeSelect = new StringSelectMenuBuilder()
    .setCustomId("panel:verify:setup:mode")
    .setPlaceholder("Verification mode");
  modeSelect.addOptions(
    new StringSelectMenuOptionBuilder()
      .setLabel("🔐 Captcha (image code)")
      .setValue("captcha")
      .setDefault(mode === "captcha"),
    new StringSelectMenuOptionBuilder()
      .setLabel("🔑 Code (invite + code)")
      .setValue("code")
      .setDefault(mode === "code"),
  );
  container.addActionRowComponents(
    new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(modeSelect),
  );
  container.addActionRowComponents(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId("panel:verify:setup:continue")
        .setLabel("✅ Continue")
        .setStyle(ButtonStyle.Success)
        .setDisabled(!draft.roleId),
    ),
  );
  addBackButtonRow(container);
  addPanelFooter(container);
  return container;
}

export function buildVerifySetupModal() {
  const modal = new ModalBuilder()
    .setCustomId("panel:verify:setup:modal")
    .setTitle("Set up Verification");

  modal.addComponents(
    textInputRow({ customId: "title", label: "Panel title", required: false, maxLength: 100 }),
    textInputRow({
      customId: "description",
      label: "Panel description",
      required: false,
      maxLength: 500,
      style: TextInputStyle.Paragraph,
    }),
  );
  return modal;
}
