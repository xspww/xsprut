import { MessageFlags, type ModalSubmitInteraction } from "discord.js";
import db from "../db";
import { getProtectedRoom, invalidateProtectedRoom } from "../dbCache";
import {
  deleteInviteCodesForGuild,
  getVerificationConfig,
  saveVerificationConfig,
  updatePanelMessageId,
  type VerificationConfig,
  type VerificationMode,
} from "../verifyManager";
import { deleteLocalPanelImage, panelImageFilesForPost } from "../panelImage";
import { sendProtectRoomNotice, updateProtectNoticeMessageId } from "../protectRoom";
import { buildProtectPanel, buildVerifyPublicContainer, buildVerifyPanel } from "./builders";
import { handleAlertsModal } from "./sections/alerts";
import { handleJoinModal } from "./sections/join";
import type { PanelContext } from "./sections";
import {
  deleteMessageQuietly,
  deny,
  editPanelMessage,
  fetchPanelChannel,
  isAdmin,
  type ProtectedRoomRow,
} from "./shared";

/** The panel's modals: the verification editor and the protected-room forms. */

export async function handlePanelModal(interaction: ModalSubmitInteraction) {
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

  if (customId === "panel:verify:edit:modal") {
    await saveVerifyEditModal(interaction, guildId);
    return;
  }
  if (customId.startsWith("panel:protect:edit:modal:")) {
    await saveProtectBannerModal(interaction, guildId, customId.split(":")[4]);
    return;
  }
  if (customId.startsWith("panel:protect:timeout:modal:")) {
    await saveProtectTimeoutModal(interaction, guildId, customId.split(":")[4]);
    return;
  }
  if (customId === "panel:verify:setup:modal") {
    await saveVerifySetupModal(interaction, ctx);
    return;
  }
  if (await handleAlertsModal(interaction, ctx)) return;
  if (await handleJoinModal(interaction, ctx)) return;

  await interaction.reply({ content: "❌ Modal ไม่รู้จัก", flags: MessageFlags.Ephemeral });
}

/** The verification editor — title, description, success message and banner. */
async function saveVerifyEditModal(interaction: ModalSubmitInteraction, guildId: string) {
  const cfg = getVerificationConfig(guildId);
  if (!cfg) {
    await interaction.reply({ content: "❌ ยังไม่ได้ตั้งค่า", flags: MessageFlags.Ephemeral });
    return;
  }

  const title = interaction.fields.getTextInputValue("title").trim();
  const description = interaction.fields.getTextInputValue("description").trim();
  const success = interaction.fields.getTextInputValue("success").trim();
  const bannerRaw = interaction.fields.getTextInputValue("banner").trim();
  const unverifiedRaw = interaction.fields.getTextInputValue("unverified").trim();

  if (!title) {
    await interaction.reply({ content: "❌ Title ห้ามว่าง", flags: MessageFlags.Ephemeral });
    return;
  }

  // Resolve banner
  const nextImage = await resolveBannerValue(interaction, bannerRaw, cfg.imageUrl);
  if (nextImage === undefined) return;

  // Resolve unverified role
  const nextUnverified = await resolveUnverifiedRoleValue(
    interaction,
    unverifiedRaw,
    cfg.unverifiedRoleId,
  );
  if (nextUnverified === undefined) return;

  // Save config (reuse saveVerificationConfig)
  saveVerificationConfig({
    ...cfg,
    unverifiedRoleId: nextUnverified,
    embedTitle: title,
    embedDescription: description || cfg.embedDescription,
    successMessage: success || cfg.successMessage,
    imageUrl: nextImage,
  });

  // Rebuild + update the public panel message
  await refreshPublicVerifyMessage(interaction, guildId, cfg, {
    title,
    description: description || cfg.embedDescription,
    imageUrl: nextImage,
  });

  if (cfg.imageUrl && cfg.imageUrl !== nextImage) {
    deleteLocalPanelImage(cfg.imageUrl);
  }

  await editPanelMessage(interaction, [buildVerifyPanel(guildId)]);
  await interaction.reply({ content: "✅ Verification config อัปเดตแล้ว", flags: MessageFlags.Ephemeral });
}

