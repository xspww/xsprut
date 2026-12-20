import { ChatInputCommandInteraction, MessageFlags } from "discord.js";
import db from "../../lib/db";
import logger from "../../lib/logger";
import { invalidateExecutorAlerts } from "../../lib/dbCache";
import {
  forceRefreshEmbeds,
  requestEmbedRefresh,
  updateExecutorChatStatusChannels,
  updateExecutorStatusChannels,
} from "../../monitoring/executorStatus";
import { EMBED_REFRESH_INTERVAL_DEFAULT_MS, formatIntervalMs } from "../../lib/constants";
import {
  replyError,
  resolveIntervalOption,
  unknownChoice,
  type OptionChannel,
} from "./shared";

/** `/ex track` — Executor status and update tracking. */

type ChatChannelRow = { channelId: string | null };
type AlertListRow = { channelId: string | null; executorName: string; displayName: string };
type EmbedListRow = AlertListRow & { intervalMs: number | null };
type ChatListRow = {
  executorName: string;
  displayName: string;
  categoryId: string | null;
  channelId: string | null;
};

export async function handleTrack(interaction: ChatInputCommandInteraction, sub: string) {
  switch (sub) {
    case "add":
      return trackAdd(interaction);
    case "remove":
      return trackRemove(interaction);
    case "edit":
      return trackEdit(interaction);
    case "list":
      return trackList(interaction);
    case "refresh":
      return trackRefresh(interaction);
    default:
      return unknownChoice(interaction, "subcommand", sub);
  }
}

// ─── /ex track add ─────────────────────────────────────────────────────────

async function trackAdd(interaction: ChatInputCommandInteraction) {
  const trackerType = interaction.options.getString("display", true);
  // Use the executor name (from WEAO) directly as the display name — no display_name input needed
  const executorName = interaction.options.getString("executor", true);
  const channel = interaction.options.getChannel("channel", false);
  const category = interaction.options.getChannel("category", false);

  if (trackerType === "alert") {
    return addAlertTracker(interaction, executorName, channel);
  }
  if (trackerType === "embed") {
    return addEmbedTracker(interaction, executorName, channel);
  }
  if (trackerType === "chat") {
    return addChatStatusTracker(interaction, executorName, category);
  }
  return unknownChoice(interaction, "tracker type", trackerType);
}

async function addAlertTracker(
  interaction: ChatInputCommandInteraction,
  executorName: string,
  channel: OptionChannel | null,
) {
  if (!channel) {
    return replyError(interaction, "❌ Please specify a **channel** (text channel) for alerts");
  }

  const alertContent = interaction.options.getString("content") ?? "";
  db.prepare(
    `INSERT INTO executorAlerts (guildId, channelId, executorName, displayName, customContent, enabled)
     VALUES (?, ?, ?, ?, ?, 1)
     ON CONFLICT(guildId, channelId, executorName) DO UPDATE SET displayName = excluded.displayName, customContent = excluded.customContent, enabled = 1`,
  ).run(interaction.guildId, channel.id, executorName, executorName, alertContent);
  invalidateExecutorAlerts();

  return interaction.reply({
    content: `✅ Alert Message for **${executorName}** in <#${channel.id}> has been set up`,
    flags: MessageFlags.Ephemeral,
  });
}

async function addEmbedTracker(
  interaction: ChatInputCommandInteraction,
  executorName: string,
  channel: OptionChannel | null,
) {
  if (!channel) {
    return replyError(interaction, "❌ Please specify a **channel** (text channel) for Embed Status");
  }
  const customContent = interaction.options.getString("content") ?? "";

  const intervalOption = await resolveIntervalOption(
    interaction,
    interaction.options.getString("interval"),
    EMBED_REFRESH_INTERVAL_DEFAULT_MS,
    true,
  );
  if (!intervalOption.ok) return;
  const intervalMs = intervalOption.intervalMs ?? EMBED_REFRESH_INTERVAL_DEFAULT_MS;

  db.prepare(
    `INSERT INTO executorEmbedStatusChannels (guildId, channelId, executorName, displayName, customContent, intervalMs, enabled, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, 1, ?)
     ON CONFLICT(guildId, channelId, executorName) DO UPDATE SET displayName = excluded.displayName, customContent = excluded.customContent, intervalMs = excluded.intervalMs, enabled = 1, updatedAt = excluded.updatedAt`,
  ).run(interaction.guildId, channel.id, executorName, executorName, customContent, intervalMs, Date.now());

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  await requestEmbedRefresh([{ guildId: interaction.guildId!, channelId: channel.id }]);

  return interaction.editReply(
    `✅ Status embed for **${executorName}** in <#${channel.id}> has been set up (auto-updates every **${formatIntervalMs(intervalMs)}**)`,
  );
}

