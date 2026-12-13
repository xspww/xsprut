import db from "../../lib/db";
import { client } from "../../lib/client";
import logger from "../../lib/logger";
import {
  EMBED_REFRESH_INTERVAL_DEFAULT_MS,
  EMBED_SCHEDULER_TICK_MS,
} from "../../lib/constants";
import { sendV2Message } from "../../lib/v2Message";
import { errorCode, isTimeoutError } from "../../lib/errorMessage";
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MessageFlags,
  SectionBuilder,
  SeparatorBuilder,
  TextDisplayBuilder,
  ThumbnailBuilder,
  type Message,
  type TextBasedChannel,
} from "discord.js";
import {
  buildStatusMap,
  fetchExecutorData,
  fetchRobloxLiveVersion,
  formatLastBanwave,
  normalizeName,
  type WeaoExploit,
} from "./weao";

// ─── Embed Status Channels ───────────────────────────────────────────────

type EmbedStatusConfig = {
  guildId: string;
  channelId: string;
  messageId: string | null;
  executorName: string;
  displayName: string;
  customContent: string;
  intervalMs: number;
};

/** Refresh interval for a row: the stored value, or the default when unset/invalid. */
function normalizeEmbedIntervalMs(intervalMs: number | null | undefined): number {
  return intervalMs && intervalMs > 0 ? intervalMs : EMBED_REFRESH_INTERVAL_DEFAULT_MS;
}

async function updateExecutorEmbedStatusChannels(
  statusMap: Map<string, WeaoExploit>,
  robloxLiveVersion?: string | null,
) {
  const rawRows = db
    .prepare(
      `SELECT guildId, channelId, messageId, executorName, displayName, customContent, intervalMs
       FROM executorEmbedStatusChannels WHERE enabled = 1`,
    )
    .all() as (Omit<EmbedStatusConfig, "intervalMs"> & { intervalMs?: number | null })[];

  // Normalize intervalMs to a safe default for older rows and cast to proper type
  const rows: EmbedStatusConfig[] = rawRows.map((row) => ({
    ...row,
    intervalMs: normalizeEmbedIntervalMs(row.intervalMs),
  }));

  if (rows.length === 0) return;

  await applyEmbedStatusRows(rows, statusMap, robloxLiveVersion);
}

/**
 * Render + edit/send a specific set of embed status rows.
 * Used both by the global update path and the per-row scheduler.
 */
async function applyEmbedStatusRows(
  rows: EmbedStatusConfig[],
  statusMap: Map<string, WeaoExploit>,
  robloxLiveVersion?: string | null,
) {
  if (rows.length === 0) return;

  const rbxVer = robloxLiveVersion || (await fetchRobloxLiveVersion());

  for (const row of rows) {
    try {
      const container = buildEmbedStatusContainer(row, statusMap, rbxVer);
      const messageContent = row.customContent?.trim() || undefined;

      const ch = await client.channels.fetch(row.channelId);
      if (!ch?.isTextBased() || !ch.isSendable()) continue;

      const targetMsg = await findEmbedStatusMessage(ch, row);
      if (targetMsg) {
        await editEmbedStatusMessage(targetMsg, ch, container, messageContent, row);
      } else {
        await sendAndRememberEmbedMessage(row, ch, container, messageContent);
      }
    } catch (e) {
      if (errorCode(e) === 10003) {
        logger.warn(`Channel ${row.channelId} not found - disabling embed status config`);
        db.prepare(`UPDATE executorEmbedStatusChannels SET enabled = 0 WHERE channelId = ?`).run(row.channelId);
      } else {
        logger.error(`Failed to update embed status for ${row.executorName} in ${row.channelId}:`, e);
      }
    }
  }
}

/** The status message of a row, or null when it was deleted. */
async function findEmbedStatusMessage(
  ch: TextBasedChannel,
  row: EmbedStatusConfig,
): Promise<Message | null> {
  if (!row.messageId) return null;
  try {
    return await ch.messages.fetch(row.messageId);
  } catch {
    logger.info(
      `Components V2 message ${row.messageId} was deleted in channel ${row.channelId} — will recreate`,
    );
    return null;
  }
}

/**
 * Repaint an existing status message.
 *
 * A message that is not Components v2 cannot be switched to v2 by editing it,
 * so it is deleted and a fresh one is sent instead.
 */
