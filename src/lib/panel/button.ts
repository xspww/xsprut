import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MessageFlags,
  ModalBuilder,
  SeparatorBuilder,
  TextDisplayBuilder,
  type ButtonInteraction,
} from "discord.js";
import db from "../db";
import logger from "../logger";
import { getProtectedRoom, invalidateProtectedRoom } from "../dbCache";
import {
  deleteInviteCodesForGuild,
  disableVerificationConfig,
  getVerificationConfig,
  updatePanelMessageId,
} from "../verifyManager";
import { deleteLocalPanelImage, panelImageFilesForPost } from "../panelImage";
import { buildProtectRoomNoticeComponents, type ProtectAction } from "../protectRoom";
import {
  buildComingSoonPanel,
  buildMainMenu,
  buildProtectPanel,
  buildStatusPanel,
  buildVerifyEditModal,
  buildVerifyPublicContainer,
  buildVerifyPanel,
} from "./builders";
import {
  deleteMessageQuietly,
  deny,
  fetchPanelChannel,
  isAdmin,
  textInputRow,
  updatePanel,
  type PanelMessageChannel,
  type ProtectedRoomRow,
} from "./shared";

/** The panel's buttons. */

export async function handlePanelButton(interaction: ButtonInteraction) {
  if (!isAdmin(interaction)) {
    await deny(interaction);
    return;
  }
  const guildId = interaction.guildId;
  if (!guildId) {
    await interaction.reply({ content: "❌ ใช้ได้เฉพาะใน server", flags: MessageFlags.Ephemeral });
    return;
  }

  const customId = interaction.customId;

  if (await handleNavigationButton(interaction, guildId, customId)) return;
  if (await handleVerifyButton(interaction, guildId, customId)) return;
  if (await handleProtectButton(interaction, guildId, customId)) return;

  // Unknown
  await interaction.reply({ content: "❌ ปุ่มไม่รู้จัก", flags: MessageFlags.Ephemeral });
}

/**
 * The navigation buttons: main menu, refresh and category pages.
 *
 * Returns true when the button was handled.
 */
async function handleNavigationButton(
  interaction: ButtonInteraction,
  guildId: string,
  customId: string,
): Promise<boolean> {
  // Main menu
  if (customId === "panel:main" || customId === "panel:back") {
    await updatePanel(interaction, buildMainMenu());
    return true;
  }

  if (await handleRefreshButton(interaction, guildId, customId)) return true;
  if (await handleCategoryButton(interaction, guildId, customId)) return true;

  return false;
}

/**
 * The refresh buttons — they re-render the view the user is already on.
 *
 * Returns true when the button was handled.
 */
async function handleRefreshButton(
  interaction: ButtonInteraction,
  guildId: string,
  customId: string,
): Promise<boolean> {
  if (customId === "panel:refresh") {
    await updatePanel(interaction, buildMainMenu());
    return true;
  }
  if (customId === "panel:refresh:verify") {
    await updatePanel(interaction, buildVerifyPanel(guildId));
    return true;
  }
  if (customId.startsWith("panel:refresh:protect")) {
    const parts = customId.split(":");
    const channelId = parts[3] || null;
    await updatePanel(interaction, await buildProtectPanel(guildId, channelId));
    return true;
  }
  if (customId === "panel:refresh:status") {
    await updatePanel(interaction, buildStatusPanel(guildId));
    return true;
  }
  return false;
}

/**
 * The category buttons — they open a section of the panel.
 *
 * Returns true when the button was handled.
 */
async function handleCategoryButton(
  interaction: ButtonInteraction,
  guildId: string,
  customId: string,
): Promise<boolean> {
  if (customId === "panel:verify") {
    await updatePanel(interaction, buildVerifyPanel(guildId));
    return true;
  }
  if (customId === "panel:protect") {
    const channelId = interaction.channelId;
    await updatePanel(interaction, await buildProtectPanel(guildId, channelId));
    return true;
  }
  if (customId === "panel:status") {
    await updatePanel(interaction, buildStatusPanel(guildId));
    return true;
  }

  const info = COMING_SOON_PANELS[customId];
  if (info) {
    await updatePanel(interaction, buildComingSoonPanel(info.title, info.hint));
    return true;
  }
  return false;
}

