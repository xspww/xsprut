import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildComingSoonPanel,
  buildMainMenu,
  buildStatusPanel,
  buildVerifyPanel,
} from "../src/lib/panel/builders";

describe("panel builders", () => {
  it("buildMainMenu renders the powered-by footer", () => {
    const json = JSON.stringify(buildMainMenu().toJSON());
    assert.ok(json.includes("Powered by xspww"));
  });

  it("buildComingSoonPanel renders the powered-by footer", () => {
    const json = JSON.stringify(buildComingSoonPanel("Title", "hint").toJSON());
    assert.ok(json.includes("Powered by xspww"));
  });

  it("buildStatusPanel renders against an empty guild config", () => {
    const json = JSON.stringify(buildStatusPanel("guild-without-config").toJSON());
    assert.ok(json.includes("Server Status"));
  });

  it("buildVerifyPanel renders the not-configured branch", () => {
    const json = JSON.stringify(buildVerifyPanel("guild-without-config").toJSON());
    assert.ok(json.includes("Verification"));
  });
});
