// NOTE: importing embedStatus also loads lib/db (in-memory under the test
// runner) and the Discord client (no login). The migration assertions use
// their own in-memory handle, so nothing here touches data.db.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { MessageFlags, type TextBasedChannel } from "discord.js";
import db from "../src/lib/db";
import { SCHEMA_SQL } from "../src/lib/dbSchema";
import { runMigrations } from "../src/lib/dbMigrations";
import { publishFeed } from "../src/monitoring/executorStatus/embedStatus";
import { snapshotOf } from "../src/monitoring/executorStatus/weao";

const snapshot = snapshotOf([], "version-live");

// ─── Migration ────────────────────────────────────────────────────────────

function legacyDb(): Database.Database {
  const m = new Database(":memory:");
  m.exec(SCHEMA_SQL);
  m.exec(`ALTER TABLE executorEmbedStatusChannels ADD COLUMN messageId TEXT;`);
  const insert = m.prepare(
    `INSERT INTO executorEmbedStatusChannels (guildId, channelId, executorName, displayName, messageId)
     VALUES (?, ?, ?, ?, ?)`,
  );
  insert.run("g1", "c1", "Real", "Real", "300");
  insert.run("g1", "c1", "Delta", "Delta", "200");
  insert.run("g1", "c1", "Beta", "Beta", "200");
  insert.run("g1", "c2", "Alpha", "Alpha", "100");
  insert.run("g2", "c1", "Gamma", "Gamma", null);
  return m;
}

function slotsOf(m: Database.Database, guildId: string, channelId: string) {
  return m
    .prepare(
      `SELECT slot, messageId FROM executorEmbedStatusMessages
       WHERE guildId = ? AND channelId = ? ORDER BY slot`,
    )
    .all(guildId, channelId);
}

function hasMessageIdColumn(m: Database.Database): boolean {
  return Boolean(
    m
      .prepare(`SELECT 1 FROM pragma_table_info('executorEmbedStatusChannels') WHERE name = 'messageId'`)
      .get(),
  );
}

describe("executorEmbedStatusMessages migration", () => {
  it("adopts legacy message ids into slots, oldest first, then drops the column", () => {
    const m = legacyDb();
    runMigrations(m);

    assert.deepEqual(slotsOf(m, "g1", "c1"), [
      { slot: 0, messageId: "200" },
      { slot: 1, messageId: "300" },
    ]);
    assert.deepEqual(slotsOf(m, "g1", "c2"), [{ slot: 0, messageId: "100" }]);
    assert.deepEqual(slotsOf(m, "g2", "c1"), []);
    assert.equal(hasMessageIdColumn(m), false);
  });

  it("is a no-op on a second run", () => {
    const m = legacyDb();
    runMigrations(m);
    const before = slotsOf(m, "g1", "c1");
    runMigrations(m);
    assert.deepEqual(slotsOf(m, "g1", "c1"), before);
  });
});

// ─── Slot bookkeeping ────────────────────────────────────────────────────

type FakeChannel = { deleted: string[]; sent: string[] };

function fakeChannel(book: FakeChannel): TextBasedChannel {
  return {
    isTextBased: () => true,
    isSendable: () => true,
    messages: {
      fetch: async (messageId: string) => ({
        id: messageId,
        flags: { bitfield: MessageFlags.IsComponentsV2 },
        edit: async () => undefined,
        delete: async () => {
          book.deleted.push(messageId);
        },
      }),
    },
    send: async () => {
      const id = `sent-${book.sent.length + 1}`;
      book.sent.push(id);
      return { id };
    },
  } as unknown as TextBasedChannel;
}

function seedCard(guildId: string, channelId: string, executorName: string) {
  db.prepare(
    `INSERT INTO executorEmbedStatusChannels (guildId, channelId, executorName, displayName)
     VALUES (?, ?, ?, ?)`,
  ).run(guildId, channelId, executorName, executorName);
}