/** The sections that only point at the slash command that does the work. */
const COMING_SOON_PANELS: Record<string, { title: string; hint: string }> = {
  "panel:alerts": { title: "📡 Roblox Alerts", hint: "ใช้ `/robloxalert add` `/robloxalert remove` `/robloxalert list`" },
  "panel:executor": { title: "🤖 Executor Status", hint: "ใช้ `/executorStatus track add|remove|edit` `/executorStatus config`" },
  "panel:join": { title: "👋 Join Alert", hint: "ใช้ `/joinalert enable|disable|setchannel|setmessage`" },
  "panel:config": { title: "⚙️ General Config", hint: "ใช้ `/config`" },
  "panel:cleanup": { title: "🧹 Cleanup", hint: "ใช้ `/cleanup`" },
};

/**
 * The verification buttons: edit, re-post and disable.
 *
 * Returns true when the button was handled.
 */
async function handleVerifyButton(
  interaction: ButtonInteraction,
  guildId: string,
  customId: string,
): Promise<boolean> {
  if (customId === "panel:verify:edit") {
    const cfg = getVerificationConfig(guildId);
    const modal = buildVerifyEditModal(cfg);
    await interaction.showModal(modal);
    return true;
  }
  if (customId === "panel:verify:repost") {
    await repostVerifyPanel(interaction, guildId);
    return true;
  }
  if (customId === "panel:verify:disable") {
    await updatePanel(interaction, buildVerifyDisableConfirm());
    return true;
  }
  if (customId === "panel:verify:disable:confirm") {
    await disableVerify(interaction, guildId);
    return true;
  }
  return false;
}

/** A red confirmation card with confirm/cancel buttons. */
function buildConfirmPanel(options: {
  title: string;
  body: string;
  confirmCustomId: string;
  cancelCustomId: string;
}) {
  const container = new ContainerBuilder().setAccentColor(0xef4444);
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(options.title),
    new TextDisplayBuilder().setContent(options.body),
  );
  container.addSeparatorComponents(new SeparatorBuilder());
  container.addActionRowComponents(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(options.confirmCustomId).setLabel("✅ ยืนยันปิด").setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId(options.cancelCustomId).setLabel("❌ ยกเลิก").setStyle(ButtonStyle.Secondary),
    ),
  );
  return container;
}

/** The "turn verification off" confirmation card. */
function buildVerifyDisableConfirm() {
  return buildConfirmPanel({
    title: "# ⛔ ยืนยันการปิด Verification",
    body: "ระบบ verification จะถูกปิด แต่ config จะยังอยู่ (เปิดใหม่ได้)",
    confirmCustomId: "panel:verify:disable:confirm",
    cancelCustomId: "panel:verify",
  });
}

/** Delete the old public panel message and post a fresh one. */
async function repostVerifyPanel(interaction: ButtonInteraction, guildId: string) {
  const cfg = getVerificationConfig(guildId);
  if (!cfg) {
    await interaction.reply({ content: "❌ ยังไม่ได้ตั้งค่า", flags: MessageFlags.Ephemeral });
    return;
  }
  const channel = await fetchPanelChannel(interaction.client, cfg.channelId);
  if (!channel?.isSendable()) {
    await interaction.reply({ content: "❌ ไม่สามารถส่งข้อความได้", flags: MessageFlags.Ephemeral });
    return;
  }
  await deleteMessageQuietly(channel, cfg.panelMessageId);
  const newContainer = buildVerifyPublicContainer({
    embedTitle: cfg.embedTitle,
    embedDescription: cfg.embedDescription,
    mode: cfg.verificationMode,
    imageUrl: cfg.imageUrl,
  });
  try {
    const sent = await channel.send({
      components: [newContainer],
      files: panelImageFilesForPost(cfg.imageUrl),
      flags: MessageFlags.IsComponentsV2,
    });
    updatePanelMessageId(guildId, sent.id);
    await interaction.reply({ content: "✅ Re-post สำเร็จ", flags: MessageFlags.Ephemeral });
  } catch (e) {
    logger.error("[PANEL] verify repost failed:", e);
    await interaction.reply({ content: "❌ Re-post ไม่สำเร็จ", flags: MessageFlags.Ephemeral });
  }
}

/** Turn verification off and remove the public panel message. */
async function disableVerify(interaction: ButtonInteraction, guildId: string) {
  const cfg = getVerificationConfig(guildId);
  if (cfg?.panelMessageId && cfg.channelId) {
    const channel = await fetchPanelChannel(interaction.client, cfg.channelId);
    await deleteMessageQuietly(channel, cfg.panelMessageId);
  }
  disableVerificationConfig(guildId);
  deleteInviteCodesForGuild(guildId);
  await updatePanel(interaction, buildVerifyPanel(guildId));
  await interaction.followUp({ content: "✅ Verification ถูกปิดแล้ว", flags: MessageFlags.Ephemeral });
}

/**
 * The protected-room buttons: edit banner, switch action, timeout, re-post
 * and disable.
 *
 * Returns true when the button was handled.
 */
