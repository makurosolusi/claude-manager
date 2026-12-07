import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { run } from "../src/cli.ts";
import { loadConfig, saveConfig } from "../src/config/config.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import { addMarketEntry } from "../src/market/market.config.ts";
import { PROXY_TTL_MS } from "../src/server/market.read.api.ts";
import { makeMarketModule } from "../src/server/market.api.ts";
import { type FakeMarket, fakeMarket, json, MARKET_URL, pinned, readJsonFixture } from "./market.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const TOKEN = "t".repeat(64); // test-only token
let db: Database;
let fake: FakeMarket;
let clock = Date.parse("2026-08-01T12:00:00Z");
let handle: ReturnType<typeof makeMarketModule>;

const get = async (path: string) => {
  const res = (await handle.read(db, new URL(`http://127.0.0.1${path}`)))!;
  return { status: res.status, body: (await res.json()) as any };
};
async function send(method: string, path: string, body?: unknown, o: { etag?: string | null; readOnly?: boolean } = {}) {
  const etag = o.etag === undefined ? ((await get("/api/market/markets")).body.etag as string) : o.etag;
  const req = new Request(`http://127.0.0.1:5757${path}`, {
    method, headers: { origin: "http://127.0.0.1:5757", "x-cm-token": TOKEN, "content-type": "application/json", ...(etag === null ? {} : { "if-match": etag }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const res = await handle.write(req, db, path, { readOnly: o.readOnly ?? false, token: o.readOnly ? null : TOKEN }, 5757);
  return { status: res.status, body: (await res.json()) as any };
}

beforeEach(async () => {
  db = openDb();
  fake = fakeMarket();
  handle = makeMarketModule({ fetchFn: fake.fetchFn, now: () => new Date(clock) });
  fake.override["GET /v1/agents"] = () => json(readJsonFixture("api/v1/agents.json"));
  const log = console.log;
  console.log = () => {};
  try { await run(["install"]); } finally { console.log = log; }
});
afterEach(() => db.close());

describe("markets", () => {
  test("add inspects first, needs the fingerprint the owner saw, then lists with the key", async () => {
    const dry = await send("POST", "/api/market/markets", { url: MARKET_URL, dryRun: true });
    expect(dry.body.candidate).toMatchObject({ name: "Agent Market (fixture)", url: MARKET_URL, keyId: "test-2026-a" });
    expect((await loadConfig()).markets).toBeUndefined();
    expect((await send("POST", "/api/market/markets", { url: MARKET_URL, fingerprint: "0000" })).status).toBe(409);
    const added = await send("POST", "/api/market/markets", { url: MARKET_URL, fingerprint: dry.body.candidate.fingerprint });
    expect(added.status).toBe(201);
    const list = await get("/api/market/markets");
    expect(list.body.markets).toMatchObject([{ name: "Agent Market (fixture)", host: "market.example.com", fingerprint: dry.body.candidate.fingerprint, fetchedAt: null, agents: 0 }]);
    expect((await send("DELETE", "/api/market/markets/Agent%20Market%20(fixture)")).body).toEqual({ removed: "Agent Market (fixture)" });
    expect((await get("/api/market/markets")).body.markets).toEqual([]);
  });

  test("the preview counts the market's agents and still works when the list fails", async () => {
    const dry = await send("POST", "/api/market/markets", { url: MARKET_URL, dryRun: true });
    expect(dry.body.candidate).toMatchObject({ agents: 4, agentsMore: true });
    fake.override["GET /v1/agents"] = () => new Response("down", { status: 500 });
    const warn = console.warn;
    console.warn = () => {};
    try {
      expect((await send("POST", "/api/market/markets", { url: MARKET_URL, dryRun: true })).body.candidate).toMatchObject({ name: "Agent Market (fixture)", agents: null, agentsMore: false });
    } finally { console.warn = warn; }
  });

  test("local detection offers a market on this machine, says when it is added, and is null when none answers", async () => {
    const found = await get("/api/market/local");
    expect(found.status).toBe(200);
    expect(found.body).toMatchObject({ url: "http://localhost:3000", added: false, candidate: { name: "Agent Market (fixture)", url: "http://localhost:3000", agents: 4 } });
    expect(fake.calls.some((c) => c.key === "GET /.well-known/agent-market.json")).toBe(true);
    await send("POST", "/api/market/markets", { url: "http://localhost:3000", fingerprint: found.body.candidate.fingerprint });
    expect((await get("/api/market/local")).body.added).toBe(true);
    fake.override["GET /.well-known/agent-market.json"] = () => { throw new TypeError("connection refused"); };
    expect((await get("/api/market/local")).body).toMatchObject({ candidate: null, added: true });
  });

  test("writes are refused in read-only mode, with a foreign origin and without a token", async () => {
    expect((await send("POST", "/api/market/markets", { url: MARKET_URL, dryRun: true }, { readOnly: true })).status).toBe(403);
    const res = await handle.write(new Request("http://127.0.0.1:5757/api/market/hire", { method: "POST", headers: { origin: "http://evil.example", "content-type": "application/json" }, body: "{}" }), db, "/api/market/hire", { readOnly: false, token: TOKEN }, 5757);
    expect(res.status).toBe(403);
    expect(handle.isWrite("GET", "/api/market/markets")).toBe(false);
  });
});

describe("catalogue", () => {
  beforeEach(async () => void (await addMarketEntry(pinned())));

  test("a page is proxied with the checked parameters, cached for five minutes, and served stale when the market is down", async () => {
    const q = "/api/market/agents?q=review&sort=downloads&limit=4&cursor=abc";
    const first = await get(q);
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ market: { name: "Agent Market (fixture)" }, stale: false, nextCursor: expect.any(String) });
    expect(first.body.items[0].installed).toBeNull();
    const call = fake.calls.find((c) => c.key.startsWith("GET /v1/agents?"))!;
    expect(call.key).toBe("GET /v1/agents?type=worker&q=review&cursor=abc&sort=downloads&limit=4");

    const seen = fake.calls.length;
    await get(q);
    expect(fake.calls.length).toBe(seen);

    clock += PROXY_TTL_MS + 1;
    fake.override["GET /v1/agents"] = () => { throw new Error("offline"); };
    const stale = await get(q);
    expect(stale.body.stale).toBe(true);
    expect(stale.body.items).toEqual(first.body.items);
    expect((await get("/api/market/agents?q=never-asked")).status).toBe(502);
  });

  test("bad parameters are 400, an unknown market is 404, a market that answers nonsense is 502", async () => {
    expect((await get("/api/market/agents?sort=hot")).status).toBe(400);
    expect((await get("/api/market/agents?limit=500")).status).toBe(400);
    expect((await get("/api/market/agents?market=nope")).status).toBe(404);
    fake.override["GET /v1/agents"] = () => json({ nope: true });
    expect((await get("/api/market/agents")).status).toBe(502);
  });

  test("detail adds reviews and download counts, or says why they are missing", async () => {
    const bare = await get("/api/market/agents/acme/code-reviewer");
    expect(bare.body.agent.id).toBe("acme/code-reviewer");
    expect(bare.body.reviews).toBeNull();
    expect(bare.body.warnings.join("\n")).toContain("market.example.com/v1/agents/acme/code-reviewer/reviews");

    fake.override["GET /v1/agents/acme/code-reviewer/reviews"] = () => json({ items: [{ id: "1", author: { handle: "ana" }, rating: 5, body: "<b>great</b>", version: "1.0.0", createdAt: "2026-07-02T00:00:00Z", secret: "x" }], nextCursor: null });
    fake.override["GET /v1/agents/acme/code-reviewer/downloads"] = () => json({ total: 42, daily: [{ day: "2026-07-31", installs: 3 }], perVersion: [] });
    const full = await get("/api/market/agents/acme/code-reviewer");
    expect(full.body.reviews.items).toEqual([{ id: "1", handle: "ana", rating: 5, body: "<b>great</b>", version: "1.0.0", createdAt: "2026-07-02T00:00:00Z" }]);
    expect(full.body.downloads).toEqual({ total: 42, daily: [{ day: "2026-07-31", installs: 3 }] });
    expect((await get("/api/market/agents/acme/missing")).status).toBe(502);
  });
});

describe("hire, update, fire and refresh", () => {
  beforeEach(async () => void (await addMarketEntry(pinned())));
  const hire = (body: object, etag?: string | null) => send("POST", "/api/market/hire", { market: "Agent Market (fixture)", ...body }, { etag });

  test("a dry run previews, a real hire needs If-Match, a stale etag is 412, and the card then shows as installed", async () => {
    const dry = await hire({ id: "acme/test-writer", dryRun: true }, null);
    expect(dry.status).toBe(200);
    expect(dry.body.preview).toMatchObject({ name: "test-writer", market: { version: "1.2.0" } });
    expect(dry.body.preview.tools.map((t: any) => t.risk)).toEqual(["normal", "high", "high", "high"]);
    expect((await hire({ id: "acme/test-writer" }, null)).status).toBe(428);
    expect((await hire({ id: "acme/test-writer" }, "stale")).status).toBe(412);

    const ok = await hire({ id: "acme/test-writer" });
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({ name: "test-writer", dropped: [] });
    expect((await hire({ id: "acme/test-writer" })).status).toBe(409);
    const installed = await get("/api/market/installed");
    expect(installed.body.items).toMatchObject([{ name: "test-writer", id: "acme/test-writer", version: "1.2.0", edited: false, update: false, revoked: null, disabled: false }]);
    expect((await hire({ id: "evil/tampered-agent" })).status).toBe(409);
  });

  test("a downgrade needs allowDowngrade; the dry run flags it for the dialog", async () => {
    await hire({ id: "acme/test-writer" });
    const c = await loadConfig();
    c.customRoles["test-writer"]!.origin!.version = "1.3.0";
    await saveConfig(c);
    const refused = await send("POST", "/api/market/update", { name: "test-writer" });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toMatch(/withdrawn; you keep 1\.3\.0/);
    const dry = await send("POST", "/api/market/update", { name: "test-writer", dryRun: true, allowDowngrade: true });
    expect(dry.body).toMatchObject({ downgrade: true, preview: { from: "1.3.0", to: "1.2.0" } });
    const ok = await send("POST", "/api/market/update", { name: "test-writer", version: "1.2.0", allowDowngrade: true });
    expect(ok.body).toMatchObject({ version: "1.2.0" });
    expect((await send("POST", "/api/market/update", { name: "test-writer", allowDowngrade: "yes" })).status).toBe(400);
  });

  test("update previews the change, an edited copy needs an action, fire refuses an edited copy until forced", async () => {
    await hire({ id: "acme/test-writer" });
    const c = await loadConfig();
    c.customRoles["test-writer"]!.origin!.version = "1.1.0";
    c.customRoles["test-writer"]!.prompt = "Mine.";
    await saveConfig(c);

    const dry = await send("POST", "/api/market/update", { name: "test-writer", dryRun: true });
    expect(dry.body.preview).toMatchObject({ from: "1.1.0", to: "1.2.0", edited: true, toolsAdded: [] });
    expect((await send("POST", "/api/market/update", { name: "test-writer" })).status).toBe(409);
    const took = await send("POST", "/api/market/update", { name: "test-writer", action: "take" });
    expect(took.body).toMatchObject({ version: "1.2.0", backed_up: true });
    expect((await send("POST", "/api/market/update", { name: "test-writer", action: "burn" })).status).toBe(400);

    const again = await loadConfig();
    again.customRoles["test-writer"]!.prompt = "Edited again.";
    await saveConfig(again);
    expect((await send("POST", "/api/market/fire", { name: "test-writer" })).status).toBe(409);
    const fired = await send("POST", "/api/market/fire", { name: "test-writer", force: true });
    expect(fired.body).toMatchObject({ name: "test-writer", backed_up: true });
    expect((await loadConfig()).customRoles["test-writer"]).toBeUndefined();
    expect((await send("POST", "/api/market/fire", { name: "test-writer" })).status).toBe(404);
  });

  test("refresh runs the tick: a revoked agent comes back disabled in the results and in installed", async () => {
    await hire({ id: "acme/code-reviewer" });
    const c = await loadConfig();
    c.customRoles["code-reviewer"]!.origin = { ...c.customRoles["code-reviewer"]!.origin!, ref: "market.example.com/acme/old-linter", version: "2.0.0" };
    await saveConfig(c);
    const before = await get("/api/market/installed");
    expect(before.body.items[0].disabled).toBe(false); // revoked in the cached list, but nothing is disabled until a refresh runs

    const res = await send("POST", "/api/market/refresh", {});
    expect(res.body.results).toMatchObject([{ ok: true, disabled: ["code-reviewer"], revoked: [{ id: "acme/old-linter", version: "2.0.0" }] }]);
    const after = await get("/api/market/installed");
    expect(after.body.items[0]).toMatchObject({ disabled: true, revoked: { reason: expect.stringContaining("~/.ssh") } });
    expect((await send("POST", "/api/market/refresh", { market: "nope" })).status).toBe(404);
  });
});
