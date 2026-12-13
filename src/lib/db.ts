import Database from "better-sqlite3";
import path from "path";
import { SCHEMA_SQL } from "./dbSchema";
import { runMigrations } from "./dbMigrations";

// DB_PATH lets tests (and alternate deployments) point at another file without
// touching the default. Relative paths resolve against the project root.
//
// Under the Node test runner each test file runs in its own child process, so
// an in-memory database keeps tests hermetic (no shared data.db, no WAL lock
// contention between parallel files). Real runs are unaffected.
const explicitPath = process.env.DB_PATH?.trim();
const dbFile = explicitPath
  ? explicitPath === ":memory:"
    ? ":memory:"
    : path.resolve(explicitPath)
  : process.env.NODE_TEST_CONTEXT
    ? ":memory:"
    : path.join(__dirname, "../../data.db");

const db = new Database(dbFile);

db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

// Fresh-database schema (dbSchema.ts), then upgrades for older databases
// (dbMigrations.ts). Both run on every open and are idempotent.
db.exec(SCHEMA_SQL);
runMigrations(db);

// ─── Prepared-statement cache ──────────────────────────────────────────────
// Hot paths (every message, every monitoring tick) call db.prepare() with the
// same SQL over and over. better-sqlite3 does not memoize prepare() itself, so
// we cache Statement objects by SQL — Statements are immutable and safe to
// reuse, and this removes the native allocation/parse cost per call.
const statementCache = new Map<string, import("better-sqlite3").Statement>();
const originalPrepare = db.prepare.bind(db);
db.prepare = ((sql: string) => {
  let stmt = statementCache.get(sql);
  if (!stmt) {
    stmt = originalPrepare(sql);
    statementCache.set(sql, stmt);
  }
  return stmt;
}) as unknown as typeof db.prepare;

export default db;
