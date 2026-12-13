import db from "../../lib/db";
import { client } from "../../lib/client";
import logger from "../../lib/logger";
import { ChannelType, PermissionFlagsBits, type TextChannel } from "discord.js";
import { getRobloxVersionDetails } from "../../lib/robloxVersion";
import { getChannelState } from "../../lib/dbCache";
import { normalizeName } from "./weao";

// ─── Renamed text channels ───────────────────────────────────────────────
// Text channels whose name the bot keeps updated: one per tracked executor
// (chat status, below) and one per guild for the bot's own Roblox-version
// status (bot chat). Both share findOrCreateTextChannel; they differ only in
// which table stores the channel id and whether an existing channel in the
// category is matched by name.

type FindOrCreateTextChannelOptions = {
  guildId: string;
  /** Category for a new channel; null = server root (bot chat only). */
  categoryId: string | null;
  /** Channel id stored in the DB, if one was created/found earlier. */
  storedChannelId: string | null;
  /** Name given to a newly created channel. */
  channelName: string;
  /** Reuse a same-named text channel already in the category (chat status). */
  matchExistingByName?: boolean;
  /** The stored channel no longer exists: log + clear the stored id. */
  onStoredChannelDeleted: () => void;
  /** Persist the channel id after finding/creating a channel. */
  onChannelResolved: (channelId: string) => void;
};

/**
 * Return the text channel for one status row: the stored channel when it
 * still exists, a same-named channel in the category when asked to match by
 * name, otherwise a freshly created one.
 */
async function findOrCreateTextChannel(
  options: FindOrCreateTextChannelOptions,
): Promise<TextChannel> {
  const guild = await client.guilds.fetch(options.guildId);
  const channels = await guild.channels.fetch();

  if (options.storedChannelId) {
    const existing = channels.get(options.storedChannelId);
    if (existing?.type === ChannelType.GuildText) return existing;

    // Channel was created previously but has been deleted from Discord!
    options.onStoredChannelDeleted();
  }

  const category = options.categoryId ? channels.get(options.categoryId) : undefined;
  if (options.categoryId && category?.type !== ChannelType.GuildCategory) {
    throw new Error(`Category ${options.categoryId} was not found.`);
  }

  if (options.matchExistingByName && options.categoryId) {
    const wantedName = normalizeName(options.channelName);
    const existing = channels.find(
      (channel) =>
        channel?.type === ChannelType.GuildText &&
        channel.parentId === options.categoryId &&
        normalizeName(channel.name.split("・").pop() ?? channel.name) === wantedName,
    );
    if (existing?.type === ChannelType.GuildText) {
      options.onChannelResolved(existing.id);
      return existing;
    }
  }

  const botMember = await guild.members.fetchMe();
  if (category && !category.permissionsFor?.(botMember)?.has(PermissionFlagsBits.ManageChannels)) {
    throw new Error("Bot is missing Manage Channels permission.");
  }

  const created = await guild.channels.create({
    name: options.channelName,
    type: ChannelType.GuildText,
    parent: options.categoryId ?? undefined,
  });

  options.onChannelResolved(created.id);
  return created;
}

// ─── Executor chat status (one renamed text channel per executor) ────────

type ChatStatusConfig = {
  guildId: string;
  categoryId: string;
  executorName: string;
  displayName: string;
  channelId: string | null;
};

function updateChatChannelId(config: ChatStatusConfig, channelId: string) {
  db.prepare(
    `UPDATE executorChatStatusChannels SET channelId = ?, updatedAt = ?
     WHERE guildId = ? AND executorName = ?`,
  ).run(channelId, Date.now(), config.guildId, config.executorName);
}

function findOrCreateExecutorChatChannel(config: ChatStatusConfig) {
  return findOrCreateTextChannel({
    guildId: config.guildId,
    categoryId: config.categoryId,
    storedChannelId: config.channelId,
    channelName: config.displayName,
    matchExistingByName: true,
    onStoredChannelDeleted: () => {
      logger.info(
        `Text channel ${config.channelId} was deleted by user — self-healing chat status config for ${config.executorName}`,
      );
      db.prepare(
        `UPDATE executorChatStatusChannels SET channelId = NULL WHERE guildId = ? AND executorName = ?`,
      ).run(config.guildId, config.executorName);
    },
    onChannelResolved: (channelId) => updateChatChannelId(config, channelId),
  });
}

