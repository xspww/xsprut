import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildExecutorAlertMessage } from "../src/monitoring/executorStatus";
import { countV2TextChars, V2_TEXT_BUDGET } from "../src/lib/v2Message";

const longChangelog = { version: "3.2.3", changelog: "x".repeat(3_500), timestamp: 1 };

function alertMessage(customContent?: string) {
  return buildExecutorAlertMessage({
    displayName: "Real",
    verDisplay: "3.2.3",
    robloxVersion: "version-2c6fd5e09aaf4cfa",
    nowUnix: 1_795_318_591,
    changelogEntry: longChangelog,
    customContent,
  });
}

function totalTextChars(message: ReturnType<typeof alertMessage>): number {
  return countV2TextChars([message.container]) + (message.customContent?.length ?? 0);
}

describe("Components v2 alert text budget", () => {
  it("keeps the executor update alert under Discord's 4,000 character limit", () => {
    for (const customContent of [undefined, "Update {version}", "Update {version}\n{changelog}"]) {
      const total = totalTextChars(alertMessage(customContent));
      assert.ok(
        total <= V2_TEXT_BUDGET,
        `alert uses ${total} of ${V2_TEXT_BUDGET} allowed characters`,
      );
    }
  });

  it("keeps the alert within budget with repeated changelog tokens", () => {
    const total = totalTextChars(alertMessage("{changelog}\n{changelog}"));
    assert.ok(total <= V2_TEXT_BUDGET, `alert uses ${total} of ${V2_TEXT_BUDGET} allowed characters`);
  });

  it("puts the changelog in custom content instead of the card when the token is used", () => {
    const message = alertMessage("Update {version}\n{changelog}");
    assert.ok(message.customContent?.includes("x".repeat(100)));
    assert.ok(!JSON.stringify(message.container.toJSON()).includes("Changelog"));
    assert.ok(totalTextChars(message) <= V2_TEXT_BUDGET);
  });

  it("omits the changelog when custom content leaves no room", () => {
    const message = alertMessage("a".repeat(3_950));
    assert.ok(!message.customContent?.includes("x"));
    assert.ok(!JSON.stringify(message.container.toJSON()).includes("Changelog"));
    assert.ok(totalTextChars(message) <= V2_TEXT_BUDGET);
  });
});
