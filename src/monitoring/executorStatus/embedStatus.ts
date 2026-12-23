import db from "../../lib/db";
import { client } from "../../lib/client";
import logger from "../../lib/logger";
import {
  EMBED_REFRESH_INTERVAL_DEFAULT_MS,
  EMBED_SCHEDULER_TICK_MS,
} from "../../lib/constants";
import {
  countV2Components,
  countV2TextChars,
  sendV2Message,
  V2_MAX_COMPONENTS,
  V2_MAX_TOP_LEVEL_COMPONENTS,
  V2_TEXT_BUDGET,
} from "../../lib/v2Message";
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
  type TextBasedChannel,
} from "discord.js";
import {
  fetchExecutorData,
  fetchRobloxLiveVersion,
  formatLastBanwave,
  normalizeName,
  snapshotOf,
  type ExecutorStatusSnapshot,
} from "./weao";

// ─── Embed Status feeds ──────────────────────────────────────────────────
// A feed is every enabled card of one Discord channel. It owns an ordered
// list of messages (slots) in executorEmbedStatusMessages: slot 0 is the
// primary message and extra slots hold the cards that did not fit.

/** One Embed Status card: a row of executorEmbedStatusChannels. */
export type EmbedStatusCard = {
  guildId: string;
  channelId: string;
  executorName: string;
  displayName: string;
  customContent: string;
  intervalMs: number;
};

/** Identity of one Embed Status feed. */
export type EmbedFeedKey = { guildId: string; channelId: string };

export type EmbedPlanLimits = {
  maxContainers: number;
  maxComponents: number;
  maxTextChars: number;
};

const DEFAULT_EMBED_PLAN_LIMITS: EmbedPlanLimits = {
  maxContainers: V2_MAX_TOP_LEVEL_COMPONENTS,
  maxComponents: V2_MAX_COMPONENTS,
  maxTextChars: V2_TEXT_BUDGET,
};

/** Refresh interval for a row: the stored value, or the default when unset/invalid. */
function normalizeEmbedIntervalMs(intervalMs: number | null | undefined): number {
  return intervalMs && intervalMs > 0 ? intervalMs : EMBED_REFRESH_INTERVAL_DEFAULT_MS;
}

function feedKeyId(key: EmbedFeedKey): string {
  return `${key.guildId}:${key.channelId}`;
}

// ─── Card rendering ──────────────────────────────────────────────────────

