import {
  MessageFlags,
  type ChannelSelectMenuInteraction,
  type ContainerBuilder,
  type RoleSelectMenuInteraction,
  type StringSelectMenuInteraction,
} from "discord.js";
import {
  deleteInviteCodesForGuild,
  getVerificationConfig,
  saveVerificationConfig,
  updatePanelMessageId,
  type VerificationMode,
} from "../verifyManager";
import logger from "../logger";
import { panelImageFilesForPost } from "../panelImage";
import {
  buildVerifyPanel,
  buildProtectPanel,
  buildVerifyPublicContainer,
  buildVerifySetupPicker,
} from "./builders";
import { getVerifyDraft, setVerifyDraft, type VerifyDraft } from "./draft";
import { deleteMessageQuietly, deny, fetchPanelChannel, isAdmin, updatePanel } from "./shared";
import { buildAlertsAddPicker, handleAlertsSelect } from "./sections/alerts";
import { buildExecutorAddPicker, handleExecutorSelect } from "./sections/executor";
import { buildJoinSetupPicker } from "./sections/join";
import type { PanelContext } from "./sections";

/** The select menus of the panel: string, role and channel pickers. */

export type PanelSelectInteraction =
  | StringSelectMenuInteraction
  | RoleSelectMenuInteraction
  | ChannelSelectMenuInteraction;

export async function handlePanelSelect(interaction: PanelSelectInteraction) {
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

  if (await handleSetupPickerSelect(interaction, ctx)) return;

  // ── Protect room select ──
  if (customId === "panel:protect:select") {
    const selected = interaction.values?.[0];
    await updatePanel(interaction, await buildProtectPanel(guildId, selected));
    return;
  }

  // ── Verify mode select (string) ──
  if (customId === "panel:verify:mode") {
    await applyVerifyMode(interaction, guildId, interaction.values?.[0] === "code" ? "code" : "captcha");
    return;
  }

  // ── Verify verified role select (role) ──
  if (customId === "panel:verify:role:verified") {
    await applyVerifiedRole(interaction, guildId);
    return;
  }

  // ── Verify unverified role select (role) ──
  if (customId === "panel:verify:role:unverified") {
    await applyUnverifiedRole(interaction, guildId);
    return;
  }

  // ── Verify channel select (channel) ──
  if (customId === "panel:verify:channel") {
    await applyVerifyChannel(interaction, guildId);
    return;
  }

  if (interaction.isStringSelectMenu()) {
    if (await handleAlertsSelect(interaction, ctx)) return;
    if (await handleExecutorSelect(interaction, ctx)) return;
  }

  await interaction.reply({ content: "❌ Select ไม่รู้จัก", flags: MessageFlags.Ephemeral });
}

const ADD_CHANNEL_PICKERS: Record<string, (channelId?: string | null) => ContainerBuilder> = {
  "panel:alerts:add:channel": buildAlertsAddPicker,
  "panel:executor:add:channel": buildExecutorAddPicker,
  "panel:join:setup:channel": buildJoinSetupPicker,
};

/** The picker selects that precede a modal — modals cannot hold select menus. */
async function handleSetupPickerSelect(
  interaction: PanelSelectInteraction,
  ctx: PanelContext,
): Promise<boolean> {
  if (interaction.customId.startsWith("panel:verify:setup:")) {
    return applyVerifyDraftPick(interaction, ctx);
  }
  const build = ADD_CHANNEL_PICKERS[interaction.customId];
  if (!build) return false;
  await updatePanel(interaction, build(interaction.values[0]));
  return true;
}

/** Persist one pick before repainting — the modal reads the draft on submit. */
async function applyVerifyDraftPick(
  interaction: PanelSelectInteraction,
  ctx: PanelContext,
): Promise<boolean> {
  const value = interaction.values[0];
  if (!value) {
    await interaction.reply({ content: "❌ ไม่ได้เลือกค่า", flags: MessageFlags.Ephemeral });
    return true;
  }
  let patch: VerifyDraft;
  if (interaction.customId === "panel:verify:setup:mode") {
    patch = { mode: value === "code" ? "code" : "captcha" };
  } else if (interaction.customId === "panel:verify:setup:role") {
    patch = { roleId: value };
  } else {
    patch = { channelId: value };
  }
  setVerifyDraft(ctx.guildId, interaction.user.id, patch);
  await updatePanel(
    interaction,
    buildVerifySetupPicker(ctx.channelId, getVerifyDraft(ctx.guildId, interaction.user.id)),
  );
  return true;
}

