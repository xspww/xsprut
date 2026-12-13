import type { ClientPresence, PresenceData } from "discord.js";

type PresenceTarget = {
  // discord.js returns the presence synchronously; test doubles and other
  // clients may instead return a promise (or nothing).
  setPresence: (data: PresenceData) => ClientPresence | Promise<unknown> | void;
};

export function safeSetPresence(
  user: PresenceTarget | null | undefined,
  data: PresenceData,
): void {
  if (!user) return;

  try {
    const result = user.setPresence(data);
    if (result && "catch" in result && typeof result.catch === "function") {
      void result.catch(() => {});
    }
  } catch {
    // A presence call that throws during shutdown must not break the exit path.
  }
}