/** Build the status card of one executor card. */
function buildEmbedStatusContainer(
  card: EmbedStatusCard,
  snapshot: ExecutorStatusSnapshot,
  nowUnix: number,
): ContainerBuilder {
  const exploit = snapshot.byExecutor.get(normalizeName(card.executorName));

  const isWorking = exploit?.updateStatus === true;
  const verDisplay = exploit?.version?.trim() || "N/A";
  const rbxVerDisplay = exploit?.rbxversion || snapshot.robloxLiveVersion || "N/A";
  const websiteUrl = exploit?.websitelink?.trim();

  const accentColor = isWorking ? 0x22c55e : 0xef4444;

  // Largest heading (#) so the executor name renders big and bold.
  const headerText = `# ${card.displayName.toUpperCase()}`;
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

// ─── Message planning (pure) ─────────────────────────────────────────────

type PlannedEntry = {
  card: EmbedStatusCard;
  container: ContainerBuilder;
  textChars: number;
};

/**
 * Lay these cards out into Components v2 messages.
 *
 * One container per card, never merged. Cards are packed greedily in
 * case-insensitive executor-name order; a card that does not fit the current
 * message starts the next one, so no configured card is ever dropped. Limits
 * are the Discord caps (10 top-level containers, 40 components, 4,000 text
 * characters) and can be lowered by tests.
 */
export function planEmbedMessages(
  cards: readonly EmbedStatusCard[],
  snapshot: ExecutorStatusSnapshot,
  nowUnix: number,
  limits: EmbedPlanLimits = DEFAULT_EMBED_PLAN_LIMITS,
): ContainerBuilder[][] {
  return packByBaseCost(cards, snapshot, nowUnix, limits).map((entries) =>
    fillCustomContent(entries, limits.maxTextChars),
  );
}

function orderCards(cards: readonly EmbedStatusCard[]): EmbedStatusCard[] {
  return [...cards].sort((a, b) => {
    const left = normalizeName(a.executorName);
    const right = normalizeName(b.executorName);
    return left < right ? -1 : left > right ? 1 : 0;
  });
}

function packByBaseCost(
  cards: readonly EmbedStatusCard[],
  snapshot: ExecutorStatusSnapshot,
  nowUnix: number,
  limits: EmbedPlanLimits,
): PlannedEntry[][] {
  const messages: PlannedEntry[][] = [];
  let current: PlannedEntry[] = [];
  let components = 0;
  let textChars = 0;

  const flush = () => {
    if (current.length > 0) messages.push(current);
    current = [];
    components = 0;
    textChars = 0;
  };

  for (const card of orderCards(cards)) {
    const container = buildEmbedStatusContainer(card, snapshot, nowUnix);
    const entry: PlannedEntry = { card, container, textChars: countV2TextChars(container) };
    const cost = countV2Components(container) + (card.customContent.trim() ? 1 : 0);

    const fits =
      current.length > 0 &&
      current.length + 1 <= limits.maxContainers &&
      components + cost <= limits.maxComponents &&
      textChars + entry.textChars <= limits.maxTextChars;
    if (!fits) flush();

    const exceedsAlone =
      1 > limits.maxContainers ||
      cost > limits.maxComponents ||
      entry.textChars > limits.maxTextChars;
    if (exceedsAlone) {
      logger.warn(
        `Embed Status card for ${card.executorName} exceeds a Discord v2 limit on its own (components ${cost}/${limits.maxComponents}, text ${entry.textChars}/${limits.maxTextChars}) - rendering it alone`,
      );
      messages.push([entry]);
      continue;
    }

    current.push(entry);
    components += cost;
    textChars += entry.textChars;
  }
  flush();

  return messages;
}

/**
 * Give each card's custom content its share of the text budget left in its
 * message, rolling an unused share forward to the next card.
 */
function fillCustomContent(entries: PlannedEntry[], maxTextChars: number): ContainerBuilder[] {
  let remaining = maxTextChars - entries.reduce((sum, entry) => sum + entry.textChars, 0);
  const withCustom = entries.filter((entry) => entry.card.customContent.trim());

  withCustom.forEach((entry, index) => {
    const allowance = Math.floor(remaining / (withCustom.length - index));
    if (allowance <= 0) return;
    const text = truncateText(entry.card.customContent.trim(), allowance);
    if (!text) return;
    entry.container.addTextDisplayComponents(new TextDisplayBuilder().setContent(text));
    remaining -= text.length;
  });

  return entries.map((entry) => entry.container);
}

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  if (maxChars <= 1) return "…";
  return `${text.slice(0, maxChars - 1).trimEnd()}…`;
}

// ─── Feed storage ────────────────────────────────────────────────────────

function loadFeedCards(key: EmbedFeedKey): EmbedStatusCard[] {
  const rows = db
    .prepare(
      `SELECT guildId, channelId, executorName, displayName, customContent, intervalMs
       FROM executorEmbedStatusChannels
       WHERE guildId = ? AND channelId = ? AND enabled = 1`,
    )
    .all(key.guildId, key.channelId) as (Omit<EmbedStatusCard, "intervalMs"> & { intervalMs: number | null })[];

  return rows.map((row) => ({ ...row, intervalMs: normalizeEmbedIntervalMs(row.intervalMs) }));
}

