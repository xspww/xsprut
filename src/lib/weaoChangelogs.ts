import { fetchJsonWithRetry } from "./http";
import logger from "./logger";

// WEAO tracks changelogs separately from the exploit list. Each exploit entry
// from /api/status/exploits carries the key needed to fetch them:
//
//   GET https://weao.xyz/api/status/exploits/changelogs/WEAO4a1f93j6
//   { trackerId, name, displayName,
//     changelogs: [{ version, changelog, timestamp, date, supportedRobloxVersion, updated }],
//     count }
//
// The payload can be huge (Velocity has 3,000+ entries), so keep only the
// newest usable entry and cache it. Changelogs are only read when an update
// alert is about to be sent — not on every monitor tick.

const CHANGELOGS_URL = "https://weao.xyz/api/status/exploits/changelogs";
const CACHE_TTL_MS = 5 * 60_000;
const FAILURE_LOG_INTERVAL_MS = 10 * 60_000;

// A Components v2 message allows 4,000 characters across its text displays.
// Leave room for the heading, fences and the rest of the alert card.
export const ALERT_CHANGELOG_MAX_CHARS = 3_500;

export type WeaoChangelogEntry = {
  version?: string;
  changelog?: string;
  timestamp?: number;
  date?: string;
  supportedRobloxVersion?: string;
  updated?: boolean;
};

type FetchJson = (url: string) => Promise<unknown>;

const cache = new Map<string, { at: number; entry: WeaoChangelogEntry | null }>();
let lastFailureLogAt = 0;

/**
 * Pick the newest entry that actually has change text. WEAO's entries are not
 * guaranteed to be ordered and versions can repeat, so `timestamp` is the only
 * reliable ordering key (with `date` as a fallback).
 */
export function pickLatestChangelog(payload: unknown): WeaoChangelogEntry | null {
  if (!payload || typeof payload !== "object") return null;
  const entries = (payload as { changelogs?: WeaoChangelogEntry[] }).changelogs;
  if (!Array.isArray(entries)) return null;

  let latest: WeaoChangelogEntry | null = null;
  let latestAt = -Infinity;

  for (const entry of entries) {
    if (!entry || typeof entry !== "object" || typeof entry.changelog !== "string" || !entry.changelog.trim()) {
      continue;
    }
    const at =
      typeof entry.timestamp === "number" && Number.isFinite(entry.timestamp)
        ? entry.timestamp
        : typeof entry.date === "string"
          ? Date.parse(entry.date)
          : NaN;
    const order = Number.isFinite(at) ? at : 0;
    if (order > latestAt) {
      latest = entry;
      latestAt = order;
    }
  }

  return latest;
}

function defaultFetchJson(url: string): Promise<unknown> {
  return fetchJsonWithRetry(url, {
    retries: 2,
    timeoutMs: 8_000,
    headers: { "User-Agent": "WEAO-3PService", Accept: "application/json" },
  });
}

/**
 * Fetch (or serve cached) the newest changelog for one trackerId. Never throws:
 * an unreachable API or a 404 simply means the alert is sent without a changelog.
 * `fetchJson` is injectable so tests never hit the network.
 */
export async function fetchWeaoLatestChangelog(
  trackerId: string | null | undefined,
  fetchJson: FetchJson = defaultFetchJson,
): Promise<WeaoChangelogEntry | null> {
  const id = trackerId?.trim();
  if (!id) return null;

  const cached = cache.get(id);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.entry;

  let entry: WeaoChangelogEntry | null = null;
  try {
    const payload = await fetchJson(`${CHANGELOGS_URL}/${encodeURIComponent(id)}`);
    entry = pickLatestChangelog(payload);
  } catch {
    const now = Date.now();
    if (now - lastFailureLogAt >= FAILURE_LOG_INTERVAL_MS) {
      lastFailureLogAt = now;
      logger.warn(`WEAO changelog fetch failed for ${id} — alert will omit the changelog.`);
    }
  }

  cache.set(id, { at: Date.now(), entry });
  return entry;
}

/** Drop cached entries (used by tests with a stubbed fetcher). */
export function clearWeaoChangelogCache(): void {
  cache.clear();
  lastFailureLogAt = 0;
}

export function truncateChangelog(
  text: string,
  maxChars: number = ALERT_CHANGELOG_MAX_CHARS,
): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

/** Ready-to-render changelog text for an alert card, or null when unusable. */
export function formatChangelogForAlert(entry: WeaoChangelogEntry | null): string | null {
  const text = typeof entry?.changelog === "string" ? entry.changelog.trim() : "";
  if (!text) return null;
  // Discord renders fenced markdown as a monospace code box. The version is
  // already in the card's "New Version" row, so the heading stays just
  // "Changelog:" — matching the requested layout.
  return `**Changelog:**\n\`\`\`\n${truncateChangelog(text)}\n\`\`\``;
}
