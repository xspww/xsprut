import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelSelectMenuBuilder,
  ContainerBuilder,
  MessageFlags,
  ModalBuilder,
  SeparatorBuilder,
  TextDisplayBuilder,
  type ButtonInteraction,
  type ModalSubmitInteraction,
} from "discord.js";
import db from "../../db";
import config from "../../config";
import { addBackButtonRow, addPanelFooter } from "../builders";
import {
  buildConfirmPanel,
  canSendInChannel,
  editPanelMessage,
  fetchPanelChannel,
  textInputRow,
  updatePanel,
} from "../shared";
import type { PanelContext } from "../sections";

/** The new-member join-alert section of the panel. */

const INTENT_WARNING =
  "❌ New member alerts are disabled because the Guild Members intent is not enabled — please enable the intent in the Discord Developer Portal and set `ENABLE_GUILD_MEMBERS_INTENT=true` in .env";

type JoinRow = { channelId: string; customMessage: string; enabled: number };

export function buildJoinPanel(guildId: string, ctx: PanelContext) {
  const row = db
    .prepare(`SELECT channelId, customMessage, enabled FROM memberJoinAlerts WHERE guildId = ?`)
    .get(guildId) as JoinRow | undefined;

  const container = new ContainerBuilder().setAccentColor(0x22c55e);
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent("# 👋 Join Alert"),
    new TextDisplayBuilder().setContent(
      row
        ? `สถานะ: ${row.enabled ? "✅ เปิดอยู่" : "⛔ ปิด"}\nChannel: <#${row.channelId}>\nMessage: ${row.customMessage || "-"}`
        : "ยังไม่ได้ตั้งค่า — กด **Set up** เพื่อเปิดข้อความต้อนรับสมาชิกใหม่",
    ),
  );
  if (!config.ENABLE_GUILD_MEMBERS_INTENT) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`⚠️ ${INTENT_WARNING}`));
  }
  container.addSeparatorComponents(new SeparatorBuilder());
  container.addActionRowComponents(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId("panel:join:setup").setLabel("⚙️ Set up").setStyle(ButtonStyle.Primary),
      ...(row
        ? [
            new ButtonBuilder().setCustomId("panel:join:edit").setLabel("✏️ Edit").setStyle(ButtonStyle.Secondary),
            new ButtonBuilder().setCustomId("panel:join:disable").setLabel("⛔ Disable").setStyle(ButtonStyle.Danger),
          ]
        : []),
    ),
  );
  addBackButtonRow(container, "panel:refresh:join");
  addPanelFooter(container);
  return container;
}

function buildDisableConfirm() {
  return buildConfirmPanel({
    title: "# ⛔ ยืนยันการปิด Join Alert",
    body: "ข้อความต้อนรับสมาชิกใหม่จะถูกปิด (ตั้งค่าใหม่ได้เสมอ)",
    confirmCustomId: "panel:join:disable:confirm",
    cancelCustomId: "panel:join",
  });
}

/** Pick the greeting channel before the modal — modals cannot hold selects. */
export function buildJoinSetupPicker(channelId?: string | null) {
  const container = new ContainerBuilder().setAccentColor(0x22c55e);
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      "# ⚙️ ตั้งค่า Join Alert\nเลือก channel สำหรับข้อความต้อนรับ แล้วกด **Continue**",
    ),
  );
  container.addSeparatorComponents(new SeparatorBuilder());
  container.addActionRowComponents(
    new ActionRowBuilder<ChannelSelectMenuBuilder>().addComponents(
      new ChannelSelectMenuBuilder()
        .setCustomId("panel:join:setup:channel")
        .setPlaceholder("เลือก channel")
        .setMinValues(1)
        .setMaxValues(1)
        .setChannelTypes([0]),
    ),
  );
  container.addActionRowComponents(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`panel:join:setup:modal:${channelId ?? ""}`)
        .setLabel("✅ Continue")
        .setStyle(ButtonStyle.Success)
        .setDisabled(!channelId),
    ),
  );
  addBackButtonRow(container, "panel:refresh:join");
  addPanelFooter(container);
  return container;
}

