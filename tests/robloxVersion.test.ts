import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";

const FAKE_TOKEN = "test-channel-token-123";
const FAKE_HASH = "version-2f8a1c";

const originalBase = process.env.CLIENTSETTINGS_BASE;
const originalToken = process.env.ROBLOX_CHANNEL_TOKEN;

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
  process.env.ROBLOX_CHANNEL_TOKEN = FAKE_TOKEN;
  ({ fetchRobloxPrimary } = await import("../src/lib/robloxVersion.js"));
});

after(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((err) => (err ? reject(err) : resolve())),
  );
  if (originalBase === undefined) delete process.env.CLIENTSETTINGS_BASE;
  else process.env.CLIENTSETTINGS_BASE = originalBase;
  if (originalToken === undefined) delete process.env.ROBLOX_CHANNEL_TOKEN;
  else process.env.ROBLOX_CHANNEL_TOKEN = originalToken;
});

describe("fetchRobloxPrimary channel token header", () => {
  it("sends the token on ZBeta requests", async () => {
    const index = requests.length;
    const data = await fetchRobloxPrimary("ZBeta");
    assert.equal(data?.clientVersionUpload, FAKE_HASH);
    assert.equal(requests[index]["roblox-channel-token"], FAKE_TOKEN);
  });

  it("omits the token on LIVE requests", async () => {
    const index = requests.length;
    const data = await fetchRobloxPrimary("LIVE");
    assert.equal(data?.clientVersionUpload, FAKE_HASH);
    assert.equal(requests[index]["roblox-channel-token"], undefined);
  });
});
