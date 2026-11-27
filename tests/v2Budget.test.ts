import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createExecutorUpdateContainer } from "../src/monitoring/executorStatus";
import { formatChangelogForAlert, truncateChangelog } from "../src/lib/weaoChangelogs";
import { interpolateV2Content } from "../src/lib/v2Message";

/** Characters in every TextDisplay of a Components v2 message, including custom content. */
function totalTextChars(value: unknown): number {
  if (Array.isArray(value)) return value.reduce((sum, item) => sum + totalTextChars(item), 0);
  if (!value || typeof value !== "object") return 0;
  const data = (value as { data?: unknown }).data;
  const node = (data && typeof data === "object" ? data : value) as {
    content?: unknown;
    components?: unknown;
  };
  const ownContent = typeof node.content === "string" ? node.content.length : 0;
  const directContent =
    typeof (value as { content?: unknown }).content === "string"
      ? (value as { content: string }).content.length
      : 0;
  const builderChildren = (value as { components?: unknown }).components;
  const children = Array.isArray(builderChildren)
    ? builderChildren.reduce((sum: number, child) => sum + totalTextChars(child), 0)
    : Array.isArray(node.components)
      ? node.components.reduce((sum: number, child) => sum + totalTextChars(child), 0)
      : 0;
  return ownContent + directContent + children;
}

describe("Components v2 alert text budget", () => {
  it("keeps the executor update alert under Discord's 4,000 character limit", () => {
    const entry = { version: "3.2.3", changelog: "x".repeat(3_500), timestamp: 1 };
    const card = createExecutorUpdateContainer({
      displayName: "Real",
      verDisplay: "3.2.3",
      robloxVersion: "version-2c6fd5e09aaf4cfa",
      nowUnix: 1_795_318_591,
      changelogText: formatChangelogForAlert(entry),
    });
    const custom = interpolateV2Content("Update {version}\n{changelog}", {
      version: "3.2.3",
      changelog: truncateChangelog(entry.changelog),
    });

    assert.ok(custom);
    const total = totalTextChars([card]) + custom.length;
    assert.ok(
      total <= 4_000,
      `alert uses ${total} of 4,000 allowed characters`,
    );
  });
});
