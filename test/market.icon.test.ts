import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../src/app.paths.ts";
import { openDb } from "../src/db/db.schema.ts";
import { sha256Hex } from "../src/market/contract/contract.signature.ts";
import { addMarketEntry } from "../src/market/market.config.ts";
import { makeMarketModule } from "../src/server/market.api.ts";
import { type FakeMarket, fakeMarket, pinned } from "./market.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]); // test-only
const SHA = sha256Hex(PNG);
const ROUTE = `GET /assets/icons/${SHA}.png`;
let db: Database;
let fake: FakeMarket;
let handle: ReturnType<typeof makeMarketModule>;
const get = (sha = SHA) => handle.read(db, new URL(`http://127.0.0.1/api/market/icon/${sha}?market=Agent%20Market%20(fixture)`))!;
const iconCalls = () => fake.calls.filter((c) => c.key.includes("/assets/icons/")).length;

beforeEach(async () => {
  db = openDb();
  fake = fakeMarket();
  handle = makeMarketModule({ fetchFn: fake.fetchFn });
  await addMarketEntry(pinned());
});
afterEach(() => db.close());

describe("GET /api/market/icon/:sha", () => {
  test("serves a verified PNG with strict headers and caches it on disk", async () => {
    fake.override[ROUTE] = new Response(PNG);
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("cache-control")).toContain("max-age=31536000");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(PNG);
    expect(existsSync(join(appDir(), "market", "icons", `${SHA}.png`))).toBe(true);
    expect(fake.calls[0]!.key).toBe(`GET /assets/icons/${SHA}.png`);
  });

  test("a cache hit does not fetch again", async () => {
    fake.override[ROUTE] = new Response(PNG);
    await get();
    const res = await get();
    expect(res.status).toBe(200);
    expect(iconCalls()).toBe(1);
  });

  test("bytes that do not hash to the requested sha are refused with 502 and not cached", async () => {
    fake.override[ROUTE] = new Response(new Uint8Array([...PNG, 9]));
    const res = await get();
    expect(res.status).toBe(502);
    expect(existsSync(join(appDir(), "market", "icons", `${SHA}.png`))).toBe(false);
  });

  test("a body that is not a PNG is refused with 502 even when its hash matches", async () => {
    const html = new TextEncoder().encode("<script>alert(1)</script>");
    fake.override[`GET /assets/icons/${sha256Hex(html)}.png`] = new Response(html);
    expect((await get(sha256Hex(html))).status).toBe(502);
  });

  test("a malformed sha is a 400 and never reaches the market", async () => {
    expect((await get("not-a-sha")).status).toBe(400);
    expect(iconCalls()).toBe(0);
  });
});
