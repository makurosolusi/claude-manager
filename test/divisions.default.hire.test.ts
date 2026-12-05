import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { run } from "../src/cli.ts";
import { applyConfig } from "../src/config/config.apply.ts";
import { loadConfig } from "../src/config/config.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import { addDivision, assignAgents } from "../src/divisions/divisions.service.ts";
import { loadManifest } from "../src/install/install.manifest.ts";
import { addMarketEntry } from "../src/market/market.config.ts";
import { marketHireBuild, planHire } from "../src/market/market.hire.ts";
import { packRemoveBuild } from "../src/market/market.pack.remove.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { AUDITOR, setupPlugin } from "./hire.fixture.ts";
import { fakeMarket, MARKET_URL, pinned } from "./market.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const PORT = 47911; // test-only: handleRequest never binds it
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "t".repeat(64); // test-only
const RW: WriteSession = { readOnly: false, token: TOKEN };
let db: Database;

const quiet = async (argv: string[]) => {
  const log = console.log;
  console.log = () => {};
  try {
    return await run(argv);
  } finally {
    console.log = log;
  }
};
const etag = async () => ((await (await handleRequest(new Request(`${BASE}/api/agents`), db, PORT, undefined, RW))!.json()) as { etag: string }).etag;
async function post(path: string, body: unknown) {
  const headers = { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json", "if-match": await etag() };
  return (await handleRequest(new Request(BASE + path, { method: "POST", headers, body: JSON.stringify(body) }), db, PORT, undefined, RW))!;
}
const agentFile = (name: string) => join(ctx.claude, "agents", `${name}.md`);
const ux = { name: "ux", description: "UX agent", model: { tier: "work" }, tools: ["Read"] };
const rosters = async () => {
  const d = (await loadConfig()).divisions;
  return { default: d?.defaultRoster ?? [], web: d?.list.find((x) => x.id === "web")?.roster ?? [] };
};
const withWeb = () => applyConfig((c) => addDivision(c, { id: "web" }).config);

beforeEach(async () => {
  db = openDb();
  await quiet(["install"]);
});
afterEach(() => db.close());

describe("divisions on create and hire", () => {
  test("POST /api/agents without divisions installs the agent on no team", async () => {
    expect((await post("/api/agents", ux)).status).toBe(201);
    expect(existsSync(agentFile("ux"))).toBe(true);
    expect((await rosters()).default).not.toContain("ux");
    expect((await rosters()).default).toContain("coder");
  });

  test("POST /api/agents with divisions puts it on each in the same write", async () => {
    await withWeb();
    expect((await post("/api/agents", { ...ux, divisions: ["default", "web"] })).status).toBe(201);
    expect(await rosters()).toMatchObject({ default: expect.arrayContaining(["ux"]), web: ["ux"] });
  });

  test("an unknown division is a 404 and nothing is created", async () => {
    const res = await post("/api/agents", { ...ux, divisions: ["nope"] });
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: string }).error).toContain('unknown division "nope"');
    expect((await loadConfig()).customRoles.ux).toBeUndefined();
    expect(existsSync(agentFile("ux"))).toBe(false);
  });

  test("hire API: divisions are applied atomically; an unknown id hires nothing", async () => {
    setupPlugin(ctx.claude, "p", { "auditor.md": AUDITOR });
    expect((await post("/api/agents/hire", { ref: "p:auditor", divisions: ["nope"] })).status).toBe(404);
    expect((await loadConfig()).customRoles["p-auditor"]).toBeUndefined();
    expect((await post("/api/agents/hire", { ref: "p:auditor", divisions: ["default"] })).status).toBe(201);
    expect((await rosters()).default).toContain("p-auditor");
  });

  test("hire CLI --divisions; without it the hire joins no team", async () => {
    setupPlugin(ctx.claude, "p", { "auditor.md": AUDITOR, "helper.md": AUDITOR.replace("name: auditor", "name: helper") });
    await withWeb();
    expect(await quiet(["hire", "p:auditor", "--yes", "--divisions", "web"])).toBe(0);
    expect(await quiet(["hire", "p:helper", "--yes"])).toBe(0);
    const r = await rosters();
    expect(r.web).toEqual(["p-auditor"]);
    expect(r.default).not.toContain("p-auditor");
    expect(r.default).not.toContain("p-helper");
    expect((await loadConfig()).customRoles["p-helper"]).toBeDefined();
  });

  test("agents create CLI --divisions", async () => {
    expect(await quiet(["agents", "create", "--name", "ux", "--description", "UX agent", "--divisions", "default"])).toBe(0);
    expect((await rosters()).default).toContain("ux");
  });
});

describe("market hire and pack removal", () => {
  const fake = fakeMarket();
  const deps = () => ({ fetchFn: fake.fetchFn, now: () => new Date("2026-08-01T12:00:00Z") });

  test("market hire onto Default; a pack removal keeps an agent the owner put on Default and fires the rest", async () => {
    await addMarketEntry(pinned());
    const hire = async (id: string, divisions?: string[]) => applyConfig(marketHireBuild(await planHire(pinned(), id, {}, deps()), undefined, divisions).build);
    await hire("acme/test-writer", ["default"]);
    await hire("acme/code-reviewer");
    expect((await rosters()).default).toContain("test-writer");
    expect((await rosters()).default).not.toContain("code-reviewer");
    const pack = { ref: `${new URL(MARKET_URL).host}/acme/web`, version: "1.0.0", hiredAt: "2026-08-01T12:00:00Z", hired: ["test-writer", "code-reviewer"] };
    await applyConfig((c) => addDivision(c, { id: "web", pack }).config);
    const { build: remove, done } = packRemoveBuild("web", true);
    await applyConfig(remove);
    expect(done).toEqual({ fired: ["code-reviewer"], kept: [{ name: "test-writer", why: 'still on the "default" division' }] });
    expect((await loadConfig()).customRoles["code-reviewer"]).toBeUndefined();
    expect((await rosters()).default).toContain("test-writer");
  });

  test("an unknown division on market hire writes nothing", async () => {
    await addMarketEntry(pinned());
    const plan = await planHire(pinned(), "acme/test-writer", {}, deps());
    await expect(applyConfig(marketHireBuild(plan, undefined, ["nope"]).build)).rejects.toThrow('unknown division "nope"');
    expect((await loadConfig()).customRoles["test-writer"]).toBeUndefined();
    expect(Object.keys((await loadManifest()).installs).length).toBeGreaterThan(0);
  });
});

test("assignAgents on default has no ROSTER_MAX", async () => {
  const config = await loadConfig();
  const many = Object.fromEntries(Array.from({ length: 31 }, (_, i) => [`a${i}`, { tier: "work" as const, description: "x", tools: ["Read"] }]));
  const next = assignAgents({ ...config, customRoles: { ...config.customRoles, ...many } }, "default", Object.keys(many)).config;
  expect(next.divisions!.defaultRoster!.length).toBeGreaterThan(31);
});