function loadFeedSlots(key: EmbedFeedKey): Map<number, string> {
  const rows = db
    .prepare(
      `SELECT slot, messageId FROM executorEmbedStatusMessages
       WHERE guildId = ? AND channelId = ? AND messageId IS NOT NULL
       ORDER BY slot`,
    )
    .all(key.guildId, key.channelId) as { slot: number; messageId: string }[];

  return new Map(rows.map((row) => [row.slot, row.messageId]));
}

function saveFeedSlot(key: EmbedFeedKey, slot: number, messageId: string) {
  db.prepare(
    `INSERT INTO executorEmbedStatusMessages (guildId, channelId, slot, messageId, updatedAt)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(guildId, channelId, slot) DO UPDATE SET
       messageId = excluded.messageId, updatedAt = excluded.updatedAt`,
  ).run(key.guildId, key.channelId, slot, messageId, Date.now());
}

function clearFeedSlot(key: EmbedFeedKey, slot: number) {
  db.prepare(
    `DELETE FROM executorEmbedStatusMessages WHERE guildId = ? AND channelId = ? AND slot = ?`,
  ).run(key.guildId, key.channelId, slot);
}

function deleteFeedSlots(key: EmbedFeedKey) {
  db.prepare(
    `DELETE FROM executorEmbedStatusMessages WHERE guildId = ? AND channelId = ?`,
  ).run(key.guildId, key.channelId);
}

/** A card channel that no longer exists: disable its cards and forget its slots. */
function disableFeed(key: EmbedFeedKey) {
  db.prepare(
    `UPDATE executorEmbedStatusChannels SET enabled = 0 WHERE guildId = ? AND channelId = ?`,
  ).run(key.guildId, key.channelId);
  deleteFeedSlots(key);
  logger.warn(`Channel ${key.channelId} not found - disabling its Embed Status cards`);
}

// ─── Publisher (one coalescing drain) ─────────────────────────────────────

type PendingFeed = { key: EmbedFeedKey; snapshot?: ExecutorStatusSnapshot };
type EmbedWaiter = { at: number; resolve: () => void };

export type EmbedFeedIo = {
  fetchChannel: (channelId: string) => Promise<TextBasedChannel | null>;
};

const defaultFeedIo: EmbedFeedIo = {
  fetchChannel: async (channelId) => {
    const channel = await client.channels.fetch(channelId);
    return channel?.isTextBased() ? channel : null;
  },
};

const pendingFeeds = new Map<string, PendingFeed>();
const embedWaiters: EmbedWaiter[] = [];
const lastFeedRefreshAt = new Map<string, number>();
let embedDrain: Promise<void> | null = null;
let embedPassCount = 0;

/**
 * Queue a refresh for these feeds and resolve once a pass that includes them
 * has finished.
 *
 * Feeds coalesce: N requests for one feed inside the same pass publish it
 * once. A request made while a pass is running waits for the next pass, so
 * every returned promise covers a publish that started after the request.
 */
export function requestEmbedRefresh(
  keys: Iterable<EmbedFeedKey>,
  snapshot?: ExecutorStatusSnapshot,
): Promise<void> {
  let requested = 0;
  for (const key of keys) {
    requested += 1;
    const id = feedKeyId(key);
    const pending = pendingFeeds.get(id);
    if (pending) {
      if (snapshot) pending.snapshot = snapshot;
    } else {
      pendingFeeds.set(id, { key, snapshot });
    }
  }
  if (requested === 0) return Promise.resolve();

  const done = new Promise<void>((resolve) => embedWaiters.push({ at: embedPassCount, resolve }));
  void drainEmbedRefreshes();
  return done;
}

function drainEmbedRefreshes(): Promise<void> {
  if (embedDrain) return embedDrain;
  embedDrain = (async () => {
    try {
      while (pendingFeeds.size > 0) {
        const pass = new Map(pendingFeeds);
        pendingFeeds.clear();
        embedPassCount += 1;
        const passNumber = embedPassCount;
        try {
          await publishPass(pass);
        } finally {
          resolveEmbedWaiters(passNumber);
        }
      }
    } catch (error) {
      logger.error("Embed Status drain failed:", error);
    } finally {
      embedDrain = null;
    }
  })();
  return embedDrain;
}

