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
import { invalidateExecutorAlerts } from "../../dbCache";
import { formatIntervalMs } from "../../constants";
import logger from "../../logger";
import {
  forceRefreshEmbeds,
  updateExecutorStatusChannels,
} from "../../../monitoring/executorStatus";
import { addBackButtonRow, addPanelFooter, fetchChannelNames } from "../builders";
import { canSendInChannel, editPanelMessage, fetchPanelChannel, textInputRow, updatePanel } from "../shared";
import type { PanelContext } from "../sections";

/** The executor-status section of the panel. */

type DisplayRow = {
  type: string;
  name: string;
  channelId: string | null;
  categoryId?: string | null;
  intervalMs?: number | null;
};

function collectRows(guildId: string): DisplayRow[] {
  const rows: DisplayRow[] = [];
  for (const alert of db
    .prepare(
      `SELECT executorName, displayName, channelId FROM executorAlerts
       WHERE guildId = ? AND enabled = 1 ORDER BY executorName`,
    )
    .all(guildId) as { executorName: string; displayName: string; channelId: string }[]) {
    rows.push({ type: "Alert", name: alert.displayName || alert.executorName, channelId: alert.channelId });
  }
  for (const chat of db
    .prepare(
      `SELECT executorName, displayName, channelId, categoryId FROM executorChatStatusChannels
       WHERE guildId = ? AND enabled = 1 ORDER BY executorName`,
    )
    .all(guildId) as { executorName: string; displayName: string; channelId: string | null; categoryId: string }[]) {
    rows.push({
      type: "Text",
      name: chat.displayName || chat.executorName,
      channelId: chat.channelId,
      categoryId: chat.categoryId,
    });
  }
  for (const embed of db
    .prepare(
      `SELECT executorName, displayName, channelId, intervalMs FROM executorEmbedStatusChannels
       WHERE guildId = ? AND enabled = 1 ORDER BY executorName`,
    )
    .all(guildId) as { executorName: string; displayName: string; channelId: string; intervalMs: number | null }[]) {
    rows.push({
      type: "Embed",
      name: embed.displayName || embed.executorName,
      channelId: embed.channelId,
      intervalMs: embed.intervalMs,
    });
  }
  for (const chat of db
    .prepare(`SELECT displayName, channelId, mode FROM botChatChannels WHERE guildId = ? AND enabled = 1`)
    .all(guildId) as { displayName: string; channelId: string | null; mode: string }[]) {
    rows.push({ type: "Bot Chat", name: chat.displayName, channelId: chat.channelId });
  }
  return rows;
}

export function buildExecutorPanel(guildId: string, ctx: PanelContext) {
  const rows = collectRows(guildId);
  const alertCount = rows.filter((row) => row.type === "Alert").length;

  const container = new ContainerBuilder().setAccentColor(0x5865f2);
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent("# 🤖 Executor Status"),
    new TextDisplayBuilder().setContent(
      rows.length === 0
        ? "ยังไม่มี executor tracker — กด **Add** เพื่อเพิ่ม Alert หรือใช้ `/ex track`"
        : `ทั้งหมด ${rows.length} รายการ${rows.length > 10 ? " (แสดง 10 รายการแรก)" : ""}\n${rows
            .slice(0, 10)
            .map((row) => {
              const channel = row.channelId
                ? `<#${row.channelId}>`
                : row.categoryId
                  ? `Category \`${row.categoryId}\``
                  : "-";
              const interval = row.intervalMs ? ` (\`${formatIntervalMs(row.intervalMs)}\`)` : "";
              return `• ${row.type} | ${row.name} | ${channel}${interval}`;
            })
            .join("\n")}`,
    ),
    new TextDisplayBuilder().setContent(
      `💡 Alert: ${alertCount} รายการ — จัดการที่นี่\nDisplay อื่น (Text / Embed / Bot Chat) ใช้ \`/ex track add|remove|edit\` และ \`/ex chat\``,
    ),
  );
  container.addSeparatorComponents(new SeparatorBuilder());
  container.addActionRowComponents(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId("panel:executor:add").setLabel("➕ Add Alert").setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId("panel:executor:remove").setLabel("➖ Remove").setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId("panel:executor:refresh-now").setLabel("🔄 Refresh now").setStyle(ButtonStyle.Secondary),
    ),
  );
  addBackButtonRow(container, "panel:refresh:executor");
  addPanelFooter(container);
  return container;
}

