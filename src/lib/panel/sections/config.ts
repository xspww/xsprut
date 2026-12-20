import { ContainerBuilder, SeparatorBuilder, TextDisplayBuilder } from "discord.js";
import db from "../../db";
import { getChannelState } from "../../dbCache";
import { ROBLOX_CHANNELS } from "../../constants";
import { getVerificationConfig } from "../../verifyManager";
import { addBackButtonRow, addPanelFooter } from "../builders";
import type { PanelContext } from "../sections";

/** The read-only general-config overview of the panel. */

function count(sql: string, guildId: string): number {
  return (db.prepare(sql).get(guildId) as { c: number } | undefined)?.c ?? 0;
}

export function buildConfigPanel(guildId: string, ctx: PanelContext) {
  const cfg = getVerificationConfig(guildId);
  const alerts = count(`SELECT COUNT(*) AS c FROM alerts WHERE guildId = ? AND enabled = 1`, guildId);
  const executor =
    count(`SELECT COUNT(*) AS c FROM executorAlerts WHERE guildId = ? AND enabled = 1`, guildId) +
    count(`SELECT COUNT(*) AS c FROM executorChatStatusChannels WHERE guildId = ? AND enabled = 1`, guildId) +
    count(`SELECT COUNT(*) AS c FROM executorEmbedStatusChannels WHERE guildId = ? AND enabled = 1`, guildId);
  const join = count(`SELECT COUNT(*) AS c FROM memberJoinAlerts WHERE guildId = ? AND enabled = 1`, guildId);
  const protectedRooms = count(`SELECT COUNT(*) AS c FROM protectedRooms WHERE guildId = ?`, guildId);

  const versions = ROBLOX_CHANNELS.map((robloxChannel) => {
    const state = getChannelState(robloxChannel);
    return state ? `• ${robloxChannel}: \`${state.currentVersion}\`` : `• ${robloxChannel}: _ไม่เคยตรวจพบ_`;
  });

  const container = new ContainerBuilder().setAccentColor(0x3b82f6);
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent("# ⚙️ General Config"),
    new TextDisplayBuilder().setContent(
      `🔐 Verification: ${cfg ? `✅ เปิด (${cfg.verificationMode})` : "❌ ปิด"}\n` +
        `📡 Roblox Alerts: ${alerts}\n🤖 Executor Trackers: ${executor}\n` +
        `👋 Join Alerts: ${join}\n🔒 Protected Rooms: ${protectedRooms}`,
    ),
    new TextDisplayBuilder().setContent(`🎮 Roblox channels:\n${versions.join("\n")}`),
  );
  container.addSeparatorComponents(new SeparatorBuilder());
  addBackButtonRow(container, "panel:refresh:config");
  addPanelFooter(container);
  return container;
}