async function editEmbedStatusMessage(
  targetMsg: Message,
  ch: TextBasedChannel,
  container: ContainerBuilder,
  messageContent: string | undefined,
  row: EmbedStatusConfig,
) {
  // ComponentsV2 messages cannot use the legacy `content` field on edit.
  // If we have custom content, inject it as a TextDisplay component so Discord accepts the request.
  const isComponentsV2Edit = (targetMsg.flags?.bitfield ?? 0) & MessageFlags.IsComponentsV2;

  if (isComponentsV2Edit && messageContent) {
    const customTextDisplay = new TextDisplayBuilder().setContent(messageContent);
    await targetMsg.edit({
      components: [customTextDisplay, container],
      flags: MessageFlags.IsComponentsV2,
    });
    return;
  }
  if (isComponentsV2Edit) {
    await targetMsg.edit({
      components: [container],
      flags: MessageFlags.IsComponentsV2,
    });
    return;
  }

  // Existing message is NOT ComponentsV2 — we can't switch a regular message to V2 via edit,
  // so delete the old message and send a fresh one.
  try {
    await targetMsg.delete();
  } catch {
    /* ignore */
  }
  await sendAndRememberEmbedMessage(row, ch, container, messageContent);
}

/** Build the status card of one executor row. */
function buildEmbedStatusContainer(
  row: EmbedStatusConfig,
  statusMap: Map<string, WeaoExploit>,
  rbxVer: string,
) {
  const searchKey = normalizeName(row.executorName);
  const exploit = statusMap.get(searchKey);

  const nowUnix = Math.floor(Date.now() / 1000);
  const isWorking = exploit?.updateStatus === true;
  const verDisplay = exploit?.version?.trim() || "N/A";
  const rbxVerDisplay = exploit?.rbxversion || rbxVer || "N/A";
  const websiteUrl = exploit?.websitelink?.trim();

  const accentColor = isWorking ? 0x22c55e : 0xef4444;

  // Largest heading (#) so the executor name renders big and bold —
  // applied to every executor since displayName is uppercased here.
  const headerText = `# ${row.displayName.toUpperCase()}`;
  const headerTextDisplay = new TextDisplayBuilder().setContent(headerText);

  const banwaveText = formatLastBanwave(exploit?.detectionReason);
  const productText = `**Product**\n• Version: \`${verDisplay}\`\n• Roblox Version: \`${rbxVerDisplay}\`\n• Status: ${isWorking ? "🟢 Working" : "🔴 Patched"}${banwaveText ? `\n• Last banwave: \`${banwaveText}\`` : ""}`;
  const productTextDisplay = new TextDisplayBuilder().setContent(productText);

  const timestampText = new TextDisplayBuilder().setContent(`-# Auto-updated. Last check: <t:${nowUnix}:R>`);

  const container = new ContainerBuilder().setAccentColor(accentColor);
  const logoUrl = exploit?.slug?.logo;

  if (logoUrl) {
    // Header + product info in a Section with the executor's logo as thumbnail.
    container.addSectionComponents(
      new SectionBuilder()
        .setThumbnailAccessory(new ThumbnailBuilder().setURL(logoUrl))
        .addTextDisplayComponents(headerTextDisplay, productTextDisplay),
    );
    container.addSeparatorComponents(new SeparatorBuilder());
  } else {
    container
      .addTextDisplayComponents(headerTextDisplay)
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(productTextDisplay)
      .addSeparatorComponents(new SeparatorBuilder());
  }

  if (websiteUrl && (websiteUrl.startsWith("http://") || websiteUrl.startsWith("https://"))) {
    const btn = new ButtonBuilder()
      .setLabel("Website")
      .setStyle(ButtonStyle.Link)
      .setURL(websiteUrl);
    container.addActionRowComponents(new ActionRowBuilder<ButtonBuilder>().addComponents(btn));
    container.addSeparatorComponents(new SeparatorBuilder());
  }

  container.addTextDisplayComponents(timestampText);

  return container;
}

/** Send a fresh status card and remember its message id. */
async function sendAndRememberEmbedMessage(
  row: EmbedStatusConfig,
  ch: TextBasedChannel,
  container: ContainerBuilder,
  messageContent: string | undefined,
) {
  const newMsg = await sendV2Message(ch, [container], messageContent);
  if (!newMsg) return;
  db.prepare(
    `UPDATE executorEmbedStatusChannels SET messageId = ?, updatedAt = ?
     WHERE guildId = ? AND channelId = ? AND executorName = ?`,
  ).run(newMsg.id, Date.now(), row.guildId, row.channelId, row.executorName);
}


// ─── Embed Status Scheduler (per-row intervalMs) ─────────────────────────

let embedSchedulerTick: NodeJS.Timeout | null = null;
const lastEmbedRefreshAt = new Map<string, number>();

function embedRowKey(row: { guildId: string; channelId: string; executorName: string }) {
  return `${row.guildId}:${row.channelId}:${row.executorName.toLowerCase()}`;
}

/**
 * Serialize every embed refresh (forceRefreshEmbeds + scheduler ticks) so two
 * refreshes can never run at the same time. Without this, a force-refresh can
 * overlap with a scheduler tick (or two ticks can overlap when a fetch is slow)
 * and both read a row with messageId = NULL, each sending its own embed and
 * leaving a duplicate card in the channel.
 */
let embedRefreshChain: Promise<void> = Promise.resolve();

