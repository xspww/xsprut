import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  ALERT_CHANGELOG_MAX_CHARS,
  clearWeaoChangelogCache,
  fetchWeaoChangelogForVersion,
  fetchWeaoLatestChangelog,
  formatChangelogForAlert,
  pickChangelogForVersion,
  truncateChangelog,
} from "../src/lib/weaoChangelogs";

describe("fetchWeaoLatestChangelog", () => {
  it("uses the trackerId endpoint and returns the newest usable entry", async () => {
    clearWeaoChangelogCache();
    let requested = "";
    const entry = await fetchWeaoLatestChangelog("WEAO4a1f93j6", async (url) => {
      requested = url;
      return {
        trackerId: "WEAO4a1f93j6",
        displayName: "Real",
        count: 3,
        changelogs: [
          // Versions and order are not reliable — timestamp is the sort key.
          { version: "3.2.2", changelog: "middle", timestamp: 1795040764795 },
          { version: "3.2.1", changelog: "old", timestamp: 1794953974051 },
          { version: "3.2.3", changelog: "* Luau 0.747 -> 0.748", timestamp: 1795318591432 },
          { version: "empty", changelog: "  ", timestamp: 9999999999999 },
        ],
      };
    });

    assert.equal(requested, "https://weao.xyz/api/status/exploits/changelogs/WEAO4a1f93j6");
    assert.equal(entry?.version, "3.2.3");
    assert.equal(entry?.changelog, "* Luau 0.747 -> 0.748");
  });

  it("ignores malformed changelog values", async () => {
    clearWeaoChangelogCache();
    const entry = await fetchWeaoLatestChangelog("ID-JUNK", async () => ({
      changelogs: [
        { version: "1", changelog: 123, timestamp: 999 },
        { version: "2", changelog: "valid", timestamp: 2 },
      ],
    }));
    assert.equal(entry?.version, "2");
  });

  it("falls back to the date field when timestamp is missing", async () => {
    clearWeaoChangelogCache();
    const entry = await fetchWeaoLatestChangelog("ID-DATE", async () => ({
      changelogs: [
        { version: "1", changelog: "older", date: "2026-01-01T00:00:00.000Z" },
        { version: "2", changelog: "newer", date: "2026-11-22T03:36:31.432Z" },
      ],
    }));
    assert.equal(entry?.version, "2");
    assert.equal(entry?.changelog, "newer");
  });

  it("caches per trackerId until cleared", async () => {
    clearWeaoChangelogCache();
    let calls = 0;
    const fetchJson = async () => {
      calls += 1;
      return { changelogs: [{ version: "1", changelog: "text", timestamp: 1 }] };
    };

    await fetchWeaoLatestChangelog("ID-1", fetchJson);
    await fetchWeaoLatestChangelog("ID-1", fetchJson);
    assert.equal(calls, 1);

    await fetchWeaoLatestChangelog("ID-2", fetchJson);
    assert.equal(calls, 2);

    clearWeaoChangelogCache();
    await fetchWeaoLatestChangelog("ID-1", fetchJson);
    assert.equal(calls, 3);
  });

  it("caches an empty result for exploits without changelogs", async () => {
    clearWeaoChangelogCache();
    let calls = 0;
    const fetchJson = async () => {
      calls += 1;
      return { changelogs: [], count: 0 };
    };

    assert.equal(await fetchWeaoLatestChangelog("WEAO0fc0936f", fetchJson), null);
    assert.equal(await fetchWeaoLatestChangelog("WEAO0fc0936f", fetchJson), null);
    assert.equal(calls, 1);
  });

  it("returns null without fetching when trackerId is missing or blank", async () => {
    clearWeaoChangelogCache();
    let called = false;
    const fetchJson = async () => {
      called = true;
      return null;
    };

    assert.equal(await fetchWeaoLatestChangelog(undefined, fetchJson), null);
    assert.equal(await fetchWeaoLatestChangelog("   ", fetchJson), null);
    assert.equal(called, false);
  });

  it("returns null (and caches it) when the fetch throws", async () => {
    clearWeaoChangelogCache();
    let calls = 0;
    const fetchJson = async () => {
      calls += 1;
      throw new Error("network down");
    };

    assert.equal(await fetchWeaoLatestChangelog("ID-ERR", fetchJson), null);
    let calledAgain = false;
    await fetchWeaoLatestChangelog("ID-ERR", async () => {
      calledAgain = true;
      return { changelogs: [{ version: "1", changelog: "late", timestamp: 1 }] };
    });
    assert.equal(calls, 1);
    assert.equal(calledAgain, false);
  });
});

