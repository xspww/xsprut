import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { interpolateV2Content } from "../src/lib/v2Message";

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
});
