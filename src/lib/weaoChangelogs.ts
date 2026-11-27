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
// The payload can be huge (Velocity has 3,000+ entries), so keep the usable
// entries in memory and cache them. Changelogs are only read when an update
// alert is about to be sent — not on every monitor tick.

const CHANGELOGS_URL = "https://weao.xyz/api/status/exploits/changelogs";
const CACHE_TTL_MS = 5 * 60_000;
const FAILURE_LOG_INTERVAL_MS = 10 * 60_000;

// A Components v2 message allows 4,000 characters across ALL of its text
// displays (not 4,000 per display). Keep the default cap well below that so
// the heading, fences, details and footer still fit.
export const ALERT_CHANGELOG_MAX_CHARS = 3_500;
export const CHANGELOG_FENCE_OVERHEAD = "**Changelog:**\n```\n\n```".length;

export type WeaoChangelogEntry = {
  version?: string;
  changelog?: string;
  timestamp?: number;
  date?: string;
  supportedRobloxVersion?: string;
  updated?: boolean;
};

type FetchJson = (url: string) => Promise<unknown>;
type CacheEntry = { at: number; entries: WeaoChangelogEntry[] | null };

const cache = new Map<string, CacheEntry>();
let lastFailureLogAt = 0;

function usableEntries(payload: unknown): WeaoChangelogEntry[] {
  if (!payload || typeof payload !== "object") return [];
  const entries = (payload as { changelogs?: WeaoChangelogEntry[] }).changelogs;
  if (!Array.isArray(entries)) return [];
  return entries.filter(
    (entry): entry is WeaoChangelogEntry =>
      !!entry &&
      typeof entry === "object" &&
      typeof entry.changelog === "string" &&
      !!entry.changelog.trim(),
  );
}

function entryOrder(entry: WeaoChangelogEntry): number {
  const at =
    typeof entry.timestamp === "number" && Number.isFinite(entry.timestamp)
      ? entry.timestamp
      : typeof entry.date === "string"
        ? Date.parse(entry.date)
        : NaN;
  return Number.isFinite(at) ? at : 0;
}

function normalizeVersion(value?: string): string {
  return typeof value === "string" ? value.trim().toLowerCase().replace(/^v(?=\d)/, "") : "";
}

/** Pick the newest entry with change text (timestamp, then date as fallback). */
export function pickLatestChangelog(payload: unknown): WeaoChangelogEntry | null {
  const entries = usableEntries(payload);
  let latest: WeaoChangelogEntry | null = null;
  let latestAt = -Infinity;
  for (const entry of entries) {
    const order = entryOrder(entry);
    if (order > latestAt) {
      latest = entry;
      latestAt = order;
    }
  }
  return latest;
}

/**
 * Prefer the entry whose version matches the alert's "New Version", falling
 * back to the newest entry. WEAO re-posts entries and versions can repeat, so
 * the newest entry is not necessarily the one that just shipped.
 */
export function pickChangelogForVersion(
  payload: unknown,
  version?: string,
): WeaoChangelogEntry | null {
  const entries = usableEntries(payload);
  const wanted = normalizeVersion(version);
  if (wanted) {
    const match = entries.find(
      (entry) => !!entry.version && normalizeVersion(entry.version) === wanted,
    );
    if (match) return match;
  }
  return pickLatestChangelog({ changelogs: entries });
}

function defaultFetchJson(url: string): Promise<unknown> {
  return fetchJsonWithRetry(url, {
    retries: 1,
    timeoutMs: 5_000,
    headers: { "User-Agent": "WEAO-3PService", Accept: "application/json" },
  });
}

async function getEntries(
  trackerId: string | null | undefined,
  fetchJson: FetchJson,
): Promise<WeaoChangelogEntry[] | null> {
  const id = trackerId?.trim();
  if (!id) return null;

  const cached = cache.get(id);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.entries;

  let entries: WeaoChangelogEntry[] | null = null;
  try {
    const payload = await fetchJson(`${CHANGELOGS_URL}/${encodeURIComponent(id)}`);
    entries = usableEntries(payload);
  } catch {
    const now = Date.now();
    if (now - lastFailureLogAt >= FAILURE_LOG_INTERVAL_MS) {
      lastFailureLogAt = now;
      logger.warn(`WEAO changelog fetch failed for ${id} — alert will omit the changelog.`);
    }
  }

  cache.set(id, { at: Date.now(), entries });
  return entries;
}

/** Fetch (or serve cached) the newest changelog for one trackerId. Never throws. */
export async function fetchWeaoLatestChangelog(
  trackerId: string | null | undefined,
  fetchJson: FetchJson = defaultFetchJson,
): Promise<WeaoChangelogEntry | null> {
  const entries = await getEntries(trackerId, fetchJson);
  return pickLatestChangelog({ changelogs: entries ?? [] });
}

/** Fetch the changelog that belongs to the version in the update alert. */
export async function fetchWeaoChangelogForVersion(
  trackerId: string | null | undefined,
  version: string | null | undefined,
  fetchJson: FetchJson = defaultFetchJson,
): Promise<WeaoChangelogEntry | null> {
  const entries = await getEntries(trackerId, fetchJson);
  return pickChangelogForVersion({ changelogs: entries ?? [] }, version ?? undefined);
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
  // Three backticks in the payload would close our code fence early.
  const clean = text.replace(/```/g, "'''");
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

/** Ready-to-render changelog text for an alert card, or null when unusable. */
export function formatChangelogForAlert(
  entry: WeaoChangelogEntry | null,
  maxTextChars: number = ALERT_CHANGELOG_MAX_CHARS,
): string | null {
  const text = typeof entry?.changelog === "string" ? entry.changelog.trim() : "";
  if (!text || maxTextChars <= 0) return null;
  // Discord renders fenced markdown as a monospace code box. The version is
  // already in the card's "New Version" row, so the heading stays just
  // "Changelog:" — matching the requested layout.
  return `**Changelog:**\n\`\`\`\n${truncateChangelog(text, maxTextChars)}\n\`\`\``;
}
