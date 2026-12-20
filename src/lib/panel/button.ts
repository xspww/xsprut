import { MessageFlags, ModalBuilder, type ButtonInteraction } from "discord.js";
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
import {
  sendProtectRoomNotice,
  updateProtectNoticeMessageId,
  type ProtectAction,
} from "../protectRoom";
import {
  buildMainMenu,
  buildProtectPanel,
  buildVerifyEditModal,
  buildVerifyPublicContainer,
  buildVerifyPanel,
  buildVerifySetupModal,
  buildVerifySetupPicker,
} from "./builders";
import { getVerifyDraft, setVerifyDraft } from "./draft";
import { findPanelSection, findPanelSectionByRefresh, type PanelContext } from "./sections";
import { handleAlertsButton } from "./sections/alerts";
import { handleExecutorButton } from "./sections/executor";
import { handleJoinButton } from "./sections/join";
import { handleCleanupButton } from "./sections/cleanup";
import {
  buildConfirmPanel,
  deleteMessageQuietly,
  deny,
  fetchPanelChannel,
  isAdmin,
  textInputRow,
  updatePanel,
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
  const ctx: PanelContext = {
    guildId,
    channelId: interaction.channelId,
    client: interaction.client,
  };

  if (await handleNavigationButton(interaction, ctx, customId)) return;
  if (await handleVerifyButton(interaction, ctx, customId)) return;
  if (await handleProtectButton(interaction, guildId, customId)) return;
  if (await handleAlertsButton(interaction, ctx)) return;
  if (await handleExecutorButton(interaction, ctx)) return;
  if (await handleJoinButton(interaction, ctx)) return;
  if (await handleCleanupButton(interaction, ctx)) return;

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
  ctx: PanelContext,
  customId: string,
): Promise<boolean> {
  if (customId === "panel:main" || customId === "panel:back") {
    await updatePanel(interaction, buildMainMenu());
    return true;
  }

  if (await handleRefreshButton(interaction, ctx, customId)) return true;
  if (await handleCategoryButton(interaction, ctx, customId)) return true;

  return false;
}

/**
 * The refresh buttons — they re-render the view the user is already on.
 *
 * Returns true when the button was handled.
 */
async function handleRefreshButton(
  interaction: ButtonInteraction,
  ctx: PanelContext,
  customId: string,
): Promise<boolean> {
  if (customId === "panel:refresh") {
    await updatePanel(interaction, buildMainMenu());
    return true;
  }
  // Protected rooms keep a per-channel refresh id (panel:refresh:protect:<id>).
  if (customId === "panel:refresh:protect" || customId.startsWith("panel:refresh:protect:")) {
    const channelId = customId.split(":")[3] || null;
    await updatePanel(interaction, await buildProtectPanel(ctx.guildId, channelId));
    return true;
  }
  const section = findPanelSectionByRefresh(customId);
  if (section) {
    await updatePanel(interaction, await section.build(ctx));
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
  ctx: PanelContext,
  customId: string,
): Promise<boolean> {
  const section = findPanelSection(customId);
  if (section) {
    await updatePanel(interaction, await section.build(ctx));
    return true;
  }
  return false;
}

/**
 * The verification buttons: edit, re-post and disable.
 *
 * Returns true when the button was handled.
 */
async function handleVerifyButton(
  interaction: ButtonInteraction,
  ctx: PanelContext,
  customId: string,
): Promise<boolean> {
  const guildId = ctx.guildId;
  if (customId === "panel:verify:setup") {
    setVerifyDraft(guildId, interaction.user.id, {
      channelId: interaction.channelId ?? undefined,
      mode: "captcha",
    });
    await updatePanel(
      interaction,
      buildVerifySetupPicker(interaction.channelId, getVerifyDraft(guildId, interaction.user.id)),
    );
    return true;
  }
  if (customId === "panel:verify:setup:continue") {
    await interaction.showModal(buildVerifySetupModal());
    return true;
  }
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
      const newId = await sendProtectRoomNotice(
        channel,
        newAction,
        imageUrl,
        fresh?.actionCount ?? 0,
      );
      if (newId) updateProtectNoticeMessageId(guildId, channelId, newId);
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
  const newId = await sendProtectRoomNotice(
    channel,
    room.actionType,
    room.imageUrl,
    room.actionCount ?? 0,
  );
  if (newId) updateProtectNoticeMessageId(guildId, channelId, newId);
  await interaction.reply({
    content: newId ? "✅ Re-post สำเร็จ" : "❌ Re-post ไม่สำเร็จ",
    flags: MessageFlags.Ephemeral,
  });
}