/** Pick the destination channel before the Add modal — modals cannot hold selects. */
export function buildExecutorAddPicker(channelId?: string | null) {
  const container = new ContainerBuilder().setAccentColor(0x5865f2);
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      "# ➕ เพิ่ม Executor Alert\nเลือก channel ที่จะรับ alert แล้วกด **Continue**",
    ),
  );
  container.addSeparatorComponents(new SeparatorBuilder());
  container.addActionRowComponents(
    new ActionRowBuilder<ChannelSelectMenuBuilder>().addComponents(
      new ChannelSelectMenuBuilder()
        .setCustomId("panel:executor:add:channel")
        .setPlaceholder("เลือก channel")
        .setMinValues(1)
        .setMaxValues(1)
        .setChannelTypes([0]),
    ),
  );
  container.addActionRowComponents(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`panel:executor:add:modal:${channelId ?? ""}`)
        .setLabel("✅ Continue")
        .setStyle(ButtonStyle.Success)
        .setDisabled(!channelId),
    ),
  );
  addBackButtonRow(container, "panel:refresh:executor");
  addPanelFooter(container);
  return container;
}

function buildExecutorAddModal(channelId: string) {
  const modal = new ModalBuilder()
    .setCustomId(`panel:executor:add:modal:${channelId}`)
    .setTitle("Add Executor Alert");
  modal.addComponents(
    textInputRow({ customId: "executorName", label: "Executor name", required: true, maxLength: 100 }),
    textInputRow({ customId: "customContent", label: "ข้อความกำหนดเอง (optional)", required: false, maxLength: 1500 }),
  );
  return modal;
}

async function buildRemoveSelect(guildId: string) {
  const rows = db
    .prepare(
      `SELECT channelId, executorName, displayName FROM executorAlerts
       WHERE guildId = ? AND enabled = 1 ORDER BY executorName LIMIT 25`,
    )
    .all(guildId) as { channelId: string; executorName: string; displayName: string }[];
  const names = await fetchChannelNames(guildId);

  const select = new StringSelectMenuBuilder()
    .setCustomId("panel:executor:remove:select")
    .setPlaceholder("เลือก alert ที่จะลบ");
  for (const row of rows) {
    const name = names.get(row.channelId) ?? row.channelId;
    select.addOptions(
      new StringSelectMenuOptionBuilder()
        .setLabel(`${row.displayName || row.executorName} → #${name}`.slice(0, 100))
        .setValue(`${row.channelId}|${row.executorName}`),
    );
  }

  const container = new ContainerBuilder().setAccentColor(0xef4444);
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent("# ➖ ลบ Executor Alert"),
  );
  container.addActionRowComponents(
    new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select),
  );
  addBackButtonRow(container, "panel:refresh:executor");
  addPanelFooter(container);
  return container;
}

