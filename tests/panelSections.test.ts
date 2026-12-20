import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Client } from "discord.js";
import {
  PANEL_SECTIONS,
  findPanelSection,
  findPanelSectionByRefresh,
  type PanelContext,
} from "../src/lib/panel/sections";
import { buildAlertsPanel } from "../src/lib/panel/sections/alerts";
import { buildExecutorPanel } from "../src/lib/panel/sections/executor";
import { buildJoinPanel } from "../src/lib/panel/sections/join";
import { buildConfigPanel } from "../src/lib/panel/sections/config";
import { buildCleanupPanel } from "../src/lib/panel/sections/cleanup";

const EXPECTED_IDS = ["verify", "protect", "alerts", "executor", "join", "config", "status", "cleanup"];
const client = new Client({ intents: [] });
const ctx: PanelContext = { guildId: "guild-without-config", channelId: null, client };

describe("panel section registry", () => {
  it("registers all eight sections", () => {
    assert.deepEqual(PANEL_SECTIONS.map((section) => section.id).sort(), [...EXPECTED_IDS].sort());
  });

  it("gives every section a unique menu and refresh customId", () => {
    const menuIds = PANEL_SECTIONS.map((section) => section.menuCustomId);
    const refreshIds = PANEL_SECTIONS.map((section) => section.refreshCustomId);
    assert.equal(new Set(menuIds).size, PANEL_SECTIONS.length);
    assert.equal(new Set(refreshIds).size, PANEL_SECTIONS.length);
  });

  it("resolves every section by both customId kinds", () => {
    for (const section of PANEL_SECTIONS) {
      assert.equal(findPanelSection(section.menuCustomId), section);
      assert.equal(findPanelSectionByRefresh(section.refreshCustomId), section);
    }
    assert.equal(findPanelSection("panel:unknown"), null);
    assert.equal(findPanelSectionByRefresh("panel:refresh:unknown"), null);
  });
});

describe("new panel section builders", () => {
  const builders = {
    alerts: () => buildAlertsPanel(ctx.guildId, ctx),
    executor: () => buildExecutorPanel(ctx.guildId, ctx),
    join: () => buildJoinPanel(ctx.guildId, ctx),
    config: () => buildConfigPanel(ctx.guildId, ctx),
    cleanup: () => buildCleanupPanel(ctx),
  };

  for (const [name, build] of Object.entries(builders)) {
    it(`${name} renders a container with the powered-by footer on an empty guild`, () => {
      const json = JSON.stringify(build().toJSON());
      assert.ok(json.includes("Powered by xspww"), `${name} is missing the footer`);
    });
  }
});