describe("pickChangelogForVersion", () => {
  it("prefers the entry matching the alert version over a newer entry", async () => {
    const payload = {
      changelogs: [
        { version: "3.2.3", changelog: "shipped now", timestamp: 100 },
        { version: "3.2.4", changelog: "newer, unrelated", timestamp: 200 },
      ],
    };
    assert.equal(pickChangelogForVersion(payload, "3.2.3")?.changelog, "shipped now");
    assert.equal(pickChangelogForVersion(payload, "v3.2.3")?.changelog, "shipped now");

    clearWeaoChangelogCache();
    const entry = await fetchWeaoChangelogForVersion("ID-VERSION", "3.2.3", async () => payload);
    assert.equal(entry?.changelog, "shipped now");
  });

  it("falls back to the newest entry when the version is missing", () => {
    const payload = {
      changelogs: [
        { version: "3.2.3", changelog: "older", timestamp: 100 },
        { version: "3.2.4", changelog: "newest", timestamp: 200 },
      ],
    };
    assert.equal(pickChangelogForVersion(payload)?.changelog, "newest");
    assert.equal(pickChangelogForVersion(payload, "9.9.9")?.changelog, "newest");
  });
});

describe("formatChangelogForAlert", () => {
  it("sanitizes triple backticks so the fenced changelog stays intact", () => {
    assert.equal(truncateChangelog("before ```fence``` after"), "before '''fence''' after");
    assert.equal(
      formatChangelogForAlert({ version: "1", changelog: "use ```cmd``` here", timestamp: 1 }),
      "**Changelog:**\n```\nuse '''cmd''' here\n```",
    );
  });

  it("renders a Changelog heading plus a fenced code block", () => {
    const text = formatChangelogForAlert({
      version: "3.2.3",
      changelog: "* Luau 0.747 -> 0.748\r\n* Fixed stability issues",
      timestamp: 1795318591432,
    });
    assert.equal(
      text,
      "**Changelog:**\n```\n* Luau 0.747 -> 0.748\r\n* Fixed stability issues\n```",
    );
  });

  it("does not repeat the version in the heading", () => {
    const text = formatChangelogForAlert({ version: "3.2.3", changelog: "text", timestamp: 1 });
    assert.equal(text, "**Changelog:**\n```\ntext\n```");
    assert.equal(
      formatChangelogForAlert({ changelog: "No version", timestamp: 1 }),
      "**Changelog:**\n```\nNo version\n```",
    );
  });

  it("caps long changelogs below the 4,000-character TextDisplay limit", () => {
    const text = formatChangelogForAlert({
      version: "1.6.6",
      changelog: "x".repeat(10_000),
      timestamp: 1,
    });
    assert.ok(text);
    assert.ok(text.length <= 4_000);
    assert.ok(text.includes("…"));
    assert.ok(text.endsWith("\n```"));
    assert.equal(truncateChangelog("short").length, 5);
    assert.equal(ALERT_CHANGELOG_MAX_CHARS, 3_500);
  });

  it("returns null when there is no change text", () => {
    assert.equal(formatChangelogForAlert(null), null);
    assert.equal(formatChangelogForAlert({ version: "1", changelog: "  ", timestamp: 1 }), null);
  });
});
