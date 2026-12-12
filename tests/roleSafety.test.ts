import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DANGEROUS_ROLE_PERMISSIONS, verifiedRoleRejection } from "../src/lib/roleSafety";

const base = { id: "role-1", guildId: "guild-1", managed: false, permissions: 0n, position: 1 };

describe("verifiedRoleRejection", () => {
  it("accepts a safe role", () => {
    assert.equal(verifiedRoleRejection(base, 5), null);
    assert.equal(verifiedRoleRejection({ ...base, permissions: (1n << 13n) }, 5), null);
  });

  it("rejects @everyone", () => {
    assert.match(verifiedRoleRejection({ ...base, id: "guild-1" }, 5) ?? "", /everyone/i);
  });

  it("rejects managed roles", () => {
    assert.match(verifiedRoleRejection({ ...base, managed: true }, 5) ?? "", /managed/i);
  });

  it("rejects Administrator", () => {
    assert.ok(verifiedRoleRejection({ ...base, permissions: 1n << 3n }, 5));
  });

  it("rejects BanMembers", () => {
    assert.ok(verifiedRoleRejection({ ...base, permissions: 1n << 2n }, 5));
  });

  it("rejects other dangerous bits", () => {
    assert.equal(DANGEROUS_ROLE_PERMISSIONS.size >= 8, true);
    for (const bit of DANGEROUS_ROLE_PERMISSIONS) {
      assert.ok(verifiedRoleRejection({ ...base, permissions: bit }, 5), `bit ${bit}`);
    }
  });

  it("rejects strings and parses string permissions", () => {
    assert.ok(verifiedRoleRejection({ ...base, permissions: String(1n << 3n) }, 5));
    assert.equal(verifiedRoleRejection({ ...base, permissions: "8192" }, 5), null);
  });

  it("rejects role at or above bot highest", () => {
    assert.ok(verifiedRoleRejection({ ...base, position: 5 }, 5));
    assert.ok(verifiedRoleRejection({ ...base, position: 6 }, 5));
    assert.equal(verifiedRoleRejection({ ...base, position: 4 }, 5), null);
  });

  it("allows unknown position when bot highest is unknown", () => {
    assert.equal(verifiedRoleRejection({ id: "r", guildId: "g", permissions: 0n }), null);
  });
});
