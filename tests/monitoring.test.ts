import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  createExecutorUpdateContainer,
  formatLastBanwave,
  resolveExecutorRobloxVersion,
} from "../src/monitoring/executorStatus";

const YEAR = new Date().getFullYear();

describe("resolveExecutorRobloxVersion", () => {
  it("prefers the Roblox version WEAO reports for the exploit over LIVE", () => {
    assert.equal(
      resolveExecutorRobloxVersion({ rbxversion: "version-aaa111" }, "version-live999"),
      "version-aaa111",
    );
  });

  it("trims whitespace from the exploit's Roblox version", () => {
    assert.equal(
      resolveExecutorRobloxVersion({ rbxversion: "  version-aaa111 " }, "version-live999"),
      "version-aaa111",
    );
  });

  it("falls back to the LIVE version when the exploit has none", () => {
    assert.equal(
      resolveExecutorRobloxVersion({ rbxversion: undefined }, "version-live999"),
      "version-live999",
    );
    assert.equal(
      resolveExecutorRobloxVersion({ rbxversion: "   " }, "version-live999"),
      "version-live999",
    );
    assert.equal(resolveExecutorRobloxVersion({}, "version-live999"), "version-live999");
  });

  it("falls back to N/A when neither source has a version", () => {
    assert.equal(resolveExecutorRobloxVersion({}, ""), "N/A");
    assert.equal(resolveExecutorRobloxVersion({ rbxversion: " " }, "  "), "N/A");
  });
});

describe("formatLastBanwave", () => {
  it("returns null when there is no banwave mention", () => {
    assert.equal(formatLastBanwave(undefined), null);
    assert.equal(formatLastBanwave(""), null);
    assert.equal(formatLastBanwave("Updated 3 days ago"), null);
  });

  it("formats a single day as DD/MM/YYYY", () => {
    assert.equal(formatLastBanwave("Last banwave: June 1st"), `01/06/${YEAR}`);
    assert.equal(formatLastBanwave("Last banwave: May 26"), `26/05/${YEAR}`);
  });

  it("formats a day range as DD-DD/MM/YYYY", () => {
    assert.equal(formatLastBanwave("Last banwave: March 6-18th"), `06-18/03/${YEAR}`);
  });

  it("passes through unparseable banwave text verbatim", () => {
    assert.equal(formatLastBanwave("Last banwave: soon"), "Last banwave: soon");
  });
});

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

const alertBase = {
  displayName: "Real",
  verDisplay: "3.2.3",
  robloxVersion: "version-2c6fd5e09aaf4cfa",
  nowUnix: 1795318591,
};

describe("createExecutorUpdateContainer changelog", () => {
  it("renders the changelog as its own text display", () => {
    const texts = textContents(
      createExecutorUpdateContainer({
        ...alertBase,
        changelogText: "**Changelog:**\n```\n* Luau 0.747 -> 0.748\n```",
      }).toJSON(),
    );

    assert.ok(texts.includes("**Changelog:**\n```\n* Luau 0.747 -> 0.748\n```"));
  });

  it("keeps the original card when there is no changelog", () => {
    const texts = textContents(createExecutorUpdateContainer(alertBase).toJSON());
    assert.equal(texts.some((text) => text.includes("Changelog")), false);
    assert.ok(texts.some((text) => text.includes("An exploit update has been detected!")));
    assert.ok(texts.some((text) => text.includes("Powered by WEAO")));
  });

  it("renders the changelog even when the executor has no logo", () => {
    const texts = textContents(
      createExecutorUpdateContainer({
        ...alertBase,
        logoUrl: null,
        changelogText: "**Changelog:**\n```\n* Fixed stability issues\n```",
      }).toJSON(),
    );
    assert.ok(texts.some((text) => text.includes("* Fixed stability issues")));
  });
});