async function addChatStatusTracker(
  interaction: ChatInputCommandInteraction,
  executorName: string,
  category: OptionChannel | null,
) {
  if (!category) {
    return replyError(interaction, "❌ Please specify a **category** for the bot to create a channel in");
  }

  db.prepare(
    `INSERT INTO executorChatStatusChannels (guildId, categoryId, executorName, displayName, channelId, updatedAt)
     VALUES (?, ?, ?, ?, NULL, ?)
     ON CONFLICT(guildId, executorName) DO UPDATE SET
       categoryId = excluded.categoryId,
       displayName = excluded.displayName,
       enabled = 1,
       updatedAt = excluded.updatedAt`,
  ).run(interaction.guildId, category.id, executorName, executorName, Date.now());

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  await updateExecutorChatStatusChannels();

  return interaction.editReply(
    `✅ Text Status for **${executorName}** in category \`${category.id}\` has been set up`,
  );
}

// ─── /ex track remove ──────────────────────────────────────────────────────

async function trackRemove(interaction: ChatInputCommandInteraction) {
  const trackerType = interaction.options.getString("display", true);
  const executorName = interaction.options.getString("executor", true);
  const channel = interaction.options.getChannel("channel", false);

  if (trackerType === "embed") {
    return removeEmbedTracker(interaction, executorName, channel);
  }
  if (trackerType === "alert") {
    return removeAlertTracker(interaction, executorName, channel);
  }
  if (trackerType === "chat") {
    return removeChatStatusTracker(interaction, executorName);
  }
  return unknownChoice(interaction, "tracker type", trackerType);
}

/**
 * Delete one executor's tracker rows from `table`, optionally restricted to
 * one channel. Executor names match case-insensitively.
 */
function deleteExecutorTrackerRows(
  table: string,
  guildId: string | null,
  executorName: string,
  channelId: string | null,
) {
  const normalizedName = executorName.toLowerCase();
  return channelId
    ? db
        .prepare(
          `DELETE FROM ${table} WHERE guildId = ? AND channelId = ? AND LOWER(executorName) = ?`,
        )
        .run(guildId, channelId, normalizedName)
    : db
        .prepare(`DELETE FROM ${table} WHERE guildId = ? AND LOWER(executorName) = ?`)
        .run(guildId, normalizedName);
}

async function removeEmbedTracker(
  interaction: ChatInputCommandInteraction,
  executorName: string,
  channel: OptionChannel | null,
) {
  // Collect the affected feeds before the rows disappear: the publisher
  // deletes each message once its feed has no cards left.
  const rows = db
    .prepare(`SELECT channelId FROM executorEmbedStatusChannels WHERE guildId = ? AND LOWER(executorName) = ?`)
    .all(interaction.guildId, executorName.toLowerCase()) as { channelId: string }[];
  const affected = channel ? rows.filter((row) => row.channelId === channel.id) : rows;

  const result = deleteExecutorTrackerRows(
    "executorEmbedStatusChannels",
    interaction.guildId,
    executorName,
    channel?.id ?? null,
  );

  await requestEmbedRefresh(
    affected.map((row) => ({ guildId: interaction.guildId!, channelId: row.channelId })),
  );

  return interaction.reply({
    content: result.changes
      ? `✅ Embed Status for **${executorName}** has been removed`
      : `❌ No Embed Status configuration found for **${executorName}**`,
    flags: MessageFlags.Ephemeral,
  });
}

