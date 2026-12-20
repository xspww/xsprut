import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  planEmbedMessages,
  type EmbedStatusCard,
} from "../src/monitoring/executorStatus/embedStatus";
import { snapshotOf } from "../src/monitoring/executorStatus/weao";
import { countV2Components, countV2TextChars } from "../src/lib/v2Message";

const snapshot = snapshotOf([], "version-live");

function card(executorName: string, customContent = ""): EmbedStatusCard {
  return {
    guildId: "g1",
    channelId: "c1",
    executorName,
    displayName: executorName,
    customContent,
    intervalMs: 60_000,
  };
}

/** All TextDisplay strings of a rendered Components v2 container. */
function textContents(value: unknown): string[] {
  if (!value || typeof value !== "object") return [];
  const node = value as { content?: unknown; components?: unknown };
  const texts: string[] = [];
  if (typeof node.content === "string") texts.push(node.content);
  if (Array.isArray(node.components)) {
    for (const component of node.components) texts.push(...textContents(component));
  }
  return texts;
}

function headers(messages: ReturnType<typeof planEmbedMessages>): (string | undefined)[] {
  return messages
    .flat()
    .map((container) => textContents(container.toJSON()).find((text) => text.startsWith("# ")));
}

describe("planEmbedMessages", () => {
  it("renders a single card as one message with one container", () => {
    const messages = planEmbedMessages([card("Real")], snapshot, 1);
    assert.equal(messages.length, 1);
    assert.equal(messages[0].length, 1);
    assert.ok(headers(messages)[0]?.includes("REAL"));
  });

  it("puts several cards in one message but keeps each its own container", () => {
    const messages = planEmbedMessages([card("a"), card("b"), card("c")], snapshot, 1);
    assert.equal(messages.length, 1);
    const containers = messages.flat();
    assert.equal(containers.length, 3);
    for (const container of containers) {
      const cardHeaders = textContents(container.toJSON()).filter((text) => text.startsWith("# "));
      assert.equal(cardHeaders.length, 1);
    }
  });

  it("orders cards by normalized executor name, case-insensitive", () => {
    const messages = planEmbedMessages([card("zeta"), card("Alpha"), card("beta")], snapshot, 1);
    assert.deepEqual(headers(messages), ["# ALPHA", "# BETA", "# ZETA"]);
  });

  it("spills into extra messages when the component cap is reached", () => {
    const perCard = countV2Components(planEmbedMessages([card("a")], snapshot, 1)[0][0]);
    const messages = planEmbedMessages([card("a"), card("b"), card("c"), card("d")], snapshot, 1, {
      maxContainers: 10,
      maxComponents: perCard * 2,
      maxTextChars: 4_000,
    });
    assert.equal(messages.length, 2);
    assert.deepEqual(messages.map((message) => message.length), [2, 2]);
  });

  it("spills into extra messages when the text cap is reached", () => {
    const perCard = countV2TextChars([planEmbedMessages([card("a")], snapshot, 1)[0][0]]);
    const messages = planEmbedMessages([card("a"), card("b")], snapshot, 1, {
      maxContainers: 10,
      maxComponents: 40,
      maxTextChars: perCard,
    });
    assert.equal(messages.length, 2);
  });

  it("respects the top-level container cap", () => {
    const messages = planEmbedMessages([card("a"), card("b")], snapshot, 1, {
      maxContainers: 1,
      maxComponents: 40,
      maxTextChars: 4_000,
    });
    assert.deepEqual(messages.map((message) => message.length), [1, 1]);
  });

  it("puts custom content inside its own card's container", () => {
    const messages = planEmbedMessages([card("a", "hello custom"), card("b")], snapshot, 1);
    const [first, second] = messages[0];
    assert.ok(textContents(first.toJSON()).includes("hello custom"));
    assert.ok(!textContents(second.toJSON()).some((text) => text.includes("hello custom")));
  });

  it("truncates custom content to its share of the remaining text budget", () => {
    const base = countV2TextChars([planEmbedMessages([card("a")], snapshot, 1)[0][0]]);
    const messages = planEmbedMessages([card("a", "y".repeat(100))], snapshot, 1, {
      maxContainers: 10,
      maxComponents: 40,
      maxTextChars: base + 10,
    });
    const custom = textContents(messages[0][0].toJSON()).filter((text) => text.startsWith("y"));
    assert.equal(custom.length, 1);
    assert.equal(custom[0].length, 10);
    assert.ok(custom[0].endsWith("…"));
  });

  it("still renders a card that exceeds a cap on its own, alone", () => {
    const messages = planEmbedMessages([card("huge"), card("next")], snapshot, 1, {
      maxContainers: 10,
      maxComponents: 3,
      maxTextChars: 4_000,
    });
    assert.deepEqual(messages.map((message) => message.length), [1, 1]);
  });
});
