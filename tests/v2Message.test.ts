import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  countV2Components,
  countV2TextChars,
  fitCustomContentToBudget,
  interpolateV2Content,
  sendV2Message,
  V2_MAX_COMPONENTS,
  V2_MAX_TOP_LEVEL_COMPONENTS,
  V2_TEXT_BUDGET,
} from "../src/lib/v2Message";
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  SectionBuilder,
  SeparatorBuilder,
  TextDisplayBuilder,
  ThumbnailBuilder,
  type TextBasedChannel,
} from "discord.js";

describe("sendV2Message allowedMentions", () => {
  const channel = {
    isSendable: () => true,
    send: async (payload: unknown) => payload,
  } as unknown as TextBasedChannel;

  it("defaults to no mentions", async () => {
    const payload = (await sendV2Message(channel, [])) as { allowedMentions?: unknown };
    assert.deepEqual(payload.allowedMentions, { parse: [] });
  });

  it("passes through an explicit allowedMentions", async () => {
    const payload = (await sendV2Message(channel, [], undefined, {
      allowedMentions: { users: ["1"] },
    })) as { allowedMentions?: unknown };
    assert.deepEqual(payload.allowedMentions, { users: ["1"] });
  });
});

describe("interpolateV2Content", () => {
  it("replaces {changelog} alongside the existing tokens", () => {
    const result = interpolateV2Content("Update {version} for {channel}:\n{changelog}", {
      version: "3.2.3",
      channel: "version-2c6fd5e09aaf4cfa",
      changelog: "* Luau 0.747 -> 0.748",
    });
    assert.equal(
      result,
      "Update 3.2.3 for version-2c6fd5e09aaf4cfa:\n* Luau 0.747 -> 0.748",
    );
  });

  it("drops {changelog} when no changelog was fetched", () => {
    const result = interpolateV2Content("New: {version}\n{changelog}", { version: "3.2.3" });
    assert.equal(result, "New: 3.2.3");
  });

  it("returns undefined when interpolation leaves only whitespace", () => {
    assert.equal(interpolateV2Content("  {changelog}  ", {}), undefined);
    assert.equal(interpolateV2Content(null, { changelog: "text" }), undefined);
  });

  it("interpolates changelog text containing replacement patterns literally", () => {
    assert.equal(
      interpolateV2Content("Log: {changelog}", { changelog: "fixed $& and $' and $$" }),
      "Log: fixed $& and $' and $$",
    );
  });
});

describe("v2 text budget helpers", () => {
  it("counts TextDisplay content in builders, raw components and arrays", () => {
    const display = new TextDisplayBuilder().setContent("abcd");
    const container = { type: 17, components: [{ type: 10, content: "xy" }] };
    assert.equal(countV2TextChars([display]), 4);
    assert.equal(countV2TextChars([container]), 2);
    assert.equal(countV2TextChars([display, container]), 6);
    assert.equal(countV2TextChars({ type: 10, content: "abc" }), 3);
  });

  it("fits custom content into the room left by the other components", () => {
    const existing = [new TextDisplayBuilder().setContent("x".repeat(V2_TEXT_BUDGET - 10))];
    assert.equal(fitCustomContentToBudget(existing, "abc"), "abc");
    const fitted = fitCustomContentToBudget(existing, "y".repeat(50));
    assert.equal(fitted?.length, 10);
    assert.ok(fitted?.endsWith("…"));
    assert.equal(fitCustomContentToBudget([new TextDisplayBuilder().setContent("x".repeat(V2_TEXT_BUDGET))], "abc"), undefined);
  });
});

describe("countV2Components", () => {
  it("counts every node of a realistic card, nesting and accessories included", () => {
    const container = new ContainerBuilder()
      .addSectionComponents(
        new SectionBuilder()
          .setThumbnailAccessory(new ThumbnailBuilder().setURL("https://example.com/logo.png"))
          .addTextDisplayComponents(
            new TextDisplayBuilder().setContent("# REAL"),
            new TextDisplayBuilder().setContent("**Product**"),
          ),
      )
      .addSeparatorComponents(new SeparatorBuilder())
      .addActionRowComponents(
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder().setLabel("Website").setStyle(ButtonStyle.Link).setURL("https://example.com"),
        ),
      )
      .addTextDisplayComponents(new TextDisplayBuilder().setContent("-# footer"));

    // container + section + 2 text + thumbnail + separator + row + button + text
    assert.equal(countV2Components([container]), 9);
  });

  it("counts raw JSON at every level and ignores a payload wrapper", () => {
    const payload = {
      components: [
        {
          type: 17,
          components: [
            { type: 10, content: "hello" },
            { type: 1, components: [{ type: 2, label: "b" }] },
          ],
        },
      ],
    };
    assert.equal(countV2Components(payload), 4);
    assert.equal(countV2Components([{ type: 10, content: "x" }]), 1);
  });

  it("exposes Discord's message caps", () => {
    assert.equal(V2_MAX_COMPONENTS, 40);
    assert.equal(V2_MAX_TOP_LEVEL_COMPONENTS, 10);
  });
});