async function removeAlertTracker(
  interaction: ChatInputCommandInteraction,
  executorName: string,
  channel: OptionChannel | null,
) {
  const result = deleteExecutorTrackerRows(
    "executorAlerts",
    interaction.guildId,
    executorName,
    channel?.id ?? null,
  );
  invalidateExecutorAlerts();

  return interaction.reply({
    content: result.changes
      ? `✅ Alerts for **${executorName}** have been removed from Alert Messages`
      : `❌ No Alert Message configuration found for **${executorName}**`,
    flags: MessageFlags.Ephemeral,
  });
}

async function removeChatStatusTracker(
  interaction: ChatInputCommandInteraction,
  executorName: string,
) {
  const row = db
    .prepare(`SELECT channelId FROM executorChatStatusChannels WHERE guildId = ? AND LOWER(executorName) = ?`)
    .get(interaction.guildId, executorName.toLowerCase()) as ChatChannelRow | undefined;

  if (row?.channelId && interaction.guild) {
    try {
      const ch = await interaction.guild.channels.fetch(row.channelId);
      if (ch) await ch.delete("Removed via /ex track remove (chat)");
    } catch (e) {
      logger.error(`Failed to delete chat channel ${row.channelId}:`, e);
    }
  }

  const result = db
    .prepare(`DELETE FROM executorChatStatusChannels WHERE guildId = ? AND LOWER(executorName) = ?`)
    .run(interaction.guildId, executorName.toLowerCase());

  return interaction.reply({
    content: result.changes
      ? `✅ Text Status for **${executorName}** has been removed`
      : `❌ No Text Status configuration found for **${executorName}**`,
    flags: MessageFlags.Ephemeral,
  });
}

// ─── /ex track edit ────────────────────────────────────────────────────────

