# xsprut Project — Agent Notes

Discord bot (`robloxupdatetracker`) that tracks Roblox client updates and executor releases. TypeScript (`commonjs`), discord.js v14, Node >=20. SQLite (`better-sqlite3`, WAL mode, schema in `src/lib/dbSchema.ts`, embedded migrations in `src/lib/dbMigrations.ts`).

## Quick setup / verification

```bash
npm ci
npm run build         # clean + tsc; clean retries locked `dist/` via Atomics.wait
npm run typecheck     # checks both tsconfig.json AND tsconfig.test.json (noEmit)
npm test              # tsx --test tests/*.test.ts; Node built-in test runner
npm run dev           # tsx watch src/index.ts
npm start             # node dist/index.js (requires .env + DISCORD_BOT_TOKEN + DISCORD_CLIENT_ID)
```

- `.env` must exist (`.env.example` is complete). Required: `DISCORD_BOT_TOKEN`, `DISCORD_CLIENT_ID`. Multi-guild: comma-separated `DISCORD_GUILD_ID`. Never commit `.env`. `ecosystem.config.js` is also gitignored (machine-specific PM2 config).
- `npm run register-commands` hits the Discord API. `register-commands.bat` exists on Windows.
- Before a release: `docs/test-guild-checklist.md` covers Discord-facing behavior (embeds, captcha/code verification, protected room, permissions) that `npm test` does not cover. Run it in a throwaway server.
- `docs/refactor-regression-checklist.md` covers what the 2026-11 refactor touched — the panel button routing, every split command and event handler, and the protected-room disable bug. Run it after any change to `src/commands/executorStatus/`, `src/events/*/`, `src/lib/panel/` or `src/monitoring/`.

## Architecture / entrypoints

