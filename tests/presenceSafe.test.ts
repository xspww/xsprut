import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { PresenceData } from "discord.js";
import { safeSetPresence } from "../src/lib/presenceSafe";

const rejections: unknown[] = [];
const onUnhandledRejection = (reason: unknown) => {
  rejections.push(reason);
};

process.on("unhandledRejection", onUnhandledRejection);

after(() => {
  process.removeListener("unhandledRejection", onUnhandledRejection);
});

const nextMacrotask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("safeSetPresence", () => {
  it("does not surface a rejected setPresence as an unhandled rejection", async () => {
    safeSetPresence(
      {
        setPresence: () => Promise.reject(new Error("Shard 0 not found")),
      },
      { activities: [] },
    );

    await nextMacrotask();
    assert.deepEqual(rejections, []);
  });

  it("passes the data to a resolving setPresence", async () => {
    const seen: PresenceData[] = [];
    const data: PresenceData = { activities: [] };

    safeSetPresence(
      {
        setPresence: (value) => {
          seen.push(value);
          return Promise.resolve();
        },
      },
      data,
    );

    await nextMacrotask();
    assert.deepEqual(seen, [data]);
    assert.deepEqual(rejections, []);
  });

  it("does nothing for a null user", async () => {
    safeSetPresence(null, { activities: [] });

    await nextMacrotask();
    assert.deepEqual(rejections, []);
  });
});
