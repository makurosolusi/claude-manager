import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { run } from "../src/cli.ts";
import { configPath, loadConfig } from "../src/config/config.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import { addMarketEntry } from "../src/market/market.config.ts";
import { makeMarketModule } from "../src/server/market.api.ts";
import { type FakeMarket, fakeMarket, pinned } from "./market.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const TOKEN = "t".repeat(64); // test-only token
let db: Database;
let fake: FakeMarket;
let handle: ReturnType<typeof makeMarketModule>;

const get = async (path: string) => {
  const res = (await handle.read(db, new URL(`http://127.0.0.1${path}`)))!;
  return { status: res.status, body: (await res.json()) as any };
};
async function post(path: string, body: unknown, etag?: string | null) {
  const tag = etag === undefined ? ((await get("/api/market/markets")).body.etag as string) : etag;
  const req = new Request(`http://127.0.0.1:5757${path}`, {
    method: "POST", headers: { origin: "http://127.0.0.1:5757", "x-cm-token": TOKEN, "content-type": "application/json", ...(tag === null ? {} : { "if-match": tag }) },
    body: JSON.stringify(body),
  });
  const res = await handle.write(req, db, path, { readOnly: false, token: TOKEN }, 5757);
  return { status: res.status, body: (await res.json()) as any };
}

beforeEach(async () => {
  db = openDb();
  fake = fakeMarket();
  handle = makeMarketModule({ fetchFn: fake.fetchFn, now: () => new Date("2026-08-01T12:00:00Z") });
  const log = console.log;
  console.log = () => {};
  try { await run(["install"]); } finally { console.log = log; }
  await addMarketEntry(pinned());
});
afterEach(() => db.close());

describe("division packs API", () => {
  test("lists packs and shows a pack with per-member installed marks", async () => {
    const list = await get("/api/market/packs");
    expect(list.body.items.map((p: any) => [p.id, p.installed])).toEqual([["acme/review-team", null], ["evil/forged-pack", null]]);
    expect((await post("/api/market/hire", { id: "acme/test-writer" })).status).toBe(201);
    const detail = await get("/api/market/packs/acme/review-team");
    expect(detail.body.members.map((m: any) => [m.id, m.localName, m.installed?.version ?? null])).toEqual([["acme/code-reviewer", "code-reviewer", null], ["acme/test-writer", "test-writer", "1.2.0"]]);
  });

  test("hire needs If-Match (428); a dry run answers the plan and writes nothing", async () => {
    const before = await Bun.file(configPath()).text();
    expect((await post("/api/market/hire-division", { id: "acme/review-team" }, null)).status).toBe(428);
    const dry = await post("/api/market/hire-division", { id: "acme/review-team", dryRun: true }, null);
    expect(dry.status).toBe(200);
    expect(dry.body.preview).toMatchObject({ divisionId: "review-team", pack: { version: "1.0.0", name: "Review Team" } });
    expect(dry.body.preview.members.map((m: any) => [m.name, m.action])).toEqual([["code-reviewer", "hire"], ["test-writer", "hire"]]);
    expect(await Bun.file(configPath()).text()).toBe(before);
  });

  test("hire then remove with fireHired round-trips the config", async () => {
    const hired = await post("/api/market/hire-division", { id: "acme/review-team" });
    expect(hired).toMatchObject({ status: 201, body: { divisionId: "review-team", hired: ["code-reviewer", "test-writer"], reused: [] } });
    expect((await loadConfig()).divisions!.list[0]!.pack!.hired).toHaveLength(2);
    expect((await post("/api/market/remove-division", { divisionId: "review-team", fireHired: true }, null)).status).toBe(428);
    const removed = await post("/api/market/remove-division", { divisionId: "review-team", fireHired: true });
    expect(removed.body).toMatchObject({ divisionId: "review-team", fired: ["code-reviewer", "test-writer"], kept: [] });
    const c = await loadConfig();
    expect(c.divisions?.list).toEqual([]); // only Default's stored team is left
    expect(c.customRoles["test-writer"]).toBeUndefined();
  });

  test("a taken division id is a 409 over HTTP, dry run included", async () => {
    await post("/api/market/hire-division", { id: "acme/review-team" });
    const res = await post("/api/market/hire-division", { id: "acme/review-team", divisionId: "review-team", dryRun: true }, null);
    expect(res.status).toBe(409);
    expect(res.body.error).toContain('try "review-team-2"');
  });

  test("a market without /v1/packs answers a clear 404", async () => {
    for (const k of ["GET /v1/packs", "GET /v1/packs/acme/review-team", "GET /v1/packs/acme/review-team/versions/1.0.0"]) fake.override[k] = new Response("{}", { status: 404 });
    for (const res of [await get("/api/market/packs"), await get("/api/market/packs/acme/review-team"), await post("/api/market/hire-division", { id: "acme/review-team", dryRun: true }, null)]) {
      expect(res.status).toBe(404);
      expect(res.body.error).toContain("This market doesn't offer divisions yet");
    }
  });
});
