import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";

const FAKE_HASH = "version-2f8a1c";

const originalBase = process.env.CLIENTSETTINGS_BASE;

let server: Server;
const requests: IncomingHttpHeaders[] = [];
let fetchRobloxPrimary: (
  channel: string,
) => Promise<{ clientVersionUpload?: string; version?: string } | null>;

before(async () => {
  server = createServer((req, res) => {
    requests.push(req.headers);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ clientVersionUpload: FAKE_HASH }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };

  process.env.CLIENTSETTINGS_BASE = `http://127.0.0.1:${port}`;
  ({ fetchRobloxPrimary } = await import("../src/lib/robloxVersion.js"));
});

after(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((err) => (err ? reject(err) : resolve())),
  );
  if (originalBase === undefined) delete process.env.CLIENTSETTINGS_BASE;
  else process.env.CLIENTSETTINGS_BASE = originalBase;
});

describe("fetchRobloxPrimary", () => {
  it("returns the hash for LIVE without a channel token header", async () => {
    const index = requests.length;
    const data = await fetchRobloxPrimary("LIVE");
    assert.equal(data?.clientVersionUpload, FAKE_HASH);
    assert.equal(requests[index]["roblox-channel-token"], undefined);
  });

  it("returns the hash for ZBeta without a channel token header", async () => {
    const index = requests.length;
    const data = await fetchRobloxPrimary("ZBeta");
    assert.equal(data?.clientVersionUpload, FAKE_HASH);
    assert.equal(requests[index]["roblox-channel-token"], undefined);
  });
});
