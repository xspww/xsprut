import { getRobloxVersion } from "../../lib/robloxVersion";
import { setWeaoRbxversionSnapshot } from "../../lib/weaoVersions";
import { fetchJsonWithRetry } from "../../lib/http";

const WEAO_EXPLOITS_URL = "https://whatexpsare.online/api/status/exploits";

// ─── WEAO exploit data ───────────────────────────────────────────────────
// Fetching, caching and formatting helpers for the WEAO exploit list.
export type WeaoExploit = {
  title?: string;
  version?: string;
  platform?: string;
  // WEAO uses `extype` to classify executors; ?status filters out "wexternal".
  extype?: string;
  // Key used by WEAO's changelog endpoint (/api/status/exploits/changelogs/[trackerId]).
  trackerId?: string;
  updateStatus?: boolean;
  updatedDate?: string;
  websitelink?: string;
  // Roblox version hash WEAO reports for this exploit (the build it targets).
  rbxversion?: string;
  // WEAO nests the long-form description under `slug.fullDescription`
  slug?: {
    fullDescription?: string;
    logo?: string;
    owner?: string;
    screenshots?: string[];
  };
  // WEAO also exposes a short reason the exploit was detected/patched
  detectionReason?: string;
  // Optional changelog or notes returned by the WEAO API
  changelog?: string;
  notes?: string;
  description?: string;
  // Some APIs may provide a URL to detailed changelog
  changelogUrl?: string;
};

export function normalizeName(name: string) {
  return name.trim().toLowerCase();
}

const MONTH_TO_MM: Record<string, string> = {
  january: "01",
  february: "02",
  march: "03",
  april: "04",
  may: "05",
  june: "06",
  july: "07",
  august: "08",
  september: "09",
  october: "10",
  november: "11",
  december: "12",
};

/**
 * Extract the "last banwave" date from the WEAO `detectionReason` field and
 * format it as DD/MM/YYYY. WEAO provides free text such as
 * "Last banwave: June 1st", "Last banwave: March 6-18th" or "Last banwave: May 26",
 * so the month + day(s) are parsed and the current year is assumed (the API
 * does not include a year). Returns null when the reason is not about a banwave,
 * or the raw text when the date cannot be parsed.
 */
export function formatLastBanwave(detectionReason?: string): string | null {
  if (!detectionReason) return null;
  const text = detectionReason.trim();
  if (!/\bbanwave\b/i.test(text)) return null;

  const match = text.match(
    /\b(january|february|march|april|may|june|july|august|september|october|november|december)\b\s*(\d{1,2})(?:st|nd|rd|th)?(?:\s*(?:-|–|—|to)\s*(\d{1,2})(?:st|nd|rd|th)?)?/i,
  );
  if (!match) return text;

  const month = MONTH_TO_MM[match[1].toLowerCase()];
  const day1 = match[2].padStart(2, "0");
  const day2 = match[3] ? match[3].padStart(2, "0") : null;
  const year = new Date().getFullYear();

  return day2 ? `${day1}-${day2}/${month}/${year}` : `${day1}/${month}/${year}`;
}

// Timeout for the WEAO exploit list — the same budget every other outbound
// call gets (see lib/robloxVersion.ts and lib/weaoVersions.ts).
const WEAO_FETCH_TIMEOUT_MS = 8_000;
const EXECUTOR_DATA_CACHE_TTL_MS = 30_000;

let executorDataCache: { at: number; data: WeaoExploit[] } | null = null;

export async function fetchExecutorData(): Promise<WeaoExploit[]> {
  if (executorDataCache && Date.now() - executorDataCache.at < EXECUTOR_DATA_CACHE_TTL_MS) {
    return executorDataCache.data;
  }
  // Throws on total failure (after all attempts) so the monitoring tick aborts
  // instead of processing an empty exploit list (which would false-flag every
  // tracked executor as PATCHED). The monitoring loop logs the thrown error.
  //
  // Uses the shared fetch helper like every other outbound call — 3 retries,
  // an 8s timeout, and an AbortError classified as retriable. Rolling its own
  // AbortController here is what made this call fail on a 5s budget while
  // everything else got 8s.
  const data = await fetchJsonWithRetry<WeaoExploit[]>(WEAO_EXPLOITS_URL, {
    retries: 3,
    timeoutMs: WEAO_FETCH_TIMEOUT_MS,
    headers: { "User-Agent": "RobloxUpdateTracker/1.0" },
  });
  if (!data) {
    throw new Error("WEAO API returned no exploit data");
  }
  // Publish the rbxversion snapshot for LIVE fallback (Tier-1, no extra
  // request — see lib/weaoVersions.ts).
  setWeaoRbxversionSnapshot(data.map((e) => e.rbxversion));
  executorDataCache = { at: Date.now(), data };
  return data;
}

export async function fetchRobloxLiveVersion(): Promise<string> {
  const hash = await getRobloxVersion("LIVE");
  return hash || "N/A";
}

/**
 * Roblox version to show on an executor update alert: the build WEAO
 * reports for that exploit (`rbxversion`) when it has one, otherwise the
 * current LIVE hash. Mirrors the embed status card (`buildEmbedStatusContainer`).
 */
export function resolveExecutorRobloxVersion(
  exploit: Pick<WeaoExploit, "rbxversion">,
  liveVersion: string,
): string {
  return exploit.rbxversion?.trim() || liveVersion?.trim() || "N/A";
}

/** Index exploits by normalized title for status-card lookups. */
export function buildStatusMap(
  exploits: readonly WeaoExploit[],
): Map<string, WeaoExploit> {
  const statusMap = new Map<string, WeaoExploit>();
  for (const exploit of exploits) {
    if (exploit.title) statusMap.set(normalizeName(exploit.title), exploit);
  }
  return statusMap;
}

/**
 * One WEAO fetch bundled with the Roblox LIVE version, shared by every card
 * refreshed in the same pass so a pass never fetches the exploit list twice.
 */
export type ExecutorStatusSnapshot = {
  readonly exploits: readonly WeaoExploit[];
  readonly robloxLiveVersion: string;
  readonly byExecutor: ReadonlyMap<string, WeaoExploit>;
};

export function snapshotOf(
  exploits: readonly WeaoExploit[],
  robloxLiveVersion: string,
): ExecutorStatusSnapshot {
  return { exploits, robloxLiveVersion, byExecutor: buildStatusMap(exploits) };
}

