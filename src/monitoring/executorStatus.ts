import db from "../lib/db";
import logger from "../lib/logger";
import { isTimeoutError } from "../lib/errorMessage";
import { getExecutorLastState, invalidateExecutorLastState } from "../lib/dbCache";
import {
  fetchExecutorData,
  fetchRobloxLiveVersion,
  snapshotOf,
  type WeaoExploit,
} from "./executorStatus/weao";
import { sendExecutorUpdateAlert } from "./executorStatus/alerts";
import {
  updateBotChatChannels,
  updateExecutorChatStatusChannels,
} from "./executorStatus/namedChannels";
import {
  refreshEmbedStatusForExecutors,
  startEmbedStatusScheduler,
} from "./executorStatus/embedStatus";

// Public surface of the executor-status monitor. Implementations live in
// ./executorStatus/ (weao, alerts, namedChannels, embedStatus); this file
// keeps the main polling loop and re-exports keep existing imports working.
export {
  fetchExecutorData,
  formatLastBanwave,
  resolveExecutorRobloxVersion,
} from "./executorStatus/weao";
export type { WeaoExploit } from "./executorStatus/weao";
export {
  buildExecutorAlertMessage,
  createExecutorUpdateContainer,
  sendExecutorUpdateAlert,
} from "./executorStatus/alerts";
export {
  updateBotChatChannels,
  updateExecutorChatStatusChannels,
} from "./executorStatus/namedChannels";
export {
  forceRefreshEmbeds,
  refreshEmbedStatusForExecutors,
  requestEmbedRefresh,
  startEmbedStatusScheduler,
} from "./executorStatus/embedStatus";

const CHECK_INTERVAL_MS = 60_000;

let monitoring = false;
// ─── Main Update Loop ─────────────────────────────────────────────────────

export async function updateExecutorStatusChannels() {
  const exploits = await fetchExecutorData();

  const batch = await updateExecutorLastState(exploits);
  if (batch.updated.length > 0) {
    // A detected update makes the Embed Status cards stale now, whether or
    // not an alert channel exists and whether or not its send succeeded.
    const snapshot = snapshotOf(
      exploits,
      batch.robloxLiveVersion ?? (await fetchRobloxLiveVersion()),
    );
    await refreshEmbedStatusForExecutors(batch.updated, snapshot);
  }

  // Update chat status embeds (per-executor)
  await updateExecutorChatStatusChannels();

  // Update bot chat status (Roblox version)
  await updateBotChatChannels();
}

/** What one update pass detected: newly versioned executors and the LIVE version. */
type ExecutorUpdateBatch = { updated: string[]; robloxLiveVersion: string | null };

/**
 * Record the version and status of every executor, and alert on a new one.
 *
 * Deduplication: only alert if updateStatus is true AND a version exists AND
 * the last alerted version differs from the current one. Returns the detected
 * updates so the caller can refresh their Embed Status cards.
 */
async function updateExecutorLastState(exploits: WeaoExploit[]): Promise<ExecutorUpdateBatch> {
  let robloxVersion: string | null = null;
  const updated: string[] = [];

  for (const exploit of exploits) {
    if (!exploit.title) continue;

    const last = getExecutorLastState(exploit.title);

    const currentVersion = exploit.version?.trim() || null;
    const currentStatus = exploit.updateStatus ? "WORKING" : "PATCHED";

    const shouldAlert =
      exploit.updateStatus &&
      currentVersion &&
      (!last || last.lastAlertedVersion !== currentVersion);

    if (shouldAlert) {
      if (!robloxVersion) robloxVersion = await fetchRobloxLiveVersion();
      updated.push(exploit.title);
      await sendExecutorUpdateAlert(exploit, robloxVersion, exploit.title);

      db.prepare(
        `INSERT INTO executorLastState (title, version, status, lastAlertedVersion, updatedAt) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(title) DO UPDATE SET version = excluded.version, status = excluded.status, lastAlertedVersion = excluded.lastAlertedVersion, updatedAt = excluded.updatedAt`,
      ).run(exploit.title, currentVersion, currentStatus, currentVersion, Date.now());
    } else {
      db.prepare(
        `INSERT INTO executorLastState (title, version, status, updatedAt) VALUES (?, ?, ?, ?)
         ON CONFLICT(title) DO UPDATE SET version = excluded.version, status = excluded.status, updatedAt = excluded.updatedAt`,
      ).run(exploit.title, currentVersion, currentStatus, Date.now());
    }
    // The cache now holds stale data for this executor — drop it.
    invalidateExecutorLastState(exploit.title);
  }

  return { updated, robloxLiveVersion: robloxVersion };
}


export function startExecutorStatusMonitoring() {
  if (monitoring) {
    logger.info("Executor status monitoring already running.");
    return;
  }

  monitoring = true;
  logger.info("Executor status monitoring running.");

  // Never let ticks overlap: when the network is slow a single cycle (WEAO
  // fetch + Discord REST calls) can outlast the 60s interval, and overlapping
  // cycles would flood Discord with duplicate renames/edits.
  let loopRunning = false;

  async function check() {
    if (loopRunning) return;
    loopRunning = true;
    try {
      await updateExecutorStatusChannels();
    } catch (error) {
      if (isTimeoutError(error)) {
        logger.warn("Executor status check skipped — the WEAO API timed out");
      } else {
        logger.error("Error while checking executor statuses:", error);
      }
    } finally {
      loopRunning = false;
    }
  }

  void check();
  setInterval(check, CHECK_INTERVAL_MS);

  // Per-row scheduler for Embed Status refresh intervals
  startEmbedStatusScheduler();
}
