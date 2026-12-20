import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ComponentType } from "discord.js";
import { buildVerifySetupModal, buildVerifySetupPicker } from "../src/lib/panel/builders";
import { clearVerifyDraft, getVerifyDraft, setVerifyDraft } from "../src/lib/panel/draft";
import { buildAlertsAddPicker } from "../src/lib/panel/sections/alerts";
import { buildExecutorAddPicker } from "../src/lib/panel/sections/executor";
import { buildJoinSetupPicker } from "../src/lib/panel/sections/join";

type JsonComponent = {
  type: number;
  custom_id?: string;
  disabled?: boolean;
  components?: JsonComponent[];
};

function flatten(components: JsonComponent[]): JsonComponent[] {
  return components.flatMap((component) => [component, ...flatten(component.components ?? [])]);
}

function partsOf(rendered: { toJSON(): unknown }): JsonComponent[] {
  const json = rendered.toJSON() as { components: JsonComponent[] };
  return flatten(json.components);
}

describe("verify setup picker", () => {
  it("renders role, channel and mode selects and starts with Continue disabled", () => {
    const all = partsOf(buildVerifySetupPicker(null, {}));
    const find = (id: string) => all.find((part) => part.custom_id === id);
    assert.equal(find("panel:verify:setup:role")?.type, ComponentType.RoleSelect);
    assert.equal(find("panel:verify:setup:channel")?.type, ComponentType.ChannelSelect);
    assert.equal(find("panel:verify:setup:mode")?.type, ComponentType.StringSelect);
    assert.equal(find("panel:verify:setup:continue")?.disabled, true);
  });

  it("enables Continue once a role has been picked", () => {
    const all = partsOf(buildVerifySetupPicker(null, { roleId: "111111111111111111" }));
    assert.equal(all.find((part) => part.custom_id === "panel:verify:setup:continue")?.disabled, false);
  });

  it("asks the modal only for a title and description", () => {
    const ids = partsOf(buildVerifySetupModal())
      .map((part) => part.custom_id)
      .filter((id): id is string => Boolean(id));
    assert.deepEqual(ids, ["title", "description"]);
  });
});

describe("verify setup draft", () => {
  it("stores and merges picks under a guild/user key", () => {
    clearVerifyDraft("draft-store", "user-1");
    setVerifyDraft("draft-store", "user-1", { roleId: "role", mode: "captcha" }, 1_000);
    setVerifyDraft("draft-store", "user-1", { channelId: "channel" }, 2_000);
    assert.deepEqual(getVerifyDraft("draft-store", "user-1", 2_000), {
      roleId: "role",
      channelId: "channel",
      mode: "captcha",
    });
    clearVerifyDraft("draft-store", "user-1");
    assert.equal(getVerifyDraft("draft-store", "user-1", 2_000), undefined);
  });

  it("expires five minutes after the last pick without a real timer", () => {
    clearVerifyDraft("draft-expiry", "user-2");
    setVerifyDraft("draft-expiry", "user-2", { roleId: "role" }, 10_000);
    assert.ok(getVerifyDraft("draft-expiry", "user-2", 10_000 + 299_999));
    assert.equal(getVerifyDraft("draft-expiry", "user-2", 10_000 + 300_000), undefined);
    assert.equal(getVerifyDraft("draft-expiry", "user-2", 10_000 + 300_000), undefined);
  });

  it("keeps two admins' drafts separate", () => {
    clearVerifyDraft("draft-users", "a");
    clearVerifyDraft("draft-users", "b");
    setVerifyDraft("draft-users", "a", { roleId: "role-a" }, 3_000);
    assert.deepEqual(getVerifyDraft("draft-users", "a", 3_000), { roleId: "role-a" });
    assert.equal(getVerifyDraft("draft-users", "b", 3_000), undefined);
    clearVerifyDraft("draft-users", "a");
  });
});

describe("add/setup channel pickers", () => {
  const cases = [
    [buildAlertsAddPicker, "panel:alerts:add:channel"],
    [buildExecutorAddPicker, "panel:executor:add:channel"],
    [buildJoinSetupPicker, "panel:join:setup:channel"],
  ] as const;

  for (const [build, customId] of cases) {
    it(`${customId} renders a channel select`, () => {
      const all = partsOf(build());
      assert.equal(all.find((part) => part.custom_id === customId)?.type, ComponentType.ChannelSelect);
    });
  }
});
