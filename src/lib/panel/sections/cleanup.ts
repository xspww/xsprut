import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MessageFlags,
  SeparatorBuilder,
  TextDisplayBuilder,
  type ButtonInteraction,
} from "discord.js";
import { clearDbCaches } from "../../dbCache";
import { collectKickedGuilds, deleteGuildData } from "../../guildCleanup";
import { addBackButtonRow, addPanelFooter } from "../builders";
import { buildConfirmPanel, updatePanel } from "../shared";
import type { PanelContext } from "../sections";

/** The orphaned-guild cleanup section of the panel. */

export function buildCleanupPanel(ctx: PanelContext) {
  const orphaned = collectKickedGuilds(ctx.client.guilds.cache.keys());

  const container = new ContainerBuilder().setAccentColor(0xef4444);
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent("# 🧹 Cleanup"),
    new TextDisplayBuilder().setContent(
      orphaned.length === 0
        ? "✅ ไม่มีข้อมูลของ guild ที่บอทไม่อยู่แล้ว"
        : `พบ ${orphaned.length} guild ที่บอทไม่อยู่แล้ว${orphaned.length > 10 ? " (แสดง 10 รายการแรก)" : ""}\n${orphaned
            .slice(0, 10)
            .map((id) => `• \`${id}\``)
            .join("\n")}`,
    ),
    new TextDisplayBuilder().setContent("⚠️ การล้างจะลบข้อมูลทั้งหมดของ guild เหล่านี้ — กด **Run** เพื่อยืนยัน"),
  );
  container.addSeparatorComponents(new SeparatorBuilder());
  container.addActionRowComponents(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId("panel:cleanup:preview").setLabel("👀 Preview").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId("panel:cleanup:run").setLabel("🧹 Run").setStyle(ButtonStyle.Danger),
    ),
  );
  addBackButtonRow(container, "panel:refresh:cleanup");
  addPanelFooter(container);
  return container;
}

function buildRunConfirm() {
  return buildConfirmPanel({
    title: "# ⛔ ยืนยันการล้างข้อมูล",
    body: "ข้อมูลของทุก guild ที่บอทไม่อยู่แล้วจะถูกลบถาวร",
    confirmCustomId: "panel:cleanup:run:confirm",
    cancelCustomId: "panel:cleanup",
  });
}

export async function handleCleanupButton(
  interaction: ButtonInteraction,
  ctx: PanelContext,
): Promise<boolean> {
  if (interaction.customId === "panel:cleanup:preview") {
    await updatePanel(interaction, buildCleanupPanel(ctx));
    return true;
  }
  if (interaction.customId === "panel:cleanup:run") {
    await updatePanel(interaction, buildRunConfirm());
    return true;
  }
  if (interaction.customId === "panel:cleanup:run:confirm") {
    // Re-collect at confirm time: the preview list may be stale by now.
    const orphaned = collectKickedGuilds(ctx.client.guilds.cache.keys());
    const deleted = deleteGuildData(orphaned);
    clearDbCaches();
    await updatePanel(interaction, buildCleanupPanel(ctx));
    await interaction.followUp({
      content: `🧹 ล้างข้อมูล ${orphaned.length} guild (${deleted} rows) แล้ว`,
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }
  return false;
}
