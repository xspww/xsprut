import type Database from "better-sqlite3";
import logger from "./logger";

type SqliteDb = InstanceType<typeof Database>;

/** True when `table` already has a column named `column`. */
function columnExists(db: SqliteDb, table: string, column: string): boolean {
  return Boolean(
    db.prepare(`SELECT 1 FROM pragma_table_info('${table}') WHERE name = ?`).get(column),
  );
}

/**
 * Add `column` to `table` when missing. `ddl` is everything after
 * `ADD COLUMN <column>`, e.g. `TEXT NOT NULL DEFAULT ''`.
 * Returns true when the column was actually added.
 */
function addColumnIfMissing(
  db: SqliteDb,
  table: string,
  column: string,
  ddl: string,
): boolean {
  if (columnExists(db, table, column)) return false;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl};`);
  return true;
}

/** Run one migration step; log (but do not rethrow) failures so boot continues. */
function migrate(label: string, step: () => void) {
  try {
    step();
  } catch (error) {
    logger.error(`Failed to migrate ${label}:`, error);
  }
}

/**
 * Upgrade a database created by an older version to the current schema.
 * Runs on every open; every step is idempotent. Steps must stay in this
 * order — later steps may depend on columns added by earlier ones.
 */
export function runMigrations(db: SqliteDb) {
  // channelState: previous-version tracking.
  migrate("channelState (previousVersion)", () => {
    if (addColumnIfMissing(db, "channelState", "previousVersion", "TEXT")) {
      logger.info("Updated channelState table");
    }
  });

  // channelState: store the numeric Roblox version (e.g. "0.737.0.7371584")
  // next to the clientVersionUpload hash so readers don't have to re-fetch
  // it. Nullable — older rows and WEAO-fallback hashes may not have one.
  migrate("channelState (version)", () => {
    if (addColumnIfMissing(db, "channelState", "version", "TEXT")) {
      logger.info("Added version column to channelState");
    }
  });

  migrate("executorLastState (lastAlertedVersion)", () => {
    addColumnIfMissing(db, "executorLastState", "lastAlertedVersion", "TEXT");
  });

  migrate("executorAlerts (customContent)", () => {
    if (addColumnIfMissing(db, "executorAlerts", "customContent", "TEXT NOT NULL DEFAULT ''")) {
      logger.info("Added customContent column to executorAlerts");
    }
  });

  migrate("botStatus (customStatus)", () => {
    if (addColumnIfMissing(db, "botStatus", "customStatus", "TEXT NOT NULL DEFAULT ''")) {
      logger.info("Added customStatus column to botStatus");
    }
  });

  // Move the legacy single botStatus row into the rotating botStatusMessages
  // list so existing /status configs keep working after the switch to
  // multi-message rotation. The legacy row is deleted afterwards so a later
  // reset + restart cannot re-import it.
  migrate("legacy botStatus into botStatusMessages", () => {
    const legacyStatus = db.prepare(`SELECT 1 FROM botStatus WHERE id = 1 AND enabled = 1`).get();
    const rotation = db.prepare(`SELECT COUNT(*) AS count FROM botStatusMessages`).get() as {
      count: number;
    };
    if (legacyStatus && rotation.count === 0) {
      db.exec(`
        INSERT INTO botStatusMessages (activityText, streamUrl, customStatus, intervalMs, enabled)
        SELECT activityText, streamUrl, customStatus, 60000, enabled
        FROM botStatus
        WHERE id = 1 AND enabled = 1;

        DELETE FROM botStatus WHERE id = 1;
      `);
      logger.info("Migrated legacy bot status into the rotating status list");
    }
  });

  // Defaults to 'streaming' so every pre-existing row keeps the exact
  // presence it had before the Online option existed.
  migrate("botStatusMessages (activityType)", () => {
    if (
      addColumnIfMissing(
        db,
        "botStatusMessages",
        "activityType",
        "TEXT NOT NULL DEFAULT 'streaming'",
      )
    ) {
      logger.info("Added activityType column to botStatusMessages");
    }
  });

  // Old executorChatStatusChannels rows have no categoryId — recreate the
  // table with the current shape (the rows were unusable anyway).
  if (!columnExists(db, "executorChatStatusChannels", "categoryId")) {
    migrate("executorChatStatusChannels schema", () => {
      db.exec(`
        DROP TABLE IF EXISTS executorChatStatusChannels;
        CREATE TABLE IF NOT EXISTS executorChatStatusChannels (
            guildId TEXT NOT NULL,
            categoryId TEXT NOT NULL,
            executorName TEXT NOT NULL,
            displayName TEXT NOT NULL,
            channelId TEXT,
            enabled BOOLEAN NOT NULL DEFAULT 1,
            updatedAt INTEGER,
            PRIMARY KEY (guildId, executorName)
        );
      `);
      logger.info("Updated executorChatStatusChannels table schema with categoryId column");
    });
  }

  migrate("protectedRooms (actionType/timeoutDuration)", () => {
    const addedActionType = addColumnIfMissing(
      db,
      "protectedRooms",
      "actionType",
      "TEXT NOT NULL DEFAULT 'ban'",
    );
    const addedTimeout = addColumnIfMissing(
      db,
      "protectedRooms",
      "timeoutDuration",
      "INTEGER DEFAULT 3600000",
    );
    if (addedActionType || addedTimeout) {
      logger.info("Updated protectedRooms table with actionType and timeoutDuration columns");
    }
  });

  // Data migration: timeoutDuration is in ms (see protectroom.ts:
  // timeoutMinutes * 60 * 1000). Old rows used seconds (e.g. 3600 = 1h).
  // New values are always >= 60000 (min 1 minute), so convert small legacy
  // values to ms once.
  migrate("protectedRooms timeout unit", () => {
    db.exec(
      `UPDATE protectedRooms SET timeoutDuration = timeoutDuration * 1000 WHERE timeoutDuration > 0 AND timeoutDuration < 60000;`,
    );
  });

  migrate("protectedRooms (noticeMessageId/actionCount)", () => {
    const addedNoticeId = addColumnIfMissing(db, "protectedRooms", "noticeMessageId", "TEXT");
    const addedActionCount = addColumnIfMissing(
      db,
      "protectedRooms",
      "actionCount",
      "INTEGER NOT NULL DEFAULT 0",
    );
    if (addedNoticeId || addedActionCount) {
      logger.info("Updated protectedRooms table with noticeMessageId and actionCount columns");
    }
  });

  migrate("executorEmbedStatusChannels (intervalMs)", () => {
    if (
      addColumnIfMissing(
        db,
        "executorEmbedStatusChannels",
        "intervalMs",
        "INTEGER NOT NULL DEFAULT 60000",
      )
    ) {
      logger.info("Added intervalMs column to executorEmbedStatusChannels");
    }
  });

  // Embed Status messages moved from one message per card (`messageId` on the
  // card row) to a per-feed slot list shared by every card of a channel. Adopt
  // the legacy ids into slots, oldest message first, then drop the column.
  migrate("executorEmbedStatusMessages (legacy message ids)", () => {
    if (!columnExists(db, "executorEmbedStatusChannels", "messageId")) return;

    db.transaction(() => {
      const rows = db
        .prepare(
          `SELECT guildId, channelId, messageId FROM executorEmbedStatusChannels
           WHERE messageId IS NOT NULL
           ORDER BY guildId, channelId, messageId`,
        )
        .all() as { guildId: string; channelId: string; messageId: string }[];
      const insert = db.prepare(
        `INSERT INTO executorEmbedStatusMessages (guildId, channelId, slot, messageId, updatedAt)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(guildId, channelId, slot) DO NOTHING`,
      );
      const nextSlot = new Map<string, number>();
      const seen = new Set<string>();
      for (const row of rows) {
        const feed = `${row.guildId}:${row.channelId}`;
        const id = `${feed}:${row.messageId}`;
        if (seen.has(id)) continue;
        seen.add(id);
        const slot = nextSlot.get(feed) ?? 0;
        nextSlot.set(feed, slot + 1);
        insert.run(row.guildId, row.channelId, slot, row.messageId, Date.now());
      }
    })();
    db.exec(`ALTER TABLE executorEmbedStatusChannels DROP COLUMN messageId;`);
    logger.info("Moved Embed Status message ids into executorEmbedStatusMessages");
  });

  // Scope messageLog rows to a guild so a punishment in one server can
  // never delete the same user's messages in another server.
  // Pre-migration rows have NULL guildId and are ignored by the new
  // guild-scoped queries until the 2-minute prune removes them.
  migrate("messageLog (guildId)", () => {
    if (addColumnIfMissing(db, "messageLog", "guildId", "TEXT")) {
      logger.info("Added guildId column to messageLog");
    }
  });

  // Guild-scoped lookup for the protect-room cleanup — created here (after
  // the migration above) so it never runs before the column exists on old DBs.
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_messageLog_guild_user_timestamp
    ON messageLog (guildId, userId, timestamp);
  `);

  // Custom banner images for the /protectroom notice and /verify panel
  // (see src/lib/protectRoom.ts + src/lib/verifyManager.ts). Nullable —
  // older rows simply render without a banner.
  for (const table of ["protectedRooms", "verificationConfig"] as const) {
    migrate(`${table} (imageUrl)`, () => {
      if (addColumnIfMissing(db, table, "imageUrl", "TEXT")) {
        logger.info(`Added imageUrl column to ${table}`);
      }
    });
  }

  // Verification mode: "captcha" (legacy default) or "code" (invite + code).
  // Existing rows keep working as captcha panels after the upgrade.
  migrate("verificationConfig (verificationMode)", () => {
    if (
      addColumnIfMissing(
        db,
        "verificationConfig",
        "verificationMode",
        "TEXT NOT NULL DEFAULT 'captcha'",
      )
    ) {
      logger.info("Added verificationMode column to verificationConfig");
    }
  });

  // Panel message id for the public verify panel (so it can edit/re-post it).
  migrate("verificationConfig (panelMessageId)", () => {
    if (addColumnIfMissing(db, "verificationConfig", "panelMessageId", "TEXT")) {
      logger.info("Added panelMessageId column to verificationConfig");
    }
  });

  // Removed features — drop their leftover tables if present. Dropping a
  // table does not delete the Discord channels it pointed at; admins remove
  // those manually in Discord.
  const droppedTables: { sql: string; label: string }[] = [
    { sql: "DROP TABLE IF EXISTS musicPanels;", label: "drop musicPanels table" },
    { sql: "DROP TABLE IF EXISTS lockdowns;", label: "drop lockdowns table" },
    {
      sql: "DROP TABLE IF EXISTS botVoiceChannels; DROP TABLE IF EXISTS executorStatusChannels;",
      label: "drop voice tables",
    },
  ];
  for (const { sql, label } of droppedTables) {
    migrate(label, () => db.exec(sql));
  }
}
