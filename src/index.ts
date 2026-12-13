import { client } from "./lib/client";
import logger from "./lib/logger";
import config, { assertConfig } from "./lib/config";
import { initErrorHandler, reportError } from "./lib/errorReporter";
import { errorCode } from "./lib/errorMessage";
import { loadCommands } from "./commands";
import { loadEvents } from "./events";
import { stopBotStatusRotation } from "./lib/presenceManager";

// ─── Global crash safety net ────────────────────────────────────────────────
// A long-running bot on a flaky network must not die from a single unhandled
// promise rejection (Discord REST / gateway / voice internals all reject under
// DNS failures and connect timeouts). Previously any such rejection silently
// killed the process (exit code 1, no stack trace in the PM2 logs), causing a
// crash loop. Log the stack so the next failure is a breadcrumb instead of a
// silent death, and keep the process alive for recoverable rejections.
process.on("unhandledRejection", (reason) => {
  const error = reason instanceof Error ? reason : new Error(String(reason));
  logger.error("Unhandled promise rejection:", error);
  reportError("Unhandled promise rejection", error);
});

// Synchronous uncaught exceptions leave the process in an unknown state, so
// unlike rejections we exit — but only after logging the full stack, and only
// after a tight burst proves the state is corrupt. Single sporadic exceptions
// are logged and the bot keeps serving.
let lastUncaughtAt = 0;
let uncaughtBurst = 0;

process.on("uncaughtException", (error) => {
  logger.error("Uncaught exception:", error);
  reportError("Uncaught exception", error);
  const now = Date.now();
  // Count exceptions inside the 10s window; reset to 1 outside it.
  if (now - lastUncaughtAt < 10_000) {
    uncaughtBurst += 1;
  } else {
    uncaughtBurst = 1;
  }
  lastUncaughtAt = now;
  if (uncaughtBurst >= 3) {
    logger.error("Too many uncaught exceptions in a short window — exiting for a clean restart.");
    process.exit(1);
  }
});

// ─── Graceful shutdown (clean PM2 restarts) ────────────────────────────────
let shuttingDown = false;

function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info("Shutting down...");
  try {
    stopBotStatusRotation();
    client.destroy();
  } catch {
    // ignore
  }
  setTimeout(() => process.exit(0), 1500).unref();
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Login with retry + backoff. The host network can be unreliable (DNS
 * ENOTFOUND for discord.com), so a transient login failure must not crash the
 * bot — but an invalid token will never succeed and should fail fast.
 */
async function loginWithRetry() {
  let attempt = 0;
  for (;;) {
    try {
      await client.login(config.DISCORD_BOT_TOKEN!);
      return;
    } catch (error: unknown) {
      attempt++;
      // Never recoverable — do not retry forever.
      const code = errorCode(error);
      if (code === "TokenInvalid" || code === 4004 || code === "DisallowedIntents") {
        throw error;
      }
      const delayMs = Math.min(60_000, 5_000 * Math.pow(2, Math.min(attempt - 1, 4)));
      logger.error(`Login failed (attempt ${attempt}), retrying in ${delayMs / 1000}s:`, error);
      await sleep(delayMs);
    }
  }
}

async function start() {
  // Fail fast and loudly on a missing token/id — but only here, at real
  // startup, never on module import (see src/lib/config.ts).
  assertConfig();

  // Attach the bot's own error/warn/rate-limit event handlers (webhook
  // notifications are throttled + coalesced by the reporter).
  initErrorHandler(client);

  const commands = await loadCommands();

  logger.info(`Loaded ${Object.keys(commands).length} commands: ${Object.keys(commands).join(', ')}`);

  for (const [name, command] of Object.entries(commands)) {
    client.commands.set(name, command);
  }

  const events = await loadEvents();
  for (const event of events) {
    if (event.once) {
      client.once(event.name, (...args: unknown[]) => event.execute(...args));
    } else {
      client.on(event.name, (...args: unknown[]) => event.execute(...args));
    }
  }

  logger.info("Connecting to Discord...");
  await loginWithRetry();
}

start().catch((error) => {
  logger.error("Fatal error during startup:", error);
  process.exit(1);
});