async function handleProtectButton(
  interaction: ButtonInteraction,
  guildId: string,
  customId: string,
): Promise<boolean> {
  const action = protectButtonAction(customId);
  if (!action) return false;

  switch (action.kind) {
    case "edit":
      await showProtectBannerModal(interaction, action.channelId);
      return true;
    case "switch-action":
      await switchProtectAction(interaction, guildId, action.channelId);
      return true;
    case "timeout":
      await openTimeoutModal(interaction, guildId, action.channelId);
      return true;
    case "disable-confirm":
      await disableProtectRoom(interaction, guildId, action.channelId);
      return true;
    case "disable":
      await updatePanel(interaction, buildProtectDisableConfirm(action.channelId));
      return true;
    case "repost":
      await repostProtectNotice(interaction, guildId, action.channelId);
      return true;
  }
}

/** What a protected-room button asks the panel to do. */
export type ProtectButtonAction =
  | { kind: "edit"; channelId: string }
  | { kind: "switch-action"; channelId: string }
  | { kind: "timeout"; channelId: string }
  | { kind: "disable-confirm"; channelId: string }
  | { kind: "disable"; channelId: string }
  | { kind: "repost"; channelId: string };

/**
 * Which protected-room action a button customId asks for.
 *
 * The order matters: "panel:protect:disable:" is a prefix of
 * "panel:protect:disable:confirm:", so the confirm button has to be matched
 * first. The other way round the confirm button only re-shows the
 * confirmation card and the room is never actually turned off.
 */
export function protectButtonAction(customId: string): ProtectButtonAction | null {
  if (customId.startsWith("panel:protect:disable:confirm:")) {
    return { kind: "disable-confirm", channelId: customId.split(":")[4] ?? "" };
  }
  if (customId.startsWith("panel:protect:disable:")) {
    return { kind: "disable", channelId: customId.split(":")[3] ?? "" };
  }
  if (customId.startsWith("panel:protect:edit:")) {
    return { kind: "edit", channelId: customId.split(":")[3] ?? "" };
  }
  if (customId.startsWith("panel:protect:action:")) {
    return { kind: "switch-action", channelId: customId.split(":")[3] ?? "" };
  }
  if (customId.startsWith("panel:protect:timeout:")) {
    return { kind: "timeout", channelId: customId.split(":")[3] ?? "" };
  }
  if (customId.startsWith("panel:protect:repost:")) {
    return { kind: "repost", channelId: customId.split(":")[3] ?? "" };
  }
  return null;
}

/** Open the modal that edits the protected-room banner. */
async function showProtectBannerModal(interaction: ButtonInteraction, channelId: string) {
  const modal = new ModalBuilder()
    .setCustomId(`panel:protect:edit:modal:${channelId}`)
    .setTitle("Edit Protected Room Banner");
  modal.addComponents(
    textInputRow({
      customId: "banner",
      label: "Banner URL (หรือ 'clear')",
      required: false,
      maxLength: 500,
    }),
  );
  await interaction.showModal(modal);
}

/** The "turn the protected room off" confirmation card. */
function buildProtectDisableConfirm(channelId: string) {
  return buildConfirmPanel({
    title: "# ⛔ ยืนยันการปิด Protected Room",
    body: `Channel <#${channelId}> จะถูกยกเลิกการป้องกัน`,
    confirmCustomId: `panel:protect:disable:confirm:${channelId}`,
    cancelCustomId: `panel:refresh:protect:${channelId}`,
  });
}

/** Flip a protected room between ban and timeout, and repaint the notice. */
async function switchProtectAction(
  interaction: ButtonInteraction,
  guildId: string,
  channelId: string,
) {
  const room = getProtectedRoom(guildId, channelId) as ProtectedRoomRow | null;
  if (!room) {
    await interaction.reply({ content: "❌ ไม่พบ protected room", flags: MessageFlags.Ephemeral });
    return;
  }
  const newAction: ProtectAction = room.actionType === "ban" ? "timeout" : "ban";
  db.prepare(`UPDATE protectedRooms SET actionType = ? WHERE guildId = ? AND channelId = ?`).run(
    newAction,
    guildId,
    channelId,
  );
  invalidateProtectedRoom(guildId, channelId);

  // Re-post notice with new action
  const channel = await fetchPanelChannel(interaction.client, channelId);
  if (channel?.isSendable()) {
    await deleteMessageQuietly(channel, room.noticeMessageId);
    try {
      const fresh = db
        .prepare(`SELECT actionCount, imageUrl FROM protectedRooms WHERE guildId = ? AND channelId = ?`)
        .get(guildId, channelId) as { actionCount: number; imageUrl: string | null } | undefined;
      const imageUrl = fresh?.imageUrl ?? room.imageUrl;
      const newId = await sendProtectNotice(channel, newAction, fresh?.actionCount ?? 0, imageUrl);
      if (newId) {
        db.prepare(`UPDATE protectedRooms SET noticeMessageId = ? WHERE guildId = ? AND channelId = ?`).run(
          newId,
          guildId,
          channelId,
        );
        invalidateProtectedRoom(guildId, channelId);
      }
    } catch (e) {
      logger.warn(`[PANEL] re-post after action switch failed: ${e}`);
    }
  }

  await updatePanel(interaction, await buildProtectPanel(guildId, channelId));
}

