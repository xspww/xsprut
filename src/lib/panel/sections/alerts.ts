import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelSelectMenuBuilder,
  ContainerBuilder,
  MessageFlags,
  ModalBuilder,
  SeparatorBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  TextDisplayBuilder,
  type ButtonInteraction,
  type ModalSubmitInteraction,
  type StringSelectMenuInteraction,
} from "discord.js";
import db from "../../db";
import { invalidateAlerts } from "../../dbCache";
import { addBackButtonRow, addPanelFooter, fetchChannelNames } from "../builders";
import { canSendInChannel, editPanelMessage, fetchPanelChannel, textInputRow, updatePanel } from "../shared";
import type { PanelContext } from "../sections";

/** The Roblox update-alert section of the panel. */

type AlertRow = { channelId: string; robloxChannel: string; customContent: string };

export function buildAlertsPanel(guildId: string, ctx: PanelContext) {
  const rows = db
    .prepare(
      `SELECT channelId, robloxChannel, customContent FROM alerts
       WHERE guildId = ? AND enabled = 1 ORDER BY robloxChannel, channelId LIMIT 10`,
    )
    .all(guildId) as AlertRow[];
  const total = (
    db.prepare(`SELECT COUNT(*) AS c FROM alerts WHERE guildId = ? AND enabled = 1`).get(guildId) as { c: number }
  ).c;

  const container = new ContainerBuilder().setAccentColor(0x5865f2);
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent("# 📡 Roblox Alerts"),
    new TextDisplayBuilder().setContent(
      rows.length === 0
        ? "ยังไม่มี Roblox alert — กด **Add** เพื่อเพิ่ม"
        : `ทั้งหมด ${total} รายการ${total > 10 ? " (แสดง 10 รายการแรก)" : ""}\n${rows
            .map(
              (row) =>
                `• ${row.robloxChannel} → <#${row.channelId}>${row.customContent ? ` — ${row.customContent}` : ""}`,
            )
            .join("\n")}`,
    ),
  );
  container.addSeparatorComponents(new SeparatorBuilder());
  container.addActionRowComponents(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId("panel:alerts:add").setLabel("➕ Add").setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId("panel:alerts:remove").setLabel("➖ Remove").setStyle(ButtonStyle.Danger),
    ),
  );
  addBackButtonRow(container, "panel:refresh:alerts");
  addPanelFooter(container);
  return container;
}

/** Pick the destination channel before the Add modal — modals cannot hold selects. */
export function buildAlertsAddPicker(channelId?: string | null) {
  const container = new ContainerBuilder().setAccentColor(0x5865f2);
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      "# ➕ เพิ่ม Roblox Alert\nเลือก channel ที่จะรับ alert แล้วกด **Continue**",
    ),
  );
  container.addSeparatorComponents(new SeparatorBuilder());
  container.addActionRowComponents(
    new ActionRowBuilder<ChannelSelectMenuBuilder>().addComponents(
      new ChannelSelectMenuBuilder()
        .setCustomId("panel:alerts:add:channel")
        .setPlaceholder("เลือก channel")
        .setMinValues(1)
        .setMaxValues(1)
        .setChannelTypes([0]),
    ),
  );
  container.addActionRowComponents(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`panel:alerts:add:modal:${channelId ?? ""}`)
        .setLabel("✅ Continue")
        .setStyle(ButtonStyle.Success)
        .setDisabled(!channelId),
    ),
  );
  addBackButtonRow(container, "panel:refresh:alerts");
  addPanelFooter(container);
  return container;
}

function buildAlertsAddModal(channelId: string) {
  const modal = new ModalBuilder()
    .setCustomId(`panel:alerts:add:modal:${channelId}`)
    .setTitle("Add Roblox Alert");
  modal.addComponents(
    textInputRow({ customId: "robloxChannel", label: "Roblox channel (LIVE / ZBeta)", required: true, maxLength: 30 }),
    textInputRow({ customId: "message", label: "ข้อความกำหนดเอง (optional)", required: false, maxLength: 500 }),
  );
  return modal;
}

async function buildRemoveSelect(guildId: string) {
  const rows = db
    .prepare(
      `SELECT channelId, robloxChannel FROM alerts
       WHERE guildId = ? AND enabled = 1 ORDER BY robloxChannel, channelId LIMIT 25`,
    )
    .all(guildId) as { channelId: string; robloxChannel: string }[];
  const names = await fetchChannelNames(guildId);

  const select = new StringSelectMenuBuilder()
    .setCustomId("panel:alerts:remove:select")
    .setPlaceholder("เลือก alert ที่จะลบ");
  for (const row of rows) {
    const name = names.get(row.channelId) ?? row.channelId;
    select.addOptions(
      new StringSelectMenuOptionBuilder()
        .setLabel(`${row.robloxChannel} → #${name}`.slice(0, 100))
        .setValue(`${row.channelId}|${row.robloxChannel}`),
    );
  }

  const container = new ContainerBuilder().setAccentColor(0xef4444);
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent("# ➖ ลบ Roblox Alert"),
  );
  container.addActionRowComponents(
    new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select),
  );
  addBackButtonRow(container, "panel:refresh:alerts");
  addPanelFooter(container);
  return container;
}

