import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { loadConfig, saveConfig } from "../src/config/config.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import { addMarketEntry } from "../src/market/market.config.ts";
import { readMarketCredential, saveMarketToken } from "../src/market/market.credentials.ts";
import { markActor } from "../src/server/access.guard.ts";
import { makeMarketModule } from "../src/server/market.api.ts";
import { makeMarketPublishModule } from "../src/server/market.publish.api.ts";
import { PUBLISHED_TTL_MS } from "../src/server/market.published.api.ts";
import { setPrivacy } from "../src/server/privacy.state.ts";
import { fakeMarket, json, MARKET_URL, pinned, type FakeMarket } from "./market.fixture.ts";
import { authorMarket, HANDLE, TOKEN, type AuthorState } from "./market.publish.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const SESSION = "s".repeat(64); // test-only dashboard token
const PORT = 5757;
let db: Database;
let fake: FakeMarket;
let market: AuthorState;
let clock = Date.parse("2026-12-06T10:00:00Z");
let mod: ReturnType<typeof makeMarketPublishModule>;

const deps = () => ({ fetchFn: fake.fetchFn, now: () => new Date(clock) });
interface SendOpts { readOnly?: boolean; agent?: boolean; headers?: Record<string, string> }
async function send(method: string, path: string, body?: unknown, o: SendOpts = {}) {
  const req = new Request(`http://127.0.0.1:${PORT}${path}`, {
    method, headers: { origin: `http://127.0.0.1:${PORT}`, "x-cm-token": SESSION, "content-type": "application/json", ...o.headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (o.agent) markActor(req, "manager:abc");
  const res = await mod.write(req, db, path, { readOnly: o.readOnly ?? false, token: o.readOnly ? null : SESSION }, PORT);
  const text = await res.text();
  return { status: res.status, body: JSON.parse(text) as any, text };
}
const get = async (path: string) => {
  const res = (await mod.read(db, new URL(`http://127.0.0.1:${PORT}${path}`)))!;
  const text = await res.text();
  return { status: res.status, body: JSON.parse(text) as any, text };
};

beforeEach(async () => {
  db = openDb();
  fake = fakeMarket();
  market = authorMarket(fake);
  mod = makeMarketPublishModule(deps());
  await addMarketEntry(pinned());
  const c = await loadConfig();
  await saveConfig({ ...c, customRoles: { "test-writer": { tier: "work", description: "Writes focused unit tests. Use when a change needs tests.", tools: ["Read", "Grep"], prompt: "Write the smallest failing test." } } });
  saveMarketToken(MARKET_URL, TOKEN, HANDLE);
});
afterEach(() => {
  setPrivacy(false);
  db.close();
});

describe("POST /api/market/publish", () => {
  test("dry run, confirm with previewSha, then the badge; a changed agent is a 409 with a code", async () => {
    const dry = await send("POST", "/api/market/publish", { agent: "test-writer", dryRun: true });
    expect(dry.status).toBe(200);
    expect(dry.body.preview).toMatchObject({ action: "create", version: "1.0.0", ok: true });
    expect((await send("POST", "/api/market/publish", { agent: "test-writer" })).status).toBe(400);

    const c = await loadConfig();
    await saveConfig({ ...c, customRoles: { "test-writer": { ...c.customRoles["test-writer"]!, prompt: "changed" } } });
    const stale = await send("POST", "/api/market/publish", { agent: "test-writer", previewSha: dry.body.preview.previewSha });
    expect([stale.status, stale.body.code]).toEqual([409, "preview-changed"]);

    const again = await send("POST", "/api/market/publish", { agent: "test-writer", dryRun: true });
    const done = await send("POST", "/api/market/publish", { agent: "test-writer", previewSha: again.body.preview.previewSha });
    expect(done.body.result).toEqual({ outcome: "published", id: "ana/test-writer", version: "1.0.0", status: "listed", warnings: [] });
    for (const r of [dry, stale, again, done]) expect(r.text).not.toContain(TOKEN);
  });

  test("every guard: an agent, a request from another computer or through a proxy, and a read-only dashboard are refused", async () => {
    const body = { agent: "test-writer", dryRun: true };
    await saveConfig({ ...(await loadConfig()), marketAgentPublish: false }); // the owner turned agent publishing off
    const agent = await send("POST", "/api/market/publish", { agent: "test-writer", previewSha: "x".repeat(64) }, { agent: true });
    expect([agent.status, agent.body.error]).toEqual([409, expect.stringContaining("Only the owner")]);
    expect((await send("POST", "/api/market/publish", body, { headers: { "x-forwarded-for": "10.0.0.9" } })).body.code).toBe("local-only");
    expect((await send("POST", "/api/market/publish", body, { readOnly: true })).status).toBe(403);
    expect((await send("POST", "/api/market/publish", body, { headers: { origin: "http://evil.example" } })).status).toBe(403);
    expect((await send("PUT", "/api/market/token", { token: TOKEN }, { agent: true })).status).toBe(409);
    expect(fake.calls).toEqual([]);
  });

  test("an agent may dry-run even while publishing is off, as the CLI allows; only the real publish is refused", async () => {
    await saveConfig({ ...(await loadConfig()), marketAgentPublish: false });
    const dry = await send("POST", "/api/market/publish", { agent: "test-writer", dryRun: true }, { agent: true });
    expect(dry.status).toBe(200);
    expect(dry.body.preview.previewSha).toBeTruthy();
  });

  test("a division hired from a pack is refused with not-publishable", async () => {
    const c = await loadConfig();
    await saveConfig({ ...c, divisions: { list: [{ id: "qa", name: "QA", purpose: "Find bugs", manager: "manager", roster: ["test-writer"], pack: { ref: "market.example.com/bob/qa", version: "1.0.0", hiredAt: "2026-01-01T00:00:00Z", hired: [] } }] } });
    const r = await send("POST", "/api/market/publish", { division: "qa", dryRun: true });
    expect([r.status, r.body.code]).toEqual([400, "not-publishable"]);
  });

  test("a division: pending review comes back as an outcome", async () => {
    const c = await loadConfig();
    await saveConfig({ ...c, divisions: { list: [{ id: "qa", name: "QA", purpose: "Find bugs", manager: "manager", roster: ["test-writer"] }] } });
    market.reviewNext = 1;
    const dry = await send("POST", "/api/market/publish", { division: "qa", dryRun: true });
    const done = await send("POST", "/api/market/publish", { division: "qa", previewSha: dry.body.preview.previewSha });
    expect(done.body.result).toEqual({ outcome: "pending", waiting: ["test-writer"] });
    expect((await send("POST", "/api/market/publish", { division: "qa", agent: "test-writer", dryRun: true })).status).toBe(400);
  });
});

describe("token", () => {
  test("PUT checks it on the market and answers with the view only; DELETE clears it", async () => {
    saveMarketToken(MARKET_URL, "amk_old_token_value_x");
    const put = await send("PUT", "/api/market/token", { token: TOKEN });
    expect(put.body).toEqual({ token: { set: true, last4: "cdef", handle: "ana" } });
    expect(put.text).not.toContain(TOKEN);
    expect(readMarketCredential(MARKET_URL)?.token).toBe(TOKEN);
    const bad = await send("PUT", "/api/market/token", { token: "amk_wrong_token_value" });
    expect([bad.status, bad.body.code]).toEqual([400, "token-refused"]);
    expect(bad.text).not.toContain("amk_wrong_token_value");
    expect(readMarketCredential(MARKET_URL)?.token).toBe(TOKEN);
    expect((await send("DELETE", "/api/market/token", {})).body).toEqual({ removed: true, token: { set: false, last4: null, handle: null } });
  });

  test("the markets list carries the token view, masked in privacy mode", async () => {
    const markets = makeMarketModule(deps());
    const list = async () => (await (await markets.read(db, new URL("http://127.0.0.1/api/market/markets")))!.text());
    expect(JSON.parse(await list()).markets[0].token).toEqual({ set: true, last4: "cdef", handle: "ana" });
    setPrivacy(true);
    const text = await list();
    expect(JSON.parse(text).markets[0].token).toEqual({ set: true, last4: null, handle: null });
    expect(text).not.toContain(TOKEN);
  });
});

describe("GET /api/market/published", () => {
  async function publishOnce() {
    const dry = await send("POST", "/api/market/publish", { agent: "test-writer", dryRun: true });
    await send("POST", "/api/market/publish", { agent: "test-writer", previewSha: dry.body.preview.previewSha });
  }
  const meAgents = (review: string | null) => () => json({ items: [{ id: "ana/test-writer", latestVersion: "1.0.0", versions: [{ version: "1.0.0", review }] }] });

  test("published, then changed locally, review from the market, missing when gone; cached 60 s", async () => {
    await publishOnce();
    fake.override["GET /v1/me/agents"] = meAgents(null);
    fake.override["GET /v1/me/packs"] = json({ items: [] });
    const first = await get("/api/market/published");
    expect(first.body).toMatchObject({ market: MARKET_URL, stale: false, token: { set: true } });
    expect(first.body.items).toEqual([{ kind: "agent", local: "test-writer", id: "ana/test-writer", version: "1.0.0", state: "published", latestVersion: "1.0.0", url: `${MARKET_URL}/market/ana/test-writer` }]);
    expect(first.text).not.toContain(TOKEN);

    const c = await loadConfig();
    await saveConfig({ ...c, customRoles: { "test-writer": { ...c.customRoles["test-writer"]!, prompt: "edited" } } });
    expect((await get("/api/market/published")).body.items[0].state).toBe("changed");
    expect(fake.calls.filter((x) => x.key === "GET /v1/me/agents")).toHaveLength(1);

    clock += PUBLISHED_TTL_MS + 1;
    fake.override["GET /v1/me/agents"] = meAgents("pending");
    expect((await get("/api/market/published")).body.items[0].state).toBe("review");
    clock += PUBLISHED_TTL_MS + 1;
    fake.override["GET /v1/me/agents"] = json({ items: [] });
    expect((await get("/api/market/published")).body.items[0].state).toBe("missing");
  });

  test("a publish after the last read refreshes the cached list instead of calling the new link missing", async () => {
    fake.override["GET /v1/me/agents"] = json({ items: [] });
    fake.override["GET /v1/me/packs"] = json({ items: [] });
    expect((await get("/api/market/published")).body.items).toEqual([]);
    clock += 1000;
    await publishOnce();
    fake.override["GET /v1/me/agents"] = meAgents(null);
    expect((await get("/api/market/published")).body.items[0].state).toBe("published");
  });

  test("an id left out of a full page (50) is not called missing", async () => {
    await publishOnce();
    fake.override["GET /v1/me/agents"] = json({ items: Array.from({ length: 50 }, (_, i) => ({ id: `ana/other-${i}`, latestVersion: "1.0.0", versions: [] })) });
    fake.override["GET /v1/me/packs"] = json({ items: [] });
    expect((await get("/api/market/published")).body.items[0]).toMatchObject({ state: "published", latestVersion: null });
  });

  test("setting or removing the token drops the cached market list", async () => {
    await publishOnce();
    fake.override["GET /v1/me/agents"] = meAgents(null);
    fake.override["GET /v1/me/packs"] = json({ items: [] });
    await get("/api/market/published");
    await send("DELETE", "/api/market/token", {});
    expect((await get("/api/market/published")).body.items[0].latestVersion).toBeNull(); // no token: the market is not asked
    await send("PUT", "/api/market/token", { token: TOKEN });
    expect((await get("/api/market/published")).body.items[0].latestVersion).toBe("1.0.0");
  });

  test("an unreachable market leaves local badges and says stale", async () => {
    await publishOnce();
    fake.override["GET /v1/me/agents"] = () => { throw new TypeError("offline"); };
    const r = await get("/api/market/published");
    expect(r.body).toMatchObject({ stale: true, items: [{ state: "published", latestVersion: null }] });
  });
});