function runSerialized<T>(fn: () => Promise<T>): Promise<T> {
  const run = embedRefreshChain.then(fn);
  embedRefreshChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/**
 * Force-refresh every enabled Embed Status row immediately.
 * Updates lastEmbedRefreshAt so the scheduler won't double-fire for the same window.
 */
export function forceRefreshEmbeds() {
  return runSerialized(async () => {
    const exploits = await fetchExecutorData();
    const statusMap = buildStatusMap(exploits);

    await updateExecutorEmbedStatusChannels(statusMap);

    // Mark every enabled row as just-refreshed so the per-row scheduler waits.
    const now = Date.now();
    const rows = db
      .prepare(
        `SELECT guildId, channelId, executorName FROM executorEmbedStatusChannels WHERE enabled = 1`,
      )
      .all() as { guildId: string; channelId: string; executorName: string }[];
    for (const row of rows) {
      lastEmbedRefreshAt.set(embedRowKey(row), now);
    }
  });
}

let embedSchedulerRunning = false;

async function embedSchedulerLoop() {
  // Never let ticks overlap: if the previous tick (or its queued refresh) is
  // still in-flight, skip this one instead of queueing up more fetches.
  if (embedSchedulerRunning) return;
  embedSchedulerRunning = true;
  try {
    await runSerialized(async () => {
      try {
        await runEmbedSchedulerTick();
      } catch (e) {
        if (isTimeoutError(e)) {
          // The WEAO API did not answer in time. The embeds keep their last
          // state until the next tick — an expected condition on a slow
          // network, not a defect worth a stack trace.
          logger.warn("Embed scheduler tick skipped — the WEAO API timed out");
        } else {
          logger.error("Embed scheduler tick failed:", e);
        }
      }
    });
  } finally {
    embedSchedulerRunning = false;
  }
}

/** One pass of the embed scheduler: refresh the rows whose interval is up. */
async function runEmbedSchedulerTick() {
  const rows = db
    .prepare(
      `SELECT guildId, channelId, executorName, intervalMs FROM executorEmbedStatusChannels WHERE enabled = 1`,
    )
    .all() as { guildId: string; channelId: string; executorName: string; intervalMs: number | null }[];

  if (rows.length === 0) return;

  const due = collectDueEmbedRows(rows);
  if (due.length === 0) return;

  const exploits = await fetchExecutorData();
  const statusMap = buildStatusMap(exploits);

  // Refresh only the due rows by re-using the per-row update path
  for (const row of due) {
    const key = embedRowKey(row);
    try {
      await refreshSingleEmbedStatusRow(row, statusMap);
      lastEmbedRefreshAt.set(key, Date.now());
    } catch (error) {
      logger.error(`Embed scheduler failed for ${row.executorName} in ${row.channelId}:`, error);
    }
  }
}

/**
 * The rows whose refresh interval has elapsed.
 *
 * Also garbage-collects the bookkeeping keys of rows that no longer exist.
 */
function collectDueEmbedRows(
  rows: { guildId: string; channelId: string; executorName: string; intervalMs: number | null }[],
): typeof rows {
  const now = Date.now();
  const due: typeof rows = [];
  const seenKeys = new Set<string>();

  for (const row of rows) {
    const key = embedRowKey(row);
    seenKeys.add(key);
    const interval = normalizeEmbedIntervalMs(row.intervalMs);
    const last = lastEmbedRefreshAt.get(key) ?? 0;
    if (now - last >= interval) due.push(row);
  }

  // Garbage-collect keys for rows that no longer exist
  for (const key of Array.from(lastEmbedRefreshAt.keys())) {
    if (!seenKeys.has(key)) lastEmbedRefreshAt.delete(key);
  }

  return due;
}

/**
 * Refresh a single Embed Status row (used by the per-row scheduler to avoid
 * re-editing every row when only a few are due).
 */
async function refreshSingleEmbedStatusRow(
  row: { guildId: string; channelId: string; executorName: string },
  statusMap: Map<string, WeaoExploit>,
) {
  const fullRow = db
    .prepare(
      `SELECT guildId, channelId, messageId, executorName, displayName, customContent, intervalMs
       FROM executorEmbedStatusChannels
       WHERE guildId = ? AND channelId = ? AND executorName = ? AND enabled = 1`,
    )
    .get(row.guildId, row.channelId, row.executorName) as EmbedStatusConfig | undefined;

  if (!fullRow) return;

  fullRow.intervalMs = normalizeEmbedIntervalMs(fullRow.intervalMs);

  await applyEmbedStatusRows([fullRow], statusMap);
}

export function startEmbedStatusScheduler() {
  if (embedSchedulerTick) {
    logger.info("Embed status scheduler already running.");
    return;
  }

  embedSchedulerTick = setInterval(() => {
    void embedSchedulerLoop();
  }, EMBED_SCHEDULER_TICK_MS);
  logger.info(`Embed status scheduler started (tick every ${EMBED_SCHEDULER_TICK_MS / 1000}s).`);
}