/** Change the role the verification grants. */
async function applyVerifiedRole(
  interaction: PanelSelectInteraction,
  guildId: string,
) {
  const roleId =
    interaction.values?.[0] ?? ("roles" in interaction ? interaction.roles.first()?.id : undefined);
  if (!roleId) {
    await interaction.reply({ content: "❌ ไม่ได้เลือก role", flags: MessageFlags.Ephemeral });
    return;
  }
  const cfg = getVerificationConfig(guildId);
  if (!cfg) {
    await interaction.reply({ content: "❌ ยังไม่ได้ตั้งค่า", flags: MessageFlags.Ephemeral });
    return;
  }
  saveVerificationConfig({ ...cfg, verifiedRoleId: roleId });
  await updatePanel(interaction, buildVerifyPanel(guildId));
}

/** Change the role verification removes from a member. */
async function applyUnverifiedRole(
  interaction: PanelSelectInteraction,
  guildId: string,
) {
  const roleId =
    interaction.values?.[0] ?? ("roles" in interaction ? interaction.roles.first()?.id : undefined);
  if (!roleId) {
    await interaction.reply({ content: "❌ ไม่ได้เลือก role", flags: MessageFlags.Ephemeral });
    return;
  }
  const cfg = getVerificationConfig(guildId);
  if (!cfg) {
    await interaction.reply({ content: "❌ ยังไม่ได้ตั้งค่า", flags: MessageFlags.Ephemeral });
    return;
  }
  saveVerificationConfig({ ...cfg, unverifiedRoleId: roleId });
  await updatePanel(interaction, buildVerifyPanel(guildId));
}

/** Switch the verification mode and re-post the public panel message. */
async function applyVerifyMode(
  interaction: PanelSelectInteraction,
  guildId: string,
  mode: VerificationMode,
) {
  const cfg = getVerificationConfig(guildId);
  if (!cfg) {
    await interaction.reply({ content: "❌ ยังไม่ได้ตั้งค่า", flags: MessageFlags.Ephemeral });
    return;
  }

  // Invalidate invite codes if switching away from code mode
  if (mode !== "code") {
    deleteInviteCodesForGuild(guildId);
  }
  saveVerificationConfig({ ...cfg, verificationMode: mode });

  // Re-post public panel if mode changed (button label depends on mode)
  if (cfg.panelMessageId && cfg.channelId) {
    const channel = await fetchPanelChannel(interaction.client, cfg.channelId);
    if (channel?.isSendable()) {
      await deleteMessageQuietly(channel, cfg.panelMessageId);
      const newContainer = buildVerifyPublicContainer({
        embedTitle: cfg.embedTitle,
        embedDescription: cfg.embedDescription,
        mode,
        imageUrl: cfg.imageUrl,
      });
      try {
        const sent = await channel.send({
          components: [newContainer],
          files: panelImageFilesForPost(cfg.imageUrl),
          flags: MessageFlags.IsComponentsV2,
        });
        updatePanelMessageId(guildId, sent.id);
      } catch (e) {
        logger.warn(`[PANEL] re-post after mode change failed: ${e}`);
      }
    }
  }

  await updatePanel(interaction, buildVerifyPanel(guildId));
}

/** Move the public panel message to another channel. */
async function applyVerifyChannel(
  interaction: PanelSelectInteraction,
  guildId: string,
) {
  const channelId =
    interaction.values?.[0] ??
    ("channels" in interaction ? interaction.channels.first()?.id : undefined);
  if (!channelId) {
    await interaction.reply({ content: "❌ ไม่ได้เลือก channel", flags: MessageFlags.Ephemeral });
    return;
  }
  const cfg = getVerificationConfig(guildId);
  if (!cfg) {
    await interaction.reply({ content: "❌ ยังไม่ได้ตั้งค่า", flags: MessageFlags.Ephemeral });
    return;
  }
  const oldChannelId = cfg.channelId;
  saveVerificationConfig({ ...cfg, channelId });

  // Move the public panel to the new channel instead of leaving the admin to
  // press Re-post by hand. With no public message there is nothing to move.
  if (oldChannelId !== channelId && cfg.panelMessageId) {
    const oldChannel = await fetchPanelChannel(interaction.client, oldChannelId);
    await deleteMessageQuietly(oldChannel, cfg.panelMessageId);
    const newChannel = await fetchPanelChannel(interaction.client, channelId);
    if (newChannel?.isSendable()) {
      const container = buildVerifyPublicContainer({
        embedTitle: cfg.embedTitle,
        embedDescription: cfg.embedDescription,
        mode: cfg.verificationMode,
        imageUrl: cfg.imageUrl,
      });
      try {
        const sent = await newChannel.send({
          components: [container],
          files: panelImageFilesForPost(cfg.imageUrl),
          flags: MessageFlags.IsComponentsV2,
        });
        updatePanelMessageId(guildId, sent.id);
      } catch (e) {
        logger.warn(`[PANEL] re-post after channel change failed: ${e}`);
        updatePanelMessageId(guildId, null);
      }
    } else {
      updatePanelMessageId(guildId, null);
    }
  }

  await updatePanel(interaction, buildVerifyPanel(guildId));
}