/** Set verification up from the panel's setup modal. */
async function saveVerifySetupModal(interaction: ModalSubmitInteraction, ctx: PanelContext) {
  const verifiedRoleId = interaction.fields.getTextInputValue("verifiedRole").trim();
  if (!/^\d{15,20}$/.test(verifiedRoleId)) {
    await interaction.reply({ content: "❌ Verified role ID ต้องเป็นตัวเลข", flags: MessageFlags.Ephemeral });
    return;
  }
  const modeRaw = interaction.fields.getTextInputValue("mode").trim().toLowerCase();
  if (modeRaw !== "captcha" && modeRaw !== "code") {
    await interaction.reply({ content: "❌ Mode ต้องเป็น captcha หรือ code", flags: MessageFlags.Ephemeral });
    return;
  }
  const mode: VerificationMode = modeRaw;
  const channelId = interaction.fields.getTextInputValue("channelId").trim() || ctx.channelId || "";
  if (!/^\d{15,20}$/.test(channelId)) {
    await interaction.reply({ content: "❌ Channel ID ต้องเป็นตัวเลข", flags: MessageFlags.Ephemeral });
    return;
  }
  const title = interaction.fields.getTextInputValue("title").trim() || "Verify yourself";
  const description =
    interaction.fields.getTextInputValue("description").trim() ||
    (mode === "code"
      ? "Click the button below and enter the code that came with your invite."
      : "Click the button below and solve the short captcha to unlock the server.");

  const channel = await fetchPanelChannel(interaction.client, channelId);
  if (!channel?.isSendable()) {
    await interaction.reply({ content: "❌ ไม่สามารถส่งข้อความใน channel นั้นได้", flags: MessageFlags.Ephemeral });
    return;
  }

  saveVerificationConfig({
    guildId: ctx.guildId,
    channelId,
    verifiedRoleId,
    unverifiedRoleId: null,
    embedTitle: title,
    embedDescription: description,
    successMessage: "You're verified. Welcome to {server}!",
    imageUrl: null,
    verificationMode: mode,
    createdAt: Date.now(),
  });
  if (mode !== "code") deleteInviteCodesForGuild(ctx.guildId);

  const container = buildVerifyPublicContainer({ embedTitle: title, embedDescription: description, mode, imageUrl: null });
  try {
    const sent = await channel.send({
      components: [container],
      files: panelImageFilesForPost(null),
      flags: MessageFlags.IsComponentsV2,
    });
    updatePanelMessageId(ctx.guildId, sent.id);
  } catch (e) {
    await interaction.reply({
      content: `⚠️ บันทึก config แล้วแต่โพสต์ panel ไม่สำเร็จ: ${String(e)}`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await editPanelMessage(interaction, [buildVerifyPanel(ctx.guildId)]);
  await interaction.reply({ content: `✅ ตั้งค่า Verification แล้ว (${mode})`, flags: MessageFlags.Ephemeral });
}

/**
 * Resolve the banner field to a URL or null.
 *
 * Returns undefined when the value was rejected — the reply has been sent.
 */
async function resolveBannerValue(
  interaction: ModalSubmitInteraction,
  bannerRaw: string,
  current: string | null,
): Promise<string | null | undefined> {
  if (bannerRaw.toLowerCase() === "clear") return null;
  if (!bannerRaw) return current;
  if (!/^https?:\/\//i.test(bannerRaw)) {
    await interaction.reply({
      content: "❌ Banner ต้องเป็น URL (https://...) หรือ 'clear'",
      flags: MessageFlags.Ephemeral,
    });
    return undefined;
  }
  return bannerRaw;
}

/**
 * Resolve the unverified-role field to a role id or null.
 *
 * Returns undefined when the value was rejected — the reply has been sent.
 */
async function resolveUnverifiedRoleValue(
  interaction: ModalSubmitInteraction,
  unverifiedRaw: string,
  current: string | null,
): Promise<string | null | undefined> {
  if (unverifiedRaw.toLowerCase() === "clear") return null;
  if (!unverifiedRaw) return current;
  if (!/^\d{15,20}$/.test(unverifiedRaw)) {
    await interaction.reply({
      content: "❌ Unverified role ต้องเป็น role ID (ตัวเลข) หรือ 'clear'",
      flags: MessageFlags.Ephemeral,
    });
    return undefined;
  }
  return unverifiedRaw;
}

/**
 * Repaint the public verification message.
 *
 * A changed banner cannot be added to an existing message, so the message is
 * re-posted instead of edited.
 */
async function refreshPublicVerifyMessage(
  interaction: ModalSubmitInteraction,
  guildId: string,
  cfg: VerificationConfig,
  next: { title: string; description: string; imageUrl: string | null },
) {
  const channel = await fetchPanelChannel(interaction.client, cfg.channelId);
  if (!channel?.isSendable()) return;

  const bannerChanged = next.imageUrl !== cfg.imageUrl;
  const newContainer = buildVerifyPublicContainer({
    embedTitle: next.title,
    embedDescription: next.description,
    mode: cfg.verificationMode,
    imageUrl: next.imageUrl,
  });

  if (!cfg.panelMessageId) {
    const sent = await channel.send({
      components: [newContainer],
      files: panelImageFilesForPost(next.imageUrl),
      flags: MessageFlags.IsComponentsV2,
    });
    updatePanelMessageId(guildId, sent.id);
    return;
  }

  try {
    const msg = await channel.messages.fetch(cfg.panelMessageId);
    if (bannerChanged) {
      // banner changed → must delete + re-post (can't add/remove files on edit)
      try {
        await msg.delete();
      } catch {
        /* ignore */
      }
      const sent = await channel.send({
        components: [newContainer],
        files: panelImageFilesForPost(next.imageUrl),
        flags: MessageFlags.IsComponentsV2,
      });
      updatePanelMessageId(guildId, sent.id);
    } else {
      await msg.edit({ components: [newContainer], flags: MessageFlags.IsComponentsV2 });
    }
  } catch {
    // message gone → send new
    const sent = await channel.send({
      components: [newContainer],
      files: panelImageFilesForPost(next.imageUrl),
      flags: MessageFlags.IsComponentsV2,
    });
    updatePanelMessageId(guildId, sent.id);
  }
}

/** The protected-room banner editor. */
async function saveProtectBannerModal(
  interaction: ModalSubmitInteraction,
  guildId: string,
  channelId: string,
) {
  const bannerRaw = interaction.fields.getTextInputValue("banner").trim();
  const room = getProtectedRoom(guildId, channelId) as ProtectedRoomRow | null;
  if (!room) {
    await interaction.reply({ content: "❌ ไม่พบ protected room", flags: MessageFlags.Ephemeral });
    return;
  }

  const nextImage = await resolveBannerValue(interaction, bannerRaw, room.imageUrl);
  if (nextImage === undefined) return;

  db.prepare(`UPDATE protectedRooms SET imageUrl = ? WHERE guildId = ? AND channelId = ?`).run(
    nextImage,
    guildId,
    channelId,
  );
  invalidateProtectedRoom(guildId, channelId);

  if (room.imageUrl && room.imageUrl !== nextImage) {
    deleteLocalPanelImage(room.imageUrl);
  }

  // Re-post notice
  await repostProtectNotice(interaction, guildId, channelId, room, nextImage);

  await editPanelMessage(interaction, [await buildProtectPanel(guildId, channelId)]);
  await interaction.reply({ content: "✅ Banner อัปเดตแล้ว", flags: MessageFlags.Ephemeral });
}

/** The protected-room timeout editor. */
async function saveProtectTimeoutModal(
  interaction: ModalSubmitInteraction,
  guildId: string,
  channelId: string,
) {
  const raw = interaction.fields.getTextInputValue("minutes").trim();
  const minutes = parseInt(raw, 10);
  if (isNaN(minutes) || minutes < 1 || minutes > 10080) {
    await interaction.reply({ content: "❌ ใส่จำนวนนาที 1-10080", flags: MessageFlags.Ephemeral });
    return;
  }
  const ms = minutes * 60 * 1000;
  db.prepare(`UPDATE protectedRooms SET timeoutDuration = ? WHERE guildId = ? AND channelId = ?`).run(
    ms,
    guildId,
    channelId,
  );
  invalidateProtectedRoom(guildId, channelId);

  await editPanelMessage(interaction, [await buildProtectPanel(guildId, channelId)]);
  await interaction.reply({
    content: `✅ Timeout set to ${minutes} นาที`,
    flags: MessageFlags.Ephemeral,
  });
}

/** Delete the old notice of a protected room and post a fresh one. */
async function repostProtectNotice(
  interaction: ModalSubmitInteraction,
  guildId: string,
  channelId: string,
  room: ProtectedRoomRow,
  imageUrl: string | null,
) {
  const channel = await fetchPanelChannel(interaction.client, channelId);
  if (!channel?.isSendable()) return;

  await deleteMessageQuietly(channel, room.noticeMessageId);
  const newId = await sendProtectRoomNotice(
    channel,
    room.actionType,
    imageUrl,
    room.actionCount ?? 0,
  );
  if (newId) updateProtectNoticeMessageId(guildId, channelId, newId);
}
