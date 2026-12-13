import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import db from "../src/lib/db";

type PresenceManager = typeof import("../src/lib/presenceManager");
type TimerHandle = ReturnType<typeof setTimeout>;

const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;

const scheduled: TimerHandle[] = [];
const cleared: TimerHandle[] = [];
let nextHandle = 1;

let manager: PresenceManager;
let insertedId = 0;

before(async () => {
  globalThis.setTimeout = ((_callback: () => void, _ms?: number) => {
    const handle = nextHandle++ as unknown as TimerHandle;
    scheduled.push(handle);
    return handle;
  }) as typeof setTimeout;

  globalThis.clearTimeout = ((handle: TimerHandle) => {
    cleared.push(handle);
  }) as typeof clearTimeout;

  manager = await import("../src/lib/presenceManager.js");

  const info = db
    .prepare(
      `INSERT INTO botStatusMessages (activityText, streamUrl, customStatus, intervalMs, activityType, enabled)
       VALUES (?, ?, ?, ?, ?, 1)`,
    )
    .run("rotation timer test", "", "", 60_000, "streaming");
  insertedId = Number(info.lastInsertRowid);
});

after(() => {
  globalThis.setTimeout = realSetTimeout;
  globalThis.clearTimeout = realClearTimeout;
  if (insertedId) {
    db.prepare(`DELETE FROM botStatusMessages WHERE id = ?`).run(insertedId);
  }
});

describe("stopBotStatusRotation", () => {
  it("clears the timer scheduled by loadBotStatusOnBoot", () => {
    const scheduledBefore = scheduled.length;
    const clearedBefore = cleared.length;

    manager.loadBotStatusOnBoot();

    assert.equal(scheduled.length, scheduledBefore + 1);
    const handle = scheduled[scheduled.length - 1];

    manager.stopBotStatusRotation();

    assert.deepEqual(cleared.slice(clearedBefore), [handle]);
  });
});