/** Everyone who asked before this pass started is now covered by it. */
function resolveEmbedWaiters(passNumber: number) {
  for (let i = embedWaiters.length - 1; i >= 0; i--) {
    if (embedWaiters[i].at >= passNumber) continue;
    const [waiter] = embedWaiters.splice(i, 1);
    waiter.resolve();
  }
}

async function publishPass(pass: Map<string, PendingFeed>): Promise<void> {
  let shared: ExecutorStatusSnapshot | null = null;
  for (const pending of pass.values()) {
    try {
      let snapshot: ExecutorStatusSnapshot | null = pending.snapshot ?? shared;
      if (!snapshot) {
        snapshot = await loadSnapshot();
        shared = snapshot;
      }
      await publishFeed(pending.key, snapshot);
    } catch (error) {
      logger.error(`Embed Status publish failed for channel ${pending.key.channelId}:`, error);
    }
  }
}

async function loadSnapshot(): Promise<ExecutorStatusSnapshot> {
  const exploits = await fetchExecutorData();
  return snapshotOf(exploits, await fetchRobloxLiveVersion());
}

/**
 * Publish one feed from its current DB state: repaint the planned messages,
 * create the missing ones, delete surplus ones, and reset the feed clock.
 * `io` is injectable so tests drive the real slot bookkeeping without Discord.
 */
export async function publishFeed(
  key: EmbedFeedKey,
  snapshot: ExecutorStatusSnapshot,
  io: EmbedFeedIo = defaultFeedIo,
): Promise<void> {
  const cards = loadFeedCards(key);
  const slots = loadFeedSlots(key);

  if (cards.length === 0) {
    await discardFeed(key, slots, io);
    return;
  }

  const channel = await fetchFeedChannel(key, io);
  if (!channel) return;

  const planned = planEmbedMessages(cards, snapshot, Math.floor(Date.now() / 1000));
  if (await syncFeedMessages(key, channel, slots, planned)) {
    lastFeedRefreshAt.set(feedKeyId(key), Date.now());
  }
}

async function fetchFeedChannel(key: EmbedFeedKey, io: EmbedFeedIo): Promise<TextBasedChannel | null> {
  let channel: TextBasedChannel | null;
  try {
    channel = await io.fetchChannel(key.channelId);
  } catch (error) {
    if (errorCode(error) === 10003) {
      disableFeed(key);
    } else {
      logger.error(`Failed to fetch Embed Status channel ${key.channelId}:`, error);
    }
    return null;
  }

  if (!channel?.isTextBased() || !channel.isSendable()) {
    // Retry on the feed's next interval instead of every 5s tick.
    lastFeedRefreshAt.set(feedKeyId(key), Date.now());
    logger.warn(`Embed Status channel ${key.channelId} is not sendable - retrying next interval`);
    return null;
  }
  return channel;
}

/** No cards left: delete the feed's messages and forget its slots. */
async function discardFeed(key: EmbedFeedKey, slots: Map<number, string>, io: EmbedFeedIo) {
  let channel: TextBasedChannel | null = null;
  let channelGone = false;
  try {
    channel = await io.fetchChannel(key.channelId);
  } catch (error) {
    if (errorCode(error) === 10003) {
      channelGone = true;
    } else {
      // Keep the slots so a later refresh request retries the deletion.
      logger.error(`Failed to fetch Embed Status channel ${key.channelId}:`, error);
      return;
    }
  }

  if (channelGone) {
    deleteFeedSlots(key);
  } else if (channel?.isTextBased()) {
    for (const [slot, messageId] of slots) {
      if (await deleteSlotMessage(channel, messageId)) clearFeedSlot(key, slot);
    }
  } else {
    logger.warn(`Embed Status channel ${key.channelId} is not text-based - keeping its slots`);
    return;
  }
  lastFeedRefreshAt.set(feedKeyId(key), Date.now());
}