- `src/index.ts` — startup only. `assertConfig()` is called here, not on import (so tests don't explode). Has retry/backoff `loginWithRetry()` (fails fast on `TokenInvalid` / `4004` / `DisallowedIntents`). Graceful shutdown (`SIGINT`/`SIGTERM`) destroys the client with a 1.5s timeout.
- `src/lib/client.ts` — discord.js client with custom sweepers. Key: `messages` and `invites` swept at 10 min (`interval: 600, lifetime: 600`); `guildMembers` is NOT swept (protect-room relies on cached `message.member`). `MessageContent` privileged intent must be enabled in the Discord Developer Portal for `?ver` to work.
- `src/lib/config.ts` — reads `.env` with `dotenv` (quiet). `DB_PATH` or `NODE_TEST_CONTEXT` switches DB to `:memory:` for tests.
- `src/lib/db.ts` — SQLite file `data.db` (default), `:memory:` for tests. Fresh schema lives in `src/lib/dbSchema.ts`; embedded migrations (ALTER TABLE / index creation / column additions / data migrations) live in `src/lib/dbMigrations.ts` and run on every open. Do not delete them. Statement-cache monkey-patches `db.prepare()` for hot paths.
- `src/lib/guards.ts` — shared slash-command entry guards (`requireAdmin` / `requireGuild`, the latter with a `requireChannel` option). Panel handlers keep their own `isAdmin`/`deny` in `src/lib/panel/shared.ts`.
- `src/monitoring/executorStatus.ts` — executor-status monitor barrel (re-exports) plus the main polling loop (`updateExecutorStatusChannels`, `startExecutorStatusMonitoring`). Implementations live in `src/monitoring/executorStatus/` (`weao.ts` exploit data, `alerts.ts` update cards, `namedChannels.ts` renamed text channels, `embedStatus.ts` status cards + scheduler).
- `src/commands/index.ts` — loads all `.ts` files from `src/commands/` except `index.ts` and `protectroomEdit.ts`. Command = `{ data, execute?, cooldownMs?, autocomplete? }`. Sub-directories are skipped (the name does not end in `.ts`/`.js`), so a command may keep its handlers in a folder next to it — `src/commands/executorStatus/` holds the `/ex` command's `data.ts`, `track.ts`, `botChat.ts` and `shared.ts`.
- `src/events/index.ts` — loads every `.ts` file from `src/events/` except `index.ts`. Same rule: sub-directories are skipped, so `src/events/messageCreate/` holds the message handler's `state.ts`, `prefix.ts` and `protect.ts`, and `src/events/interactionCreate/` holds the interaction handler's `command.ts`, `panel.ts` and `verify.ts`.
- `src/lib/panel.ts` — the server configuration panel. The implementation lives in `src/lib/panel/` (`builders.ts`, `button.ts`, `select.ts`, `modal.ts`, `shared.ts`); `src/lib/panel.ts` stays the public entry point so the existing imports keep working.

## Commands and scripts worth knowing

| Script / command | Note |
|---|---|
| `npm run build` | Also prints `Build completed successfully.` |
| `npm run typecheck` | Two passes: source + tests |
| `npm test` | In-memory SQLite; each `.test.ts` runs in its own child process |
| `npm run refresh-cards` | Force-refresh every enabled embed status card once |
| `npm run pm2:start` | Uses `ecosystem.config.js` (not committed) |
| `npm run register-commands` | Separate script so library import never hits Discord API |

## Development gotchas

- Prefix commands (`?ver`, `?inv`) never work inside protected rooms (protection takes priority).
- `?inv` requires `Create Instant Invite` bot permission; in **Code** verification mode it creates a single-use invite + one cryptographically random `XXXX-XXX-XXXX` code (stored as SHA-256 hash). The plaintext code is visible in the reply for 30 seconds — run `?inv` where only trusted members can read.
- Captcha session TTL = 3 min (`CAPTCHA_MAX_ATTEMPTS` = 3). Invite code TTL = 30 min (`INVITE_CODE_LENGTH` = 11, `INVITE_CODE_ALPHABET` excludes ambiguous `0/O`, `1/I`).
- DB migrations include historical cleanups (`DROP TABLE IF EXISTS musicPanels`, `lockdowns`, `botVoiceChannels`, `executorStatusChannels` in `src/lib/dbMigrations.ts`). Don't remove those.
- `start-bot.bat` and `register-commands.bat` set `PATH` to `C:\Program Files\nodejs`.
- CI (`.github/workflows/build.yml`) runs `npm ci`, `npm run build`, `npm run typecheck`, `npm test` on Node 20 and 22, `fail-fast: false`. A second job (`slop-gate`) runs the AI SLOP Detector over the TypeScript sources — see below.

## Static analysis gate (AI SLOP Detector)

`pip install "ai-slop-detector[js]"` then:

```bash
slop-detector scan . --js --config .slopconfig.yaml --ci-mode hard --ci-report
```

- The project is TypeScript, so `--js` is required — without it the scan finds 0 files. The `[js]` extra installs tree-sitter; without it the analyzer silently falls back to regex and stops measuring god functions, dead code and complexity.
- `.slopconfig.yaml` holds the ignore list. **A config file replaces the built-in ignore list instead of extending it**, so the defaults are repeated in that file on purpose — drop one and `dist/` or `tests/` come back into the scan.
- `patterns.disabled` and `god_function.domain_overrides` only reach the Python pattern registry. The JS/TS analyzer hardcodes its thresholds (50 lines / complexity 10 / nesting depth 4), so a god function has to be split in the code — it cannot be waived from the config.
- The detector's `review` / `pulse` / `sweep` commands read only the Python file results, so they return empty for this repo. The `scan` command and `--ci-mode` gate do work.
- With `--ci-report` the printed summary can look clean while the gate still fails: hard mode also fails on incomplete scan coverage, and the text report does not print the gate reason. Judge by the detector's own exit code captured directly (not through a shell pipeline, which can mask it), and inspect `scan_coverage` in a `--json` scan when it fails. Measured locally: exit 0, verdict `pass`, coverage `complete`, 77 files clean.
- The CI job pins `ai-slop-detector` to an exact version. A new release can change the score, so bumping the pin is a deliberate step: change it, run the scan locally, and check the number before letting CI enforce it. The gate report is uploaded as the `ai-slop-report` artifact.

## Cloud deploy (bot-hosting.net)

- Deployment: name **Roblox**, id `6efce72b-443e-41dc-b9c1-68b363de8efa`, runtime `nodejs` 22, entry `dist/index.js`, start command `npm install --no-fund --no-audit --include=dev && npm run build && exec node dist/index.js`. `dist/` is rebuilt on every boot — never upload it.
- REST API: `https://bot-hosting.net/api/v1`, auth header `Authorization: Bearer $BOT_HOSTING_API_KEY`. Keep the key in an environment variable outside the repo. **Never put the key in AGENTS.md, docs, source, or a commit.** The key needs scopes `deployments:read`, `deployments:write`, `deployments:power`, `files:write`. Rate limit: 120 requests/min/key.
- **Auto-pull is disabled** on the deployment (`GET /deployments/:id/git` → `autoPull: false`). Local commits are not pushed without an explicit user request, so a restart with auto-pull enabled would pull GitHub `main` and overwrite uploaded files. Re-enable it only after the commit has actually been pushed.
- Deploy flow: verify locally (`npm run build`, `npm run typecheck`, `npm test`), commit, then upload the changed files to the same absolute paths:
  - `GET /deployments?brief=true` to confirm the deployment id.
  - Small text files (≤5 MB total): `POST /deployments/:id/files/writeMany` with `{"files":[{"path":"/src/lib/example.ts","content":"<file contents>","mode":"overwrite"}]}`. This is exact-path and one round trip; prefer it over `files.write` for a batch.
  - **Encoding (Windows PowerShell 5.1):** never send the JSON as a `-Body` string with `-ContentType 'application/json'` — PS 5.1 encodes that without a charset and silently corrupts non-ASCII (`•` → `.`, `🟢` → `??`) in the uploaded file while the cloud build still succeeds. Send UTF-8 bytes instead: `$body = @{files=@(...)} | ConvertTo-Json -Depth 5; $bytes = [Text.Encoding]::UTF8.GetBytes($body)` then `-ContentType 'application/json; charset=utf-8' -Body $bytes`. (Verified with a local HTTP capture: the string form emits `. Status: "?? Working"` on the wire; the bytes form preserves U+2022/U+1F7E2.)
  - Large/binary files: `POST /deployments/:id/files/upload-url` with `{"path":"/"}`, then POST a multipart form with one or more `files` parts to the signed URL (15 min, single use). Pair with `files.decompress` to unpack an archive.
  - Restart + verify in one call: `POST /deployments/:id/apply` with `{"restart":true,"waitSeconds":20}`. If it reports `state: offline` during the restart window, confirm with `GET /deployments/:id/diagnose?waitSeconds=45` before calling it a failure — the log tail may be from the previous process.
  - If an uploaded file looks stale after a restart, re-read it with `GET /deployments/:id/files/content?path=/src/lib/example.ts` and check `GET /deployments/:id/git` for `autoPull`.
- **Never upload** `.env`, `data.db*`, `node_modules/`, `dist/`, or `.git/`. The cloud copy already has `.env`, the live database, and installed dependencies. Overwriting them leaks credentials or destroys state.

## What to trust

- Executable truth: `.env.example`, `package.json` scripts, `tsconfig.json`, `docs/test-guild-checklist.md`, `.github/workflows/build.yml`, DB schema + embedded migrations in `src/lib/dbSchema.ts` / `src/lib/dbMigrations.ts`. Docs (`README.md`) agree with these; if they conflict, trust the executable/config source.


# Git Auto Commit Policy

The AI MUST commit all completed tasks automatically.

## Rules

1. After completing any coding task, inspect all changes.
2. Run relevant tests, builds, and validation.
3. Review `git diff` before committing.
4. Stage all relevant changes.
5. Create a Git commit automatically without asking for permission.
6. Never leave completed tasks uncommitted.

## Commit Message Convention

Use Conventional Commits:

- feat: New features
- fix: Bug fixes
- perf: Performance improvements
- refactor: Code restructuring
- docs: Documentation changes
- style: UI or formatting changes
- test: Tests
- chore: Maintenance

## Commit Format

<type>(<scope>): <description>

Examples:
feat(runtime): add automatic recovery
fix(ui): resolve window resize issue
perf(engine): optimize task scheduling
refactor(core): simplify state management

## Safety

- Never commit secrets, API keys, tokens, or credentials.
- Never commit generated files unless required.
- Never use git push unless explicitly requested.
- Never commit unrelated user changes.
- Never use git reset --hard or destructive Git commands.
- If tests fail, report the failure and do not claim success.
- Do not create empty commits.

## Final Response

After every task, report:
- What changed
- Tests performed
- Commit hash
- Commit message
