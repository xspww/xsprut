import db from "../lib/db";
import logger from "../lib/logger";
import { isTimeoutError } from "../lib/errorMessage";
import { getExecutorLastState, invalidateExecutorLastState } from "../lib/dbCache";
import {
  fetchExecutorData,
  fetchRobloxLiveVersion,
  type WeaoExploit,
} from "./executorStatus/weao";
import { sendExecutorUpdateAlert } from "./executorStatus/alerts";
import {
  updateBotChatChannels,
  updateExecutorChatStatusChannels,
} from "./executorStatus/namedChannels";
import { startEmbedStatusScheduler } from "./executorStatus/embedStatus";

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
export { forceRefreshEmbeds, startEmbedStatusScheduler } from "./executorStatus/embedStatus";

const CHECK_INTERVAL_MS = 60_000;

let monitoring = false;
// ─── Main Update Loop ─────────────────────────────────────────────────────

export async function updateExecutorStatusChannels() {
  const exploits = await fetchExecutorData();

  await updateExecutorLastState(exploits);

  // Update chat status embeds (per-executor)
  await updateExecutorChatStatusChannels();

  // Embed Status messages are refreshed by startEmbedStatusScheduler()
  // according to each row's intervalMs — do NOT call forceRefreshEmbeds() here.

  // Update bot chat status (Roblox version)
  await updateBotChatChannels();
}

/**
 * Record the version and status of every executor, and alert on a new one.
 *
 * Deduplication: only alert if updateStatus is true AND a version exists AND
 * the last alerted version differs from the current one.
 */
async function updateExecutorLastState(exploits: WeaoExploit[]) {
  let robloxVersion: string | null = null;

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
