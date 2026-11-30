import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "../src/cli.ts";
import { checkPolicy } from "../src/commands/doctor.policy.ts";
import { loadConfig } from "../src/config/config.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import { policyHandlers } from "../src/host/host.policy.ts";
import { loadManifest, skippedPresets } from "../src/install/install.manifest.ts";
import { install } from "../src/install/install.service.ts";
import { resolveTarget } from "../src/install/install.target.ts";
import { applyPolicy, previewPolicy, sleepOn } from "../src/policy/policy.apply.ts";
import { effectivePolicy } from "../src/policy/policy.effective.ts";
import { policySnapshotPath } from "../src/policy/policy.paths.ts";
import { previewRequest, staleChanges } from "../src/policy/policy.request.review.ts";
import { applyPreset, assertCell, cellValue, migratePolicy, setCell, setExtraPaths, setOverrides } from "../src/policy/policy.service.ts";
import { suggest } from "../src/policy/policy.suggest.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import type { PolicyPreview, PolicyResponse } from "../src/server/policy.types.ts";
import { useTempHome } from "./test.home.ts";

// The owner has an agent file called releaser.md, so install skips the preset and it has no policy row.
const ctx = useTempHome();
const SKIP = ["releaser"];
const BASE = "http://127.0.0.1:5757";
const TOKEN = "t".repeat(64); // test-only token
let db: Database;
let out = "";
const send = async (method: string, path: string, body?: unknown, etag = "") =>
  (await handleRequest(new Request(BASE + path, { method, headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json", "if-match": etag }, ...(body ? { body: JSON.stringify(body) } : {}) }), db, 5757, undefined, { readOnly: false, token: TOKEN }))!;
const get = async () => (await (await send("GET", "/api/policy")).json()) as PolicyResponse;

beforeEach(async () => {
  db = openDb();
  out = "";
  const agents = join(ctx.claude, "agents");
  mkdirSync(agents, { recursive: true });
  writeFileSync(join(agents, "releaser.md"), "my own releaser");
  await install(resolveTarget("user"), await loadConfig());
  await applyPolicy((c) => applyPreset(c, "balanced", "user"));
});
afterEach(() => db.close());

describe("no drift for an owner with their own releaser.md", () => {
  test("API: enforced, without a releaser row", async () => {
    const p = await get();
    expect([p.status, p.reasons]).toEqual(["enforced", []]);
    expect(p.rows.map((r) => r.row)).not.toContain("releaser");
  });

  test("doctor check: the snapshot is current", async () => {
    const checks = await checkPolicy(await loadConfig(), await loadManifest(), { cwd: ctx.home, managed: [] });
    expect(checks.filter((c) => c.ok === false)).toEqual([]);
    expect(checks.map((c) => c.label)).toContain("policy snapshot is current");
  });

  test("doctor command: prints no stale snapshot", async () => {
    const log = spyOn(console, "log").mockImplementation((s: string) => void (out += `${s}\n`));
    try { await run(["doctor"]); } finally { log.mockRestore(); }
    expect(out).toContain("policy snapshot is current");
    expect(out).not.toContain("snapshot is stale");
  });

  test("apply and preview: the plan's rows are the snapshot's", async () => {
    const { plan } = await applyPolicy((c) => c);
    const preview = await previewPolicy(await loadConfig());
    const snap = JSON.parse(readFileSync(policySnapshotPath(), "utf8"));
    for (const p of [plan, preview]) expect(p.rows.map((r) => r.row)).toEqual(Object.keys(snap.matrix));
    expect(Object.keys(snap.matrix)).not.toContain("releaser");
  });

  test("sleep on: not refused with 409", async () => {
    const dir = join(ctx.home, "repo");
    mkdirSync(join(dir, ".git"), { recursive: true });
    const { config } = await sleepOn({ projectDir: realpathSync(dir) }, { managed: [] });
    expect(config.policy!.sleep).toBeDefined();
  });
});

describe("a skipped row is refused clearly", () => {
  const WHY = "your own agent file has that name";
  const config = async () => loadConfig();

  test("service: cells, overrides and paths; a custom role of that name still has its row", async () => {
    const c = await config();
    expect(() => assertCell(c, "releaser", "push", SKIP)).toThrow(WHY);
    expect(() => setCell(c, "releaser", "push", "allow", SKIP)).toThrow(WHY);
    expect(() => setExtraPaths(c, "releaser", ["~/a/**"], SKIP)).toThrow(WHY);
    expect(() => setOverrides(c, { releaser: { push: "allow" } }, SKIP)).toThrow(WHY);
    expect(() => setCell(c, "ghost", "push", "allow", SKIP)).toThrow("unknown policy row");
    expect(cellValue(c, "releaser", "push", SKIP)).toBeUndefined();
    const custom = { ...c, customRoles: { releaser: { tier: "basic" as const, description: "mine" } } };
    expect(setCell(custom, "releaser", "push", "allow", SKIP).policy!.overrides.releaser).toEqual({ push: "allow" });
  });

  test("stored cells of a skipped row sent back unchanged are kept, and stay without a row", async () => {
    const c = setCell(await config(), "releaser", "push", "allow");
    const { overrides } = c.policy!;
    const next = setOverrides({ ...c, policy: { ...c.policy!, overrides: {} } }, overrides, SKIP, overrides);
    expect(next.policy!.overrides).toEqual(overrides);
    expect(effectivePolicy(next, SKIP).map((r) => r.row)).not.toContain("releaser");
    expect(() => setOverrides(c, { releaser: { push: "allow", shell: "allow" } }, SKIP, overrides)).toThrow(WHY);
  });

  test("CLI: policy set and set-paths", async () => {
    await expect(run(["policy", "set", "releaser", "push", "allow"])).rejects.toThrow(WHY);
    await expect(run(["policy", "set-paths", "releaser", "~/a/**"])).rejects.toThrow(WHY);
  });

  test("API: PATCH and PUT answer 409 and write nothing", async () => {
    const { etag, config: before } = await get();
    for (const body of [{ push: "allow" }, { extraPaths: ["~/a/**"] }]) {
      const res = await send("PATCH", "/api/policy/rows/releaser", body, etag);
      expect([res.status, await res.text()]).toEqual([409, expect.stringContaining(WHY)]);
    }
    const input = { preset: "balanced", scope: "user", overrides: { releaser: { push: "allow" } } };
    expect((await send("POST", "/api/policy/preview", input)).status).toBe(409);
    const ok = (await (await send("POST", "/api/policy/preview", { ...input, overrides: {} })).json()) as PolicyPreview;
    expect(ok.rows.map((r) => r.row)).not.toContain("releaser");
    expect((await get()).config).toEqual(before);
  });

  test("policy requests and suggestions", async () => {
    const changes = [{ row: "releaser", capability: "push" as const, decision: "allow" as const, before: "ask" as const }];
    const noop = () => {};
    const h = policyHandlers({ loadConfig, send: async () => {}, onEvent: noop, notify: noop });
    const file = async () => h["policy.request"]!({ managerId: "m1", changes, reason: "release" } as never, {} as never);
    await expect(file()).rejects.toThrow(WHY);
    const c = await config();
    expect(staleChanges(c, { changes }, SKIP)).toEqual(changes);
    await expect(previewRequest(c, { changes }, SKIP)).rejects.toThrow(WHY);
    const counts = [{ role: "releaser", cap: "push", denied: 9, asked: 0, recent: 0, lastAt: new Date().toISOString() }];
    expect(suggest(counts, c, [], new Date(), undefined, SKIP)).toEqual([]);
    expect(suggest(counts, c, [], new Date())).toHaveLength(1);
  });

  test("the v1 migration adds no override on it", async () => {
    const c = await config();
    const v1 = { ...c, policy: { ...c.policy!, protectRecursiveDelete: false } as never };
    const { overrides } = migratePolicy(v1, new Date(), skippedPresets(await loadManifest())).config.policy!;
    expect(Object.keys(overrides)).toContain("coder");
    expect(Object.keys(overrides)).not.toContain("releaser");
  });
});
