import {
  ChatInputCommandInteraction,
  EmbedBuilder,
  Guild,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from "discord.js";
import db from "../lib/db";
import logger from "../lib/logger";
import { requireAdmin, requireGuild } from "../lib/guards";
import { getChannelState, invalidateAlerts } from "../lib/dbCache";
import {
  EMBED_REFRESH_INTERVAL_DEFAULT_MS,
  formatIntervalMs,
} from "../lib/constants";

export const data = new SlashCommandBuilder()
  .setName("config")
  .setDescription("⚙️ ดูภาพรวมการตั้งค่าทั้งหมดของเซิร์ฟเวอร์")
  .setDefaultMemberPermissions(PermissionFlagsBits.Administrator);

export async function execute(interaction: ChatInputCommandInteraction) {
  if (!(await requireAdmin(interaction))) return;
  if (!(await requireGuild(interaction))) return;

  const guildId = interaction.guildId!;
  // Auto-clean deleted channels from DB
  if (interaction.guild) {
    await cleanupStaleChannels(interaction.guild, guildId);
  }

  return interaction.reply({
    embeds: [buildSettingsEmbed(guildId)],
    flags: MessageFlags.Ephemeral,
  });
}

/**
 * Drop or detach every channel reference that no longer exists.
 *
 * A channel deleted in Discord leaves a dangling row behind; the background
 * refreshers would keep trying to rename it. Runs before the overview is
 * built so the embed shows the cleaned-up state.
 */
async function cleanupStaleChannels(guild: Guild, guildId: string) {
  try {
    const fetchedChannels = await guild.channels.fetch();
    const isGone = (channelId: string) => !fetchedChannels.has(channelId);

    // Delete the alert rows whose channel is gone (and refresh the cache).
    cleanStaleChannelRows(guildId, isGone, {
      table: "alerts",
      selectColumns: "channelId",
      actionSql: `DELETE FROM alerts WHERE guildId = ? AND channelId = ?`,
      actionParams: (row) => [row.channelId],
      afterCleanup: invalidateAlerts,
    });
    // Detach the executor text-status rows whose channel is gone.
    cleanStaleChannelRows(guildId, isGone, {
      table: "executorChatStatusChannels",
      selectColumns: "executorName, channelId",
      actionSql: `UPDATE executorChatStatusChannels SET channelId = NULL WHERE guildId = ? AND executorName = ?`,
      actionParams: (row) => [row.executorName],
    });
    // Delete the executor embed-status rows whose channel is gone, plus the
    // messages their feed owned. Scoped by channelId: one stale channel must
    // not delete the same executor's live rows in another channel.
    cleanStaleChannelRows(guildId, isGone, {
      table: "executorEmbedStatusMessages",
      selectColumns: "channelId",
      actionSql: `DELETE FROM executorEmbedStatusMessages WHERE guildId = ? AND channelId = ?`,
      actionParams: (row) => [row.channelId],
    });
    cleanStaleChannelRows(guildId, isGone, {
      table: "executorEmbedStatusChannels",
      selectColumns: "channelId",
      actionSql: `DELETE FROM executorEmbedStatusChannels WHERE guildId = ? AND channelId = ?`,
      actionParams: (row) => [row.channelId],
    });
    // Delete the join-alert row whose channel is gone.
    cleanStaleChannelRows(guildId, isGone, {
      table: "memberJoinAlerts",
      selectColumns: "channelId",
      actionSql: `DELETE FROM memberJoinAlerts WHERE guildId = ?`,
      actionParams: () => [],
    });
  } catch (e) {
    logger.error("Failed to auto-clean stale channels in /config:", e);
  }
}

/**
 * Run `actionSql` (guild id first, then `actionParams(row)`) for every row
 * of `table` in this guild whose channel no longer exists, then run the
 * optional `afterCleanup` hook (used to invalidate the alerts cache).
 */
function cleanStaleChannelRows(
  guildId: string,
  isGone: (channelId: string) => boolean,
  options: {
    table: string;
    selectColumns: string;
    actionSql: string;
    actionParams: (row: Record<string, unknown>) => unknown[];
    afterCleanup?: () => void;
  },
) {
  const rows = db
    .prepare(`SELECT ${options.selectColumns} FROM ${options.table} WHERE guildId = ?`)
    .all(guildId) as Record<string, unknown>[];
  for (const row of rows) {
    const channelId = row.channelId as string | null;
    if (channelId && isGone(channelId)) {
      db.prepare(options.actionSql).run(guildId, ...options.actionParams(row));
    }
  }
  options.afterCleanup?.();
}

// ─── Row shapes ────────────────────────────────────────────────────────────

type RobloxAlertRow = { channelId: string; robloxChannel: string; customContent: string };
type TrackerRow = {
  executorName: string;
  displayName: string;
  categoryId: string;
  channelId: string | null;
};
type EmbedTrackerRow = {
  executorName: string;
  displayName: string;
  channelId: string;
  intervalMs: number | null;
};
type ExecAlertRow = { channelId: string; executorName: string; displayName: string };
type JoinAlertRow = { channelId: string; customMessage: string };

/** Build the "Server Settings" overview embed for one guild. */
function buildSettingsEmbed(guildId: string): EmbedBuilder {
  const embed = new EmbedBuilder()
    .setTitle("📋 Server Settings")
    .setColor(0x3b82f6)
    .setTimestamp()
    .setFooter({ text: "Diff Team" });

  addVersionSection(embed);
  addRobloxAlertsSection(embed, guildId);
  addExecutorTrackerSections(embed, guildId);
  addJoinAlertSection(embed, guildId);
  addExecutorAlertSection(embed, guildId);

  return embed;
}

// ─── Embed sections ────────────────────────────────────────────────────────

/** Current Roblox versions, read from the cache — no API call. */
function addVersionSection(embed: EmbedBuilder) {
  const versionLines = (["LIVE", "ZBeta"] as const).map((robloxChannel) => {
    const state = getChannelState(robloxChannel);
    if (!state) return `• **${robloxChannel}:** _Never detected_`;
    const numericVersion = state.version ? ` (${state.version})` : "";
    return `• **${robloxChannel}:** \`${state.currentVersion}\`${numericVersion}`;
  });

  embed.addFields({
    name: "🎮 Current Roblox Versions",
    value: versionLines.join("\n"),
    inline: false,
  });
}

/** Roblox update alert channels, split by Roblox channel. */
function addRobloxAlertsSection(embed: EmbedBuilder, guildId: string) {
  const robloxAlerts = db
    .prepare(
      `SELECT channelId, robloxChannel, customContent FROM alerts
       WHERE guildId = ? AND enabled = 1 ORDER BY robloxChannel`,
    )
    .all(guildId) as RobloxAlertRow[];

  const liveAlerts = robloxAlerts.filter((alert) => alert.robloxChannel === "LIVE");
  const zbetaAlerts = robloxAlerts.filter((alert) => alert.robloxChannel === "ZBeta");
  const robloxLines: string[] = [];

  if (liveAlerts.length > 0) {
    robloxLines.push("**LIVE:**");
    robloxLines.push(...liveAlerts.map((alert) => `• <#${alert.channelId}>${alert.customContent.trim() ? ` — \`${alert.customContent}\`` : ""}`));
  }
  if (zbetaAlerts.length > 0) {
    if (robloxLines.length > 0) robloxLines.push("");
    robloxLines.push("**ZBeta:**");
    robloxLines.push(...zbetaAlerts.map((alert) => `• <#${alert.channelId}>${alert.customContent.trim() ? ` — \`${alert.customContent}\`` : ""}`));
  }

  embed.addFields({
    name: "🚨 Roblox Alerts",
    value: robloxLines.length > 0 ? robloxLines.join("\n") : "_Not configured_",
    inline: false,
  });
}

/** Executor trackers, one field per display mode. */
function addExecutorTrackerSections(embed: EmbedBuilder, guildId: string) {
  const chatTrackers = db
    .prepare(
      `SELECT executorName, displayName, categoryId, channelId FROM executorChatStatusChannels
       WHERE guildId = ? AND enabled = 1 ORDER BY executorName`,
    )
    .all(guildId) as TrackerRow[];

  const embedTrackers = db
    .prepare(
      `SELECT executorName, displayName, channelId, intervalMs FROM executorEmbedStatusChannels
       WHERE guildId = ? AND enabled = 1 ORDER BY executorName`,
    )
    .all(guildId) as EmbedTrackerRow[];

  embed.addFields({
    name: "💬 Executor Tracking (Text)",
    value:
      chatTrackers.length > 0
        ? chatTrackers
            .map(
              (tracker) =>
                `• **${tracker.displayName}** (\`${tracker.executorName}\`) → ${tracker.channelId ? `<#${tracker.channelId}>` : `Category \`${tracker.categoryId}\``}`,
            )
            .join("\n")
        : "_Not configured_",
    inline: false,
  });

  embed.addFields({
    name: "📊 Executor Tracking (Embed)",
    value:
      embedTrackers.length > 0
        ? embedTrackers
            .map((tracker) => {
              const interval = formatIntervalMs(tracker.intervalMs || EMBED_REFRESH_INTERVAL_DEFAULT_MS);
              return `• **${tracker.displayName}** (\`${tracker.executorName}\`) → <#${tracker.channelId}> (\`${interval}\`)`;
            })
            .join("\n")
        : "_Not configured_",
    inline: false,
  });
}

/** The channel that greets new members. */
function addJoinAlertSection(embed: EmbedBuilder, guildId: string) {
  const joinAlert = db
    .prepare(
      `SELECT channelId, customMessage FROM memberJoinAlerts WHERE guildId = ? AND enabled = 1`,
    )
    .get(guildId) as JoinAlertRow | undefined;

  embed.addFields({
    name: "👋 New Member Alerts",
    value: joinAlert
      ? `• <#${joinAlert.channelId}>${joinAlert.customMessage.trim() ? ` — \`${joinAlert.customMessage}\`` : ""}`
      : "_Not configured_",
    inline: false,
  });
}

/** Channels that get a message when an executor updates. */
function addExecutorAlertSection(embed: EmbedBuilder, guildId: string) {
  const execAlerts = db
    .prepare(`SELECT channelId, executorName, displayName FROM executorAlerts WHERE guildId = ? AND enabled = 1`)
    .all(guildId) as ExecAlertRow[];

  embed.addFields({
    name: "📢 Executor Update Alerts",
    value:
      execAlerts.length > 0
        ? execAlerts.map((alert) => `• **${alert.displayName}** (\`${alert.executorName}\`) → <#${alert.channelId}>`).join("\n")
        : "_Not configured_",
    inline: false,
  });
}
