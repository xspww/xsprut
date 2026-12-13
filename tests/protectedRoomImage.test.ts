import { describe, it } from "node:test";
import assert from "node:assert/strict";
import db from "../src/lib/db";
import { getProtectedRoom } from "../src/lib/dbCache";

describe("getProtectedRoom imageUrl", () => {
  it("returns the banner image stored on the room row", () => {
    db.prepare(
      `INSERT INTO protectedRooms (guildId, channelId, actionType, timeoutDuration, noticeMessageId, actionCount, imageUrl, createdAt)
       VALUES ('guild-img', 'channel-img', 'ban', 3600000, NULL, 0, 'https://example.com/banner.png', 0)
       ON CONFLICT(guildId, channelId) DO UPDATE SET imageUrl = excluded.imageUrl`,
    ).run();

    const row = getProtectedRoom("guild-img", "channel-img");
    assert.ok(row);
    assert.equal(
      (row as unknown as Record<string, unknown>).imageUrl,
      "https://example.com/banner.png",
    );
  });
});
