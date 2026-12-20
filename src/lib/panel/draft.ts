import type { VerificationMode } from "../verifyManager";

/** What the admin has picked so far in the verify setup flow. */
export type VerifyDraft = {
  roleId?: string;
  channelId?: string;
  mode?: VerificationMode;
};

const DRAFT_TTL_MS = 5 * 60 * 1000;

type DraftEntry = { draft: VerifyDraft; expiresAt: number };

const drafts = new Map<string, DraftEntry>();

function draftKey(guildId: string, userId: string): string {
  return `${guildId}:${userId}`;
}

/**
 * Read the draft, dropping it first when it has aged out. `now` is injectable
 * so expiry can be tested without a real timer.
 */
export function getVerifyDraft(
  guildId: string,
  userId: string,
  now = Date.now(),
): VerifyDraft | undefined {
  const key = draftKey(guildId, userId);
  const entry = drafts.get(key);
  if (!entry) return undefined;
  if (now >= entry.expiresAt) {
    drafts.delete(key);
    return undefined;
  }
  return { ...entry.draft };
}

/** Merge a pick into the draft and refresh its expiry. */
export function setVerifyDraft(
  guildId: string,
  userId: string,
  patch: Partial<VerifyDraft>,
  now = Date.now(),
): void {
  const key = draftKey(guildId, userId);
  const current = getVerifyDraft(guildId, userId, now) ?? {};
  drafts.set(key, { draft: { ...current, ...patch }, expiresAt: now + DRAFT_TTL_MS });
}

export function clearVerifyDraft(guildId: string, userId: string): void {
  drafts.delete(draftKey(guildId, userId));
}