/** Open the modal that asks for the timeout duration in minutes. */
async function openTimeoutModal(
  interaction: ButtonInteraction,
  guildId: string,
  channelId: string,
) {
  const room = getProtectedRoom(guildId, channelId) as ProtectedRoomRow | null;
  const currentMin = room?.timeoutDuration ? Math.round(room.timeoutDuration / 60000) : 10;
  const modal = new ModalBuilder()
    .setCustomId(`panel:protect:timeout:modal:${channelId}`)
    .setTitle("Set Timeout Duration");
  modal.addComponents(
    textInputRow({
      customId: "minutes",
      label: "Timeout (นาที)",
      required: true,
      maxLength: 6,
      value: String(currentMin),
    }),
  );
  await interaction.showModal(modal);
}

/** Turn the protected room off and delete its notice message. */
async function disableProtectRoom(
  interaction: ButtonInteraction,
  guildId: string,
  channelId: string,
) {
  const existing = db
    .prepare(`SELECT noticeMessageId, imageUrl FROM protectedRooms WHERE guildId = ? AND channelId = ?`)
    .get(guildId, channelId) as { noticeMessageId: string | null; imageUrl: string | null } | undefined;
  if (existing?.noticeMessageId) {
    const channel = await fetchPanelChannel(interaction.client, channelId);
    await deleteMessageQuietly(channel, existing.noticeMessageId);
  }
  db.prepare(`DELETE FROM protectedRooms WHERE guildId = ? AND channelId = ?`).run(guildId, channelId);
  invalidateProtectedRoom(guildId, channelId);
  if (existing?.imageUrl) deleteLocalPanelImage(existing.imageUrl);
  await updatePanel(interaction, await buildProtectPanel(guildId));
  await interaction.followUp({ content: "✅ Protected room ถูกปิดแล้ว", flags: MessageFlags.Ephemeral });
}

/** Delete the protected-room notice and post a fresh one. */
async function repostProtectNotice(
  interaction: ButtonInteraction,
  guildId: string,
  channelId: string,
) {
  const room = getProtectedRoom(guildId, channelId) as ProtectedRoomRow | null;
  if (!room) {
    await interaction.reply({ content: "❌ ไม่พบ protected room", flags: MessageFlags.Ephemeral });
    return;
  }
  const channel = await fetchPanelChannel(interaction.client, channelId);
  if (!channel?.isSendable()) {
    await interaction.reply({ content: "❌ ไม่สามารถส่งข้อความได้", flags: MessageFlags.Ephemeral });
    return;
  }

  // delete old notice
  await deleteMessageQuietly(channel, room.noticeMessageId);
  const newId = await sendProtectNotice(channel, room.actionType, room.actionCount ?? 0, room.imageUrl);
  if (newId) {
    db.prepare(`UPDATE protectedRooms SET noticeMessageId = ? WHERE guildId = ? AND channelId = ?`).run(
      newId,
      guildId,
      channelId,
    );
    invalidateProtectedRoom(guildId, channelId);
  }
  await interaction.reply({
    content: newId ? "✅ Re-post สำเร็จ" : "❌ Re-post ไม่สำเร็จ",
    flags: MessageFlags.Ephemeral,
  });
}

/** Post a protected-room notice. Returns the message id, or null on failure. */
async function sendProtectNotice(
  channel: PanelMessageChannel,
  actionType: ProtectAction,
  actionCount: number,
  imageUrl: string | null,
): Promise<string | null> {
  if (!channel.isSendable()) return null;
  try {
    const msg = await channel.send({
      components: buildProtectRoomNoticeComponents(actionType, actionCount, imageUrl),
      files: panelImageFilesForPost(imageUrl),
      flags: MessageFlags.IsComponentsV2,
    });
    return msg.id;
  } catch (error) {
    logger.warn("[PANEL] failed to post protect notice:", error);
    return null;
  }
}
