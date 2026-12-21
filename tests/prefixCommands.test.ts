import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  acquirePokeLease,
  parsePokeArgs,
  planPokeSequence,
  releasePokeLease,
} from "../src/events/messageCreate/poke";
import {
  buildCommandListContainer,
  type PrefixCommandDoc,
} from "../src/events/messageCreate/commandList";
import { countV2TextChars, V2_TEXT_BUDGET } from "../src/lib/v2Message";

/** Deterministic stand-in for Math.random, cycling through fixed values. */
function fixedRandom(...values: number[]): () => number {
  let index = 0;
  return () => values[index++ % values.length];
}

describe("parsePokeArgs", () => {
  it("accepts both mention forms with 1-10 moves", () => {
    assert.deepEqual(parsePokeArgs("?poke <@123> 1", "123"), { targetId: "123", times: 1 });
    assert.deepEqual(parsePokeArgs("?poke <@123> 3", "123"), { targetId: "123", times: 3 });
    assert.deepEqual(parsePokeArgs("?poke <@!123> 10", "123"), { targetId: "123", times: 10 });
  });

  it("ignores invisible format characters around a pasted mention", () => {
    assert.deepEqual(parsePokeArgs("?poke <@123> 5\u200b", "123"), { targetId: "123", times: 5 });
    assert.deepEqual(parsePokeArgs("\ufeff?poke <@123> 5", "123"), { targetId: "123", times: 5 });
  });

  it("requires Discord to have resolved a user mention", () => {
    assert.equal(parsePokeArgs("?poke <@123> 5", null), null);
    assert.equal(parsePokeArgs("?poke <@&123> 5", null), null);
  });

  it("rejects a raw mention that does not match the resolved user", () => {
    assert.equal(parsePokeArgs("?poke <@123> 5", "456"), null);
  });

  it("rejects out-of-range counts", () => {
    assert.equal(parsePokeArgs("?poke <@123> 0", "123"), null);
    assert.equal(parsePokeArgs("?poke <@123> 11", "123"), null);
  });

  it("rejects malformed input", () => {
    for (const content of [
      "?poke <@123> abc",
      "?poke <@123> 2.5",
      "?poke 123 3",
      "?poke <@123>",
      "?poke <@123> 3 junk",
      "?poke",
      "?ver",
    ]) {
      assert.equal(parsePokeArgs(content, "123"), null, content);
    }
  });
});

describe("planPokeSequence", () => {
  it("returns the requested number of moves from the given channels", () => {
    const plan = planPokeSequence("a", ["a", "b", "c"], 7, fixedRandom(0.1, 0.9));
    assert.ok(plan);
    assert.equal(plan.length, 7);
    for (const id of plan) assert.ok(["a", "b", "c"].includes(id), id);
  });

  it("never repeats the channel the member is currently in", () => {
    const plan = planPokeSequence("a", ["a", "b", "c", "d"], 20, fixedRandom(0, 0.4, 0.99));
    assert.ok(plan);
    let current = "a";
    for (const next of plan) {
      assert.notEqual(next, current);
      current = next;
    }
  });

  it("alternates when the only alternative is the origin channel", () => {
    assert.deepEqual(planPokeSequence("a", ["a", "b"], 4, fixedRandom(0.5)), ["b", "a", "b", "a"]);
  });

  it("returns null when there is no other channel", () => {
    assert.equal(planPokeSequence("a", ["a"], 1), null);
    assert.equal(planPokeSequence("a", [], 1), null);
  });
});

describe("poke lease", () => {
  it("rejects a second acquire until released", () => {
    assert.equal(acquirePokeLease("g1", "u1"), true);
    assert.equal(acquirePokeLease("g1", "u1"), false);
    releasePokeLease("g1", "u1");
    assert.equal(acquirePokeLease("g1", "u1"), true);
    releasePokeLease("g1", "u1");
  });

  it("scopes leases by guild and target", () => {
    assert.equal(acquirePokeLease("g1", "u1"), true);
    assert.equal(acquirePokeLease("g2", "u1"), true);
    assert.equal(acquirePokeLease("g1", "u2"), true);
    releasePokeLease("g1", "u1");
    releasePokeLease("g2", "u1");
    releasePokeLease("g1", "u2");
  });
});

describe("buildCommandListContainer", () => {
  const docs: PrefixCommandDoc[] = [
    { usage: "?ver [LIVE|ZBeta]", description: "แสดงเวอร์ชัน Roblox" },
    { usage: "?status", description: "แสดงสถานะ executor" },
    { usage: "?inv", description: "สร้างลิงก์เชิญ" },
    { usage: "?poke @ผู้ใช้ 1-10", description: "ป่วนผู้ใช้ในช่องเสียง" },
    { usage: "?command", description: "แสดงรายการคำสั่ง" },
  ];

  it("lists every supplied command's usage", () => {
    const rendered = JSON.stringify(buildCommandListContainer(docs).toJSON());
    for (const doc of docs) assert.ok(rendered.includes(doc.usage), doc.usage);
  });

  it("stays well under Discord's v2 text budget", () => {
    const used = countV2TextChars([buildCommandListContainer(docs)]);
    assert.ok(used <= V2_TEXT_BUDGET, `used ${used} of ${V2_TEXT_BUDGET}`);
  });
});