async function syncFeedMessages(
  key: EmbedFeedKey,
  channel: TextBasedChannel,
  slots: Map<number, string>,
  planned: ContainerBuilder[][],
): Promise<boolean> {
  let allSucceeded = true;
  for (let slot = 0; slot < planned.length; slot++) {
    const succeeded = await syncSlot(key, channel, slot, slots.get(slot) ?? null, planned[slot]);
    if (!succeeded) allSucceeded = false;
  }

  // Surplus messages are only removed once every planned slot is in place:
  // a failed publish keeps its old messages rather than losing cards.
  if (!allSucceeded) return false;

  for (const [slot, messageId] of slots) {
    if (slot < planned.length) continue;
    if (await deleteSlotMessage(channel, messageId)) clearFeedSlot(key, slot);
  }
  return true;
}

/** Bring one slot in line with its planned message. Returns false on failure. */
async function syncSlot(
  key: EmbedFeedKey,
  channel: TextBasedChannel,
  slot: number,
  messageId: string | null,
  containers: ContainerBuilder[],
): Promise<boolean> {
  try {
    if (messageId && (await repaintSlot(channel, messageId, containers))) return true;
    const sent = await sendV2Message(channel, containers);
    if (!sent) return false;
    saveFeedSlot(key, slot, sent.id);
    return true;
  } catch (error) {
    if (errorCode(error) === 10008) return replaceMissingSlot(key, channel, slot, containers);
    logger.error(`Embed Status publish failed for slot ${slot} of ${key.channelId}:`, error);
    return false;
  }
}

/** Repaint a message; returns false when it has to be re-sent instead. */
async function repaintSlot(
  channel: TextBasedChannel,
  messageId: string,
  containers: ContainerBuilder[],
): Promise<boolean> {
  const message = await channel.messages.fetch(messageId);
  const isV2 = ((message.flags?.bitfield ?? 0) & MessageFlags.IsComponentsV2) !== 0;
  if (!isV2) {
    // A legacy message cannot be switched to Components v2 by editing it.
    await message.delete().catch(() => undefined);
    return false;
  }
  await message.edit({ components: containers, flags: MessageFlags.IsComponentsV2 });
  return true;
}

async function replaceMissingSlot(
  key: EmbedFeedKey,
  channel: TextBasedChannel,
  slot: number,
  containers: ContainerBuilder[],
): Promise<boolean> {
  clearFeedSlot(key, slot);
  try {
    const sent = await sendV2Message(channel, containers);
    if (!sent) return false;
    saveFeedSlot(key, slot, sent.id);
    return true;
  } catch (error) {
    logger.error(`Embed Status replacement failed for slot ${slot} of ${key.channelId}:`, error);
    return false;
  }
}

/** Delete one slot message. Returns true when it is gone for good. */
async function deleteSlotMessage(channel: TextBasedChannel, messageId: string): Promise<boolean> {
  try {
    const message = await channel.messages.fetch(messageId);
    await message.delete();
    return true;
  } catch (error) {
    const code = errorCode(error);
    if (code === 10008 || code === 10003) return true;
    logger.error(`Failed to delete Embed Status message ${messageId}:`, error);
    return false;
  }
}

// ─── Scheduler (one clock per feed) ───────────────────────────────────────

let embedSchedulerTick: NodeJS.Timeout | null = null;
let embedSchedulerRunning = false;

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

async function embedSchedulerLoop() {
  if (embedSchedulerRunning) return;
  embedSchedulerRunning = true;
  try {
    await runEmbedSchedulerTick();
  } catch (e) {
    if (isTimeoutError(e)) {
      logger.warn("Embed scheduler tick skipped - the WEAO API timed out");
    } else {
      logger.error("Embed scheduler tick failed:", e);
    }
  } finally {
    embedSchedulerRunning = false;
  }
}