function buildJoinSetupModal(channelId: string) {
  const modal = new ModalBuilder()
    .setCustomId(`panel:join:setup:modal:${channelId}`)
    .setTitle("Set up Join Alert");
  modal.addComponents(
    textInputRow({ customId: "message", label: "ข้อความต้อนรับ (optional)", required: false, maxLength: 500 }),
  );
  return modal;
}

export async function handleJoinButton(
  interaction: ButtonInteraction,
  ctx: PanelContext,
): Promise<boolean> {
  if (interaction.customId === "panel:join:setup" || interaction.customId === "panel:join:edit") {
    if (!config.ENABLE_GUILD_MEMBERS_INTENT) {
      await interaction.reply({ content: INTENT_WARNING, flags: MessageFlags.Ephemeral });
      return true;
    }
    await updatePanel(interaction, buildJoinSetupPicker());
    return true;
  }
  if (interaction.customId.startsWith("panel:join:setup:modal:")) {
    const channelId = interaction.customId.slice("panel:join:setup:modal:".length);
    if (!/^\d{15,20}$/.test(channelId)) {
      await interaction.reply({ content: "❌ Channel ไม่ถูกต้อง", flags: MessageFlags.Ephemeral });
      return true;
    }
    await interaction.showModal(buildJoinSetupModal(channelId));
    return true;
  }
  if (interaction.customId === "panel:join:disable") {
    await updatePanel(interaction, buildDisableConfirm());
    return true;
  }
  if (interaction.customId === "panel:join:disable:confirm") {
    db.prepare(`DELETE FROM memberJoinAlerts WHERE guildId = ?`).run(ctx.guildId);
    await updatePanel(interaction, buildJoinPanel(ctx.guildId, ctx));
    await interaction.followUp({ content: "✅ ปิด Join Alert แล้ว", flags: MessageFlags.Ephemeral });
    return true;
  }
  return false;
}

export async function handleJoinModal(
  interaction: ModalSubmitInteraction,
  ctx: PanelContext,
): Promise<boolean> {
  if (!interaction.customId.startsWith("panel:join:setup:modal:")) return false;
  if (!config.ENABLE_GUILD_MEMBERS_INTENT) {
    await interaction.reply({ content: INTENT_WARNING, flags: MessageFlags.Ephemeral });
    return true;
  }

  const channelId = interaction.customId.slice("panel:join:setup:modal:".length);
  if (!/^\d{15,20}$/.test(channelId)) {
    await interaction.reply({ content: "❌ Channel ไม่ถูกต้อง", flags: MessageFlags.Ephemeral });
    return true;
  }
  const message = interaction.fields.getTextInputValue("message").trim();

  const channel = await fetchPanelChannel(interaction.client, channelId);
  if (!canSendInChannel(channel, interaction.guild)) {
    await interaction.reply({
      content: "❌ บอทไม่มีสิทธิ์ **View Channel** และ **Send Messages** ใน channel นั้น กรุณาให้สิทธิ์ก่อนเปิด Join Alert",
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  db.prepare(
    `INSERT INTO memberJoinAlerts (guildId, channelId, customMessage, enabled)
     VALUES (?, ?, ?, 1)
     ON CONFLICT(guildId) DO UPDATE SET
       channelId = excluded.channelId,
       customMessage = excluded.customMessage,
       enabled = 1`,
  ).run(ctx.guildId, channelId, message);

  await editPanelMessage(interaction, [buildJoinPanel(ctx.guildId, ctx)]);
  await interaction.reply({
    content: `✅ เปิด Join Alert ใน <#${channelId}> แล้ว`,
    flags: MessageFlags.Ephemeral,
  });
  return true;
}
