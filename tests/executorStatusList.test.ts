import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildExecutorStatusContainer,
  filterWindowsExecutors,
  type ExecutorStatusRow,
} from "../src/lib/executorStatusList";
import { countV2TextChars, V2_TEXT_BUDGET } from "../src/lib/v2Message";

function titles(rows: readonly ExecutorStatusRow[]): (string | undefined)[] {
  return rows.map((row) => row.title);
}

function collectAllTextDisplayContents(value: unknown): string[] {
  if (!value || typeof value !== "object") return [];
  const node = value as { content?: unknown; components?: unknown };
  const texts: string[] = [];
  if (typeof node.content === "string") texts.push(node.content);
  if (Array.isArray(node.components)) {
    for (const component of node.components) texts.push(...collectAllTextDisplayContents(component));
  }
  return texts;
}

const mixed: ExecutorStatusRow[] = [
  { title: "Wave", version: "2.0", updateStatus: true, platform: "Windows" },
  { title: "  xeno ", version: "1.0", updateStatus: true, platform: "windows" },
  { title: "SOLARA", version: "3.0", updateStatus: true, platform: "WINDOWS" },
  { title: "Hydrogen", version: "1.5", updateStatus: false, platform: " windows " },
  { title: "Hydra", platform: "Windows" },
  { title: "MacOnly", version: "9.0", updateStatus: true, platform: "macOS" },
  { title: "LinuxOnly", version: "8.0", updateStatus: true, platform: "linux" },
  { title: "NoPlatform", version: "7.0", updateStatus: true },
  { title: "   ", version: "6.0", updateStatus: true, platform: "windows" },
  { title: "Photon", version: "4.0", updateStatus: true, platform: "Windows", extype: "wexternal" },
  { title: "Matrix Hub", version: "4.1", updateStatus: false, platform: "Windows", extype: " WEXTERNAL " },
];

describe("filterWindowsExecutors", () => {
  it("keeps only Windows rows", () => {
    const kept = titles(filterWindowsExecutors(mixed));
    assert.equal(kept.includes("MacOnly"), false);
    assert.equal(kept.includes("LinuxOnly"), false);
    assert.equal(kept.includes("NoPlatform"), false);
    assert.ok(kept.includes("Wave"));
  });

  it("drops Xeno and Solara case-insensitively after trimming", () => {
    const kept = titles(filterWindowsExecutors(mixed));
    assert.equal(kept.some((title) => title?.trim().toLowerCase() === "xeno"), false);
    assert.equal(kept.some((title) => title?.trim().toLowerCase() === "solara"), false);
  });

  it("drops Windows External executors", () => {
    const kept = titles(filterWindowsExecutors(mixed));
    assert.equal(kept.includes("Photon"), false);
    assert.equal(kept.includes("Matrix Hub"), false);
  });

  it("matches the wexternal extype case-insensitively after trimming", () => {
    const rows: ExecutorStatusRow[] = [
      { title: "Lower", platform: "Windows", extype: "wexternal" },
      { title: "Padded", platform: "Windows", extype: " WEXTERNAL " },
      { title: "Mixed", platform: "Windows", extype: "WeXternal" },
      { title: "Keep", platform: "Windows", extype: "wexecutor" },
    ];
    assert.deepEqual(titles(filterWindowsExecutors(rows)), ["Keep"]);
  });

  it("sorts kept executors alphabetically", () => {
    assert.deepEqual(titles(filterWindowsExecutors(mixed)), ["Hydra", "Hydrogen", "Wave"]);
  });

  it("ignores rows without a title", () => {
    const result = filterWindowsExecutors([
      { version: "1.0", platform: "windows" },
      { title: "   ", version: "2.0", platform: "windows" },
      { title: "Kept", version: "3.0", platform: "windows" },
    ]);
    assert.deepEqual(titles(result), ["Kept"]);
  });

  it("does not mutate the input array", () => {
    const before = titles(mixed);
    filterWindowsExecutors(mixed);
    assert.deepEqual(titles(mixed), before);
  });
});

describe("buildExecutorStatusContainer", () => {
  it("renders kept executor statuses and no dropped names", () => {
    const texts = collectAllTextDisplayContents(
      buildExecutorStatusContainer(filterWindowsExecutors(mixed), {
        robloxVersion: "2.0.0",
      }).toJSON(),
    );
    const body = texts.find((text) => text.includes("`1.5`"));
    assert.ok(body);
    assert.match(body, /Hydrogen/);
    assert.match(body, /🔴 Patched/);
    assert.match(body, /`N\/A`/);
    assert.match(body, /🟢 Working/);
    assert.equal(body.includes("xeno"), false);
    assert.equal(body.includes("Solara"), false);
    assert.equal(body.includes("MacOnly"), false);
    assert.equal(body.includes("Photon"), false);
    assert.equal(texts.find((text) => text.includes("WEAO Executor Status")),
      "## WEAO Executor Status\n-# Windows only.");
    assert.ok(texts.some((text) => text.includes("Roblox Version: `2.0.0`")));
  });

  it("renders an empty-state message for no rows", () => {
    const texts = collectAllTextDisplayContents(
      buildExecutorStatusContainer([], { robloxVersion: "2.0.0" }).toJSON(),
    );
    assert.ok(texts.some((text) => text.includes("No Windows executors are available.")));
    assert.ok(texts.some((text) => text.includes("Roblox Version: `2.0.0`")));
  });

  it("renders N/A when the Roblox version is missing or blank", () => {
    for (const robloxVersion of [undefined, null, "   "]) {
      const texts = collectAllTextDisplayContents(
        buildExecutorStatusContainer(filterWindowsExecutors(mixed), { robloxVersion }).toJSON(),
      );
      assert.ok(texts.some((text) => text.includes("Roblox Version: `N/A`")));
    }
  });

  it("keeps the rendered text within the v2 budget for a large list", () => {
    const many: ExecutorStatusRow[] = Array.from({ length: 400 }, (_, i) => ({
      title: `Executor-${String(i).padStart(3, "0")}-${"x".repeat(40)}`,
      version: `v${i}.${"9".repeat(24)}`,
      updateStatus: i % 2 === 0,
      platform: "Windows",
    }));
    const container = buildExecutorStatusContainer(filterWindowsExecutors(many), {
      robloxVersion: "2.0.0",
    });
    const rendered = container.toJSON();
    assert.ok(countV2TextChars(rendered) > 1_000);
    assert.ok(countV2TextChars(rendered) <= V2_TEXT_BUDGET);
    const texts = collectAllTextDisplayContents(rendered);
    assert.equal(texts.find((text) => text.includes("WEAO Executor Status")),
      "## WEAO Executor Status\n-# Windows only.");
    assert.ok(texts.some((text) => text.includes("Roblox Version: `2.0.0`")));
  });

  it("stays within 10 top-level components", () => {
    const rendered = buildExecutorStatusContainer(filterWindowsExecutors(mixed), {
      robloxVersion: "2.0.0",
    }).toJSON() as { components?: unknown[] };
    assert.ok((rendered.components?.length ?? 0) <= 10);
  });
});