export async function handleExecutorButton(
  interaction: ButtonInteraction,
  ctx: PanelContext,
): Promise<boolean> {
  if (interaction.customId === "panel:executor:refresh-now") {
    try {
      await updateExecutorStatusChannels();
      await forceRefreshEmbeds();
      await interaction.reply({ content: "✅ Refresh executor สำเร็จ", flags: MessageFlags.Ephemeral });
    } catch (error) {
      logger.error("[PANEL] executor refresh failed:", error);
      await interaction.reply({ content: "❌ Refresh executor ไม่สำเร็จ", flags: MessageFlags.Ephemeral });
    }
    return true;
  }
  if (interaction.customId === "panel:executor:add") {
    await updatePanel(interaction, buildExecutorAddPicker());
    return true;
  }
  if (interaction.customId.startsWith("panel:executor:add:modal:")) {
    const channelId = interaction.customId.slice("panel:executor:add:modal:".length);
    if (!/^\d{15,20}$/.test(channelId)) {
      await interaction.reply({ content: "❌ Channel ไม่ถูกต้อง", flags: MessageFlags.Ephemeral });
      return true;
    }
    await interaction.showModal(buildExecutorAddModal(channelId));
    return true;
  }
  if (interaction.customId === "panel:executor:remove") {
    const count = (
      db.prepare(`SELECT COUNT(*) AS c FROM executorAlerts WHERE guildId = ? AND enabled = 1`).get(ctx.guildId) as {
        c: number;
      }
    ).c;
    if (count === 0) {
      await interaction.reply({ content: "ℹ️ ไม่มี executor alert ที่จะลบ", flags: MessageFlags.Ephemeral });
      return true;
    }
    await updatePanel(interaction, await buildRemoveSelect(ctx.guildId));
    return true;
  }
  return false;
}

export async function handleExecutorSelect(
  interaction: StringSelectMenuInteraction,
  ctx: PanelContext,
): Promise<boolean> {
  if (interaction.customId !== "panel:executor:remove:select") return false;

  const value = interaction.values[0] ?? "";
  const separator = value.indexOf("|");
  if (separator < 0) {
    await interaction.reply({ content: "❌ ค่าที่เลือกไม่ถูกต้อง", flags: MessageFlags.Ephemeral });
    return true;
  }
  const channelId = value.slice(0, separator);
  const executorName = value.slice(separator + 1);
  db.prepare(`DELETE FROM executorAlerts WHERE guildId = ? AND channelId = ? AND executorName = ?`).run(
    ctx.guildId,
    channelId,
    executorName,
  );
  invalidateExecutorAlerts();
  await updatePanel(interaction, buildExecutorPanel(ctx.guildId, ctx));
  await interaction.followUp({
    content: `✅ ลบ executor alert ${executorName} → <#${channelId}> แล้ว`,
    flags: MessageFlags.Ephemeral,
  });
  return true;
}

export async function handleExecutorModal(
  interaction: ModalSubmitInteraction,
  ctx: PanelContext,
): Promise<boolean> {
  if (!interaction.customId.startsWith("panel:executor:add:modal:")) return false;

  const channelId = interaction.customId.slice("panel:executor:add:modal:".length);
  const executorName = interaction.fields.getTextInputValue("executorName").trim();
  if (!executorName) {
    await interaction.reply({ content: "❌ Executor name ห้ามว่าง", flags: MessageFlags.Ephemeral });
    return true;
  }
  if (!/^\d{15,20}$/.test(channelId)) {
    await interaction.reply({ content: "❌ Channel ไม่ถูกต้อง", flags: MessageFlags.Ephemeral });
    return true;
  }
  const customContent = interaction.fields.getTextInputValue("customContent").trim();

  const channel = await fetchPanelChannel(interaction.client, channelId);
  if (!canSendInChannel(channel, interaction.guild)) {
    await interaction.reply({
      content: "❌ บอทไม่มีสิทธิ์ **View Channel** และ **Send Messages** ใน channel นั้น กรุณาให้สิทธิ์ก่อนเพิ่ม alert",
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  db.prepare(
    `INSERT INTO executorAlerts (guildId, channelId, executorName, displayName, customContent, enabled)
     VALUES (?, ?, ?, ?, ?, 1)
     ON CONFLICT(guildId, channelId, executorName) DO UPDATE SET
       displayName = excluded.displayName,
       customContent = excluded.customContent,
       enabled = 1`,
  ).run(ctx.guildId, channelId, executorName, executorName, customContent);
  invalidateExecutorAlerts();

  await editPanelMessage(interaction, [buildExecutorPanel(ctx.guildId, ctx)]);
  await interaction.reply({
    content: `✅ เพิ่ม executor alert ${executorName} → <#${channelId}> แล้ว`,
    flags: MessageFlags.Ephemeral,
  });
  return true;
}