async function trackEdit(interaction: ChatInputCommandInteraction) {
  const executorName = interaction.options.getString("executor", true);
  const newContent = interaction.options.getString("content");
  const newIntervalRaw = interaction.options.getString("interval");

  if (newContent === null && newIntervalRaw === null) {
    return replyError(
      interaction,
      "❌ Please specify at least one thing to edit (**content** or **interval**)",
    );
  }

  const intervalOption = await resolveIntervalOption(interaction, newIntervalRaw, null);
  if (!intervalOption.ok) return;
  const newIntervalMs = intervalOption.intervalMs;

  const embedChannels = updateEmbedTracker(interaction, executorName, newContent, newIntervalMs);
  const alertUpdated = updateAlertTracker(interaction, executorName, newContent);

  if (embedChannels.length === 0 && !alertUpdated) {
    return replyError(interaction, `❌ No configuration found for **${executorName}**`);
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  if (embedChannels.length > 0) {
    await requestEmbedRefresh(
      embedChannels.map((channelId) => ({ guildId: interaction.guildId!, channelId })),
    );
  }

  const intervalNote =
    newIntervalMs !== null ? ` (auto-updates every **${formatIntervalMs(newIntervalMs)}**)` : "";
  return interaction.editReply(
    `✅ Settings for **${executorName}** have been updated and embeds/status refreshed${intervalNote}`,
  );
}

/** Apply an embed edit and return the channel ids of the feeds it touched. */
function updateEmbedTracker(
  interaction: ChatInputCommandInteraction,
  executorName: string,
  newContent: string | null,
  newIntervalMs: number | null,
): string[] {
  const embedRows = db
    .prepare(`SELECT channelId FROM executorEmbedStatusChannels WHERE guildId = ? AND LOWER(executorName) = ?`)
    .all(interaction.guildId, executorName.toLowerCase()) as { channelId: string }[];
  if (embedRows.length === 0) return [];

  if (newContent !== null) {
    db.prepare(
      `UPDATE executorEmbedStatusChannels SET customContent = ?, updatedAt = ? WHERE guildId = ? AND LOWER(executorName) = ?`,
    ).run(newContent, Date.now(), interaction.guildId, executorName.toLowerCase());
  }
  if (newIntervalMs !== null) {
    db.prepare(
      `UPDATE executorEmbedStatusChannels SET intervalMs = ?, updatedAt = ? WHERE guildId = ? AND LOWER(executorName) = ?`,
    ).run(newIntervalMs, Date.now(), interaction.guildId, executorName.toLowerCase());
  }
  return embedRows.map((row) => row.channelId);
}

function updateAlertTracker(
  interaction: ChatInputCommandInteraction,
  executorName: string,
  newContent: string | null,
): boolean {
  const alertRow = db
    .prepare(`SELECT channelId FROM executorAlerts WHERE guildId = ? AND LOWER(executorName) = ?`)
    .get(interaction.guildId, executorName.toLowerCase());
  if (!alertRow) return false;

  if (newContent !== null) {
    db.prepare(
      `UPDATE executorAlerts SET customContent = ? WHERE guildId = ? AND LOWER(executorName) = ?`,
    ).run(newContent, interaction.guildId, executorName.toLowerCase());
  }
  invalidateExecutorAlerts();
  return true;
}

// ─── /ex track list ────────────────────────────────────────────────────────

async function trackList(interaction: ChatInputCommandInteraction) {
  const alerts = db
    .prepare(`SELECT channelId, executorName, displayName FROM executorAlerts WHERE guildId = ? AND enabled = 1`)
    .all(interaction.guildId) as AlertListRow[];
  const embeds = db
    .prepare(`SELECT channelId, executorName, displayName, intervalMs FROM executorEmbedStatusChannels WHERE guildId = ? AND enabled = 1`)
    .all(interaction.guildId) as EmbedListRow[];
  const chat = db
    .prepare(`SELECT executorName, displayName, categoryId, channelId FROM executorChatStatusChannels WHERE guildId = ? AND enabled = 1`)
    .all(interaction.guildId) as ChatListRow[];

  if (alerts.length === 0 && embeds.length === 0 && chat.length === 0) {
    return interaction.reply({ content: "_No configurations yet_", flags: MessageFlags.Ephemeral });
  }

  return interaction.reply({
    content: buildTrackerList(alerts, embeds, chat).join("\n"),
    flags: MessageFlags.Ephemeral,
  });
}

function buildTrackerList(
  alerts: AlertListRow[],
  embeds: EmbedListRow[],
  chat: ChatListRow[],
): string[] {
  const lines: string[] = [];

  if (alerts.length > 0) {
    lines.push("**📢 Alert Messages:**");
    lines.push(...alerts.map((alert) => `• **${alert.displayName}** (\`${alert.executorName}\`) → <#${alert.channelId}>`));
  }
  if (embeds.length > 0) {
    if (lines.length > 0) lines.push("");
    lines.push("**📊 Embed Status (Auto-updated):**");
    lines.push(...embedTrackerLines(embeds));
  }
  if (chat.length > 0) {
    if (lines.length > 0) lines.push("");
    lines.push("**💬 Text Status:**");
    lines.push(...chatTrackerLines(chat));
  }

  return lines;
}

function embedTrackerLines(embeds: EmbedListRow[]): string[] {
  return embeds.map((embed) => {
    const interval = formatIntervalMs(embed.intervalMs || EMBED_REFRESH_INTERVAL_DEFAULT_MS);
    return `• **${embed.displayName}** (\`${embed.executorName}\`) → <#${embed.channelId}> (\`${interval}\`)`;
  });
}

function chatTrackerLines(chat: ChatListRow[]): string[] {
  return chat.map(
    (tracker) =>
      `• **${tracker.displayName}** (\`${tracker.executorName}\`) → ${
        tracker.channelId ? `<#${tracker.channelId}>` : `Category: \`${tracker.categoryId}\``
      }`,
  );
}

// ─── /ex track refresh ─────────────────────────────────────────────────────

async function trackRefresh(interaction: ChatInputCommandInteraction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  await updateExecutorStatusChannels(); // This also updates chat channels
  await forceRefreshEmbeds();
  return interaction.editReply("✅ All Executor statuses have been force-updated");
}