export async function handleAlertsButton(
  interaction: ButtonInteraction,
  ctx: PanelContext,
): Promise<boolean> {
  if (interaction.customId === "panel:alerts:add") {
    await updatePanel(interaction, buildAlertsAddPicker());
    return true;
  }
  if (interaction.customId.startsWith("panel:alerts:add:modal:")) {
    const channelId = interaction.customId.slice("panel:alerts:add:modal:".length);
    if (!/^\d{15,20}$/.test(channelId)) {
      await interaction.reply({ content: "❌ Channel ไม่ถูกต้อง", flags: MessageFlags.Ephemeral });
      return true;
    }
    await interaction.showModal(buildAlertsAddModal(channelId));
    return true;
  }
  if (interaction.customId === "panel:alerts:remove") {
    const count = (
      db.prepare(`SELECT COUNT(*) AS c FROM alerts WHERE guildId = ? AND enabled = 1`).get(ctx.guildId) as { c: number }
    ).c;
    if (count === 0) {
      await interaction.reply({ content: "ℹ️ ไม่มี Roblox alert ที่จะลบ", flags: MessageFlags.Ephemeral });
      return true;
    }
    await updatePanel(interaction, await buildRemoveSelect(ctx.guildId));
    return true;
  }
  return false;
}

export async function handleAlertsSelect(
  interaction: StringSelectMenuInteraction,
  ctx: PanelContext,
): Promise<boolean> {
  if (interaction.customId !== "panel:alerts:remove:select") return false;

  const value = interaction.values[0] ?? "";
  const separator = value.indexOf("|");
  if (separator < 0) {
    await interaction.reply({ content: "❌ ค่าที่เลือกไม่ถูกต้อง", flags: MessageFlags.Ephemeral });
    return true;
  }
  const channelId = value.slice(0, separator);
  const robloxChannel = value.slice(separator + 1);
  db.prepare(`DELETE FROM alerts WHERE channelId = ? AND robloxChannel = ?`).run(channelId, robloxChannel);
  invalidateAlerts();
  await updatePanel(interaction, buildAlertsPanel(ctx.guildId, ctx));
  await interaction.followUp({
    content: `✅ ลบ alert ${robloxChannel} → <#${channelId}> แล้ว`,
    flags: MessageFlags.Ephemeral,
  });
  return true;
}

export async function handleAlertsModal(
  interaction: ModalSubmitInteraction,
  ctx: PanelContext,
): Promise<boolean> {
  if (!interaction.customId.startsWith("panel:alerts:add:modal:")) return false;

  const channelId = interaction.customId.slice("panel:alerts:add:modal:".length);
  const robloxChannel = interaction.fields.getTextInputValue("robloxChannel").trim();
  if (!robloxChannel) {
    await interaction.reply({ content: "❌ Roblox channel ห้ามว่าง", flags: MessageFlags.Ephemeral });
    return true;
  }
  if (!/^\d{15,20}$/.test(channelId)) {
    await interaction.reply({ content: "❌ Channel ไม่ถูกต้อง", flags: MessageFlags.Ephemeral });
    return true;
  }
  const message = interaction.fields.getTextInputValue("message").trim();

  const channel = await fetchPanelChannel(interaction.client, channelId);
  if (!canSendInChannel(channel, interaction.guild)) {
    await interaction.reply({
      content: "❌ บอทไม่มีสิทธิ์ **View Channel** และ **Send Messages** ใน channel นั้น กรุณาให้สิทธิ์ก่อนเพิ่ม alert",
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  db.prepare(
    `INSERT INTO alerts (channelId, guildId, robloxChannel, customContent)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(channelId, robloxChannel) DO UPDATE SET
       customContent = excluded.customContent,
       enabled = 1`,
  ).run(channelId, ctx.guildId, robloxChannel, message);
  invalidateAlerts();

  await editPanelMessage(interaction, [buildAlertsPanel(ctx.guildId, ctx)]);
  await interaction.reply({
    content: `✅ เพิ่ม alert ${robloxChannel} → <#${channelId}> แล้ว`,
    flags: MessageFlags.Ephemeral,
  });
  return true;
}