async function runEmbedSchedulerTick() {
  const rows = db
    .prepare(
      `SELECT guildId, channelId, intervalMs
       FROM executorEmbedStatusChannels WHERE enabled = 1`,
    )
    .all() as { guildId: string; channelId: string; intervalMs: number | null }[];

  const due = collectDueFeeds(rows);
  if (due.length === 0) return;

  await requestEmbedRefresh(due);
}

/**
 * The feeds whose refresh interval has elapsed: a feed is due when any of its
 * cards is due. Also garbage-collects clocks of feeds that no longer exist.
 */
function collectDueFeeds(
  rows: { guildId: string; channelId: string; intervalMs: number | null }[],
): EmbedFeedKey[] {
  const now = Date.now();
  const due = new Map<string, EmbedFeedKey>();
  const seen = new Set<string>();

  for (const row of rows) {
    const key = { guildId: row.guildId, channelId: row.channelId };
    const id = feedKeyId(key);
    seen.add(id);
    const interval = normalizeEmbedIntervalMs(row.intervalMs);
    const last = lastFeedRefreshAt.get(id) ?? 0;
    if (now - last >= interval) due.set(id, key);
  }

  for (const id of Array.from(lastFeedRefreshAt.keys())) {
    if (!seen.has(id)) lastFeedRefreshAt.delete(id);
  }

  return [...due.values()];
}

// ─── Entry points ────────────────────────────────────────────────────────

/**
 * Refresh every Embed Status feed after a Roblox LIVE update was detected.
 *
 * The new hash is passed in so a card that falls back to the LIVE version
 * repaints with the version the monitor just detected instead of one from the
 * short-lived version cache. Rejections propagate: the caller decides how a
 * failed refresh is handled (it must never affect update detection).
 */
export async function refreshEmbedStatusForRobloxUpdate(
  robloxLiveVersion: string,
): Promise<void> {
  const feeds = db
    .prepare(
      `SELECT DISTINCT guildId, channelId FROM executorEmbedStatusChannels WHERE enabled = 1`,
    )
    .all() as EmbedFeedKey[];
  if (feeds.length === 0) return;

  const exploits = await fetchExecutorData();
  await requestEmbedRefresh(feeds, snapshotOf(exploits, robloxLiveVersion));
}

/** Force-refresh every enabled feed immediately. */
export async function forceRefreshEmbeds(): Promise<void> {
  const feeds = db
    .prepare(
      `SELECT DISTINCT guildId, channelId FROM executorEmbedStatusChannels WHERE enabled = 1
       UNION
       SELECT DISTINCT guildId, channelId FROM executorEmbedStatusMessages`,
    )
    .all() as EmbedFeedKey[];

  await requestEmbedRefresh(feeds);
}

/**
 * Refresh the feeds that show one of these executors, right after a WEAO
 * update was detected for them. `snapshot` lets the caller reuse its fetch.
 */
export function refreshEmbedStatusForExecutors(
  executorNames: Iterable<string>,
  snapshot?: ExecutorStatusSnapshot,
): Promise<void> {
  const names = new Set(Array.from(executorNames, (name) => normalizeName(name)));
  if (names.size === 0) return Promise.resolve();

  const rows = db
    .prepare(
      `SELECT guildId, channelId, executorName
       FROM executorEmbedStatusChannels WHERE enabled = 1`,
    )
    .all() as { guildId: string; channelId: string; executorName: string }[];

  const feeds = new Map<string, EmbedFeedKey>();
  for (const row of rows) {
    if (!names.has(normalizeName(row.executorName))) continue;
    const key = { guildId: row.guildId, channelId: row.channelId };
    feeds.set(feedKeyId(key), key);
  }

  return requestEmbedRefresh(feeds.values(), snapshot);
}