function seedSlot(guildId: string, channelId: string, slot: number, messageId: string) {
  db.prepare(
    `INSERT INTO executorEmbedStatusMessages (guildId, channelId, slot, messageId)
     VALUES (?, ?, ?, ?)`,
  ).run(guildId, channelId, slot, messageId);
}

function countSlots(guildId: string, channelId: string): number {
  return (
    db
      .prepare(
        `SELECT COUNT(*) AS c FROM executorEmbedStatusMessages WHERE guildId = ? AND channelId = ?`,
      )
      .get(guildId, channelId) as { c: number }
  ).c;
}

describe("publishFeed slot bookkeeping", () => {
  it("deletes a feed's messages and slots when its last card is gone", async () => {
    const key = { guildId: "g10", channelId: "c10" };
    seedCard(key.guildId, key.channelId, "Real");
    seedSlot(key.guildId, key.channelId, 0, "m1");
    seedSlot(key.guildId, key.channelId, 1, "m2");
    db.prepare(`DELETE FROM executorEmbedStatusChannels WHERE guildId = ? AND channelId = ?`).run(
      key.guildId,
      key.channelId,
    );

    const book: FakeChannel = { deleted: [], sent: [] };
    await publishFeed(key, snapshot, { fetchChannel: async () => fakeChannel(book) });

    assert.deepEqual(book.deleted, ["m1", "m2"]);
    assert.equal(countSlots(key.guildId, key.channelId), 0);
  });

  it("sends one message for a new feed and remembers its slot id", async () => {
    const key = { guildId: "g11", channelId: "c11" };
    seedCard(key.guildId, key.channelId, "Real");

    const book: FakeChannel = { deleted: [], sent: [] };
    await publishFeed(key, snapshot, { fetchChannel: async () => fakeChannel(book) });

    assert.equal(book.sent.length, 1);
    assert.deepEqual(
      db
        .prepare(
          `SELECT slot, messageId FROM executorEmbedStatusMessages WHERE guildId = ? AND channelId = ?`,
        )
        .all(key.guildId, key.channelId),
      [{ slot: 0, messageId: "sent-1" }],
    );
  });

  it("spills many cards into extra slots", async () => {
    const key = { guildId: "g12", channelId: "c12" };
    for (let i = 0; i < 12; i++) seedCard(key.guildId, key.channelId, `Executor ${i}`);

    const book: FakeChannel = { deleted: [], sent: [] };
    await publishFeed(key, snapshot, { fetchChannel: async () => fakeChannel(book) });

    assert.ok(book.sent.length >= 2);
    assert.equal(countSlots(key.guildId, key.channelId), book.sent.length);
  });

  it("keeps a feed's slots when the channel fetch fails transiently", async () => {
    const key = { guildId: "g13", channelId: "c13" };
    seedSlot(key.guildId, key.channelId, 0, "m1");

    await publishFeed(key, snapshot, {
      fetchChannel: async () => {
        throw Object.assign(new Error("temporary"), { code: 500 });
      },
    });

    assert.equal(countSlots(key.guildId, key.channelId), 1);
  });

  it("drops a feed's slots when the channel is gone", async () => {
    const key = { guildId: "g14", channelId: "c14" };
    seedSlot(key.guildId, key.channelId, 0, "m1");

    await publishFeed(key, snapshot, {
      fetchChannel: async () => {
        throw Object.assign(new Error("Unknown Channel"), { code: 10003 });
      },
    });

    assert.equal(countSlots(key.guildId, key.channelId), 0);
  });

  it("keeps a slot whose message could not be deleted", async () => {
    const key = { guildId: "g15", channelId: "c15" };
    seedSlot(key.guildId, key.channelId, 0, "m1");

    const channel = {
      isTextBased: () => true,
      messages: {
        fetch: async (messageId: string) => ({
          id: messageId,
          delete: async () => {
            throw Object.assign(new Error("temporary"), { code: 500 });
          },
        }),
      },
    } as unknown as TextBasedChannel;

    await publishFeed(key, snapshot, { fetchChannel: async () => channel });

    assert.equal(countSlots(key.guildId, key.channelId), 1);
  });
});