export async function updateExecutorChatStatusChannels() {
  const rows = db
    .prepare(
      `SELECT guildId, categoryId, executorName, displayName, channelId
       FROM executorChatStatusChannels WHERE enabled = 1`,
    )
    .all() as ChatStatusConfig[];

  for (const row of rows) {
    try {
      const channel = await findOrCreateExecutorChatChannel(row);
      if (channel.name !== row.displayName) {
        await channel.setName(row.displayName, "Roblox executor status changed");
      }
    } catch (error) {
      logger.error(`Failed to update chat channel for ${row.executorName}:`, error);
    }
  }
}

// ─── Bot chat status (one renamed text channel per guild) ────────────────

type BotChatConfig = {
  guildId: string;
  categoryId: string | null;
  channelId: string | null;
  mode: string;
  displayName: string;
  robloxChannel: string;
};

/**
 * Resolve the display hash for each distinct Roblox channel ONCE per tick and
 * share it across all guild rows (previously every guild row awaited its own
 * fetch: N guilds = N requests per 60s tick).
 *
 * Reads the monitor's channelState first (refreshed every 10s, cached 9s) —
 * a state row only changes when the version actually changes, which is
 * exactly when a rename matters. A fresh fetch runs only for channels with
 * no recorded state yet (e.g. fresh DB), so the steady state makes ZERO
 * Roblox API calls from these ticks.
 */
async function resolveDisplayVersionsForRows(
  rows: { robloxChannel?: string | null }[],
): Promise<Map<string, string | null>> {
  const needed = new Set<string>();
  for (const row of rows) needed.add(row.robloxChannel || "LIVE");

  const resolved = new Map<string, string | null>();
  const missing: string[] = [];
  for (const robloxChannel of needed) {
    const state = getChannelState(robloxChannel);
    if (state?.currentVersion) resolved.set(robloxChannel, state.currentVersion);
    else missing.push(robloxChannel);
  }

  const fresh = await Promise.all(
    missing.map(async (robloxChannel) => {
      const details = await getRobloxVersionDetails(robloxChannel, { useCache: false });
      return [robloxChannel, details?.hash ?? null] as const;
    }),
  );
  for (const [robloxChannel, hash] of fresh) {
    if (hash) resolved.set(robloxChannel, hash);
  }
  return resolved;
}

function findOrCreateBotChatChannel(config: BotChatConfig, targetName: string) {
  return findOrCreateTextChannel({
    guildId: config.guildId,
    categoryId: config.categoryId,
    storedChannelId: config.channelId,
    channelName: targetName,
    onStoredChannelDeleted: () => {
      logger.info(
        `Bot chat channel ${config.channelId} was deleted by user — self-healing bot chat config`,
      );
      db.prepare(`UPDATE botChatChannels SET channelId = NULL WHERE guildId = ?`).run(
        config.guildId,
      );
    },
    onChannelResolved: (channelId) => {
      db.prepare(`UPDATE botChatChannels SET channelId = ?, updatedAt = ? WHERE guildId = ?`).run(
        channelId,
        Date.now(),
        config.guildId,
      );
    },
  });
}

export async function updateBotChatChannels() {
  const rows = db
    .prepare(
      `SELECT guildId, categoryId, channelId, mode, displayName, robloxChannel
       FROM botChatChannels WHERE enabled = 1`,
    )
    .all() as BotChatConfig[];

  // One lookup per distinct Roblox channel per tick (not per guild).
  const versionsByChannel = rows.some((row) => row.mode === "roblox-version")
    ? await resolveDisplayVersionsForRows(rows)
    : new Map<string, string | null>();

  for (const row of rows) {
    try {
      let displayName = row.displayName || "Bot Online";
      if (row.mode === "roblox-version") {
        const robloxVersion = versionsByChannel.get(row.robloxChannel || "LIVE");
        if (robloxVersion) {
          displayName = robloxVersion;
        }
      }

      const channel = await findOrCreateBotChatChannel(row, displayName);

      if (channel.name !== displayName) {
        await channel.setName(displayName, "Roblox version status update");
      }
    } catch (error) {
      logger.error(`Failed to update bot chat channel for guild ${row.guildId}:`, error);
    }
  }
}
