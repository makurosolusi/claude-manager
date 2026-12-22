import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ConnEntry, ConnList } from "../src/claude/connections.types.ts";
import { DEFAULT_TIER_MODELS } from "../src/config/config.tiers.ts";
import { latestTierIds, readCatalog } from "../src/models/models.catalog.ts";
import { FORCE_MIN_GAP_MS, latestByTier, refreshCatalog, REFRESH_INTERVAL_MS } from "../src/models/models.refresh.ts";

// A fake Anthropic API and OpenRouter whose lists the test changes between runs.
let anthropic: string[] = [];
let openrouter: string[] = [];
let down = false;
let calls = 0;
const server = Bun.serve({
  port: 0,
  fetch(req) {
    calls++;
    const url = new URL(req.url);
    if (down) return new Response("down", { status: 503 });
    if (url.pathname === "/v1/models") return Response.json({ data: anthropic.map((id) => ({ type: "model", id, display_name: id, created_at: "2026-12-01T00:00:00Z" })), has_more: false });
    if (url.pathname === "/openrouter") return Response.json({ data: openrouter.map((id) => ({ id: `anthropic/${id}`, name: id, created: 1765324800, pricing: {} })) });
    return new Response("no", { status: 404 });
  },
});
const base = `http://127.0.0.1:${server.port}`;
const entry: ConnEntry = { id: "e1", name: "Key", kind: "token", baseUrl: base, token: "sk-ant-api-test", tokenSetAt: "2026-12-01T00:00:00Z" };
const port = { list: (): ConnList => ({ version: 2, mode: "auto", setAt: "", source: "ui", entries: [entry] }) };
const deps = { openRouterUrl: `${base}/openrouter`, claudeCodeCosts: () => null };
const T0 = Date.parse("2026-12-22T00:00:00Z");

const dirs: string[] = [];
const saved = { home: process.env.CLAUDE_MANAGER_HOME, cc: process.env.CLAUDE_CONFIG_DIR };
beforeEach(() => {
  const d = mkdtempSync(join(tmpdir(), "models-refresh-"));
  dirs.push(d);
  process.env.CLAUDE_MANAGER_HOME = d;
  process.env.CLAUDE_CONFIG_DIR = join(d, "cc"); // no Claude Code cost cache: latestTierIds must not read the real one
  anthropic = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"];
  openrouter = ["claude-opus-5.5"];
  down = false;
  calls = 0;
});
afterAll(() => {
  server.stop(true);
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  for (const [key, value] of [["CLAUDE_MANAGER_HOME", saved.home], ["CLAUDE_CONFIG_DIR", saved.cc]] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe("refreshCatalog", () => {
  test("first run only seeds: nothing new", async () => {
    const r = await refreshCatalog(port, T0, { deps });
    expect(r.ran).toBe(true);
    expect(r.added).toEqual([]);
    const cat = readCatalog()!;
    expect(cat.models.map((m) => m.id).sort()).toEqual(["claude-haiku-5-5", "claude-opus-5-5", "claude-sonnet-5-5"]);
    expect(cat.models.every((m) => m.first_seen === null)).toBe(true);
    expect(cat.sources).toEqual([{ name: "anthropic", ok: true }, { name: "openrouter", ok: true }, { name: "claude-code", ok: false }]);
  });

  test("a new confirmed model is added and moves the latest; the tier list follows", async () => {
    await refreshCatalog(port, T0, { deps });
    anthropic = [...anthropic, "claude-opus-5-6", "claude-sonnet-5-6"];
    const r = await refreshCatalog(port, T0 + REFRESH_INTERVAL_MS, { deps });
    expect(r.added.map((m) => m.id).sort()).toEqual(["claude-opus-5-6", "claude-sonnet-5-6"]);
    expect(r.added[0]!.first_seen).toBe(new Date(T0 + REFRESH_INTERVAL_MS).toISOString());
    expect(r.latestChanged.sort()).toEqual(["think", "work"]);
    expect(latestByTier(latestTierIds(T0 + REFRESH_INTERVAL_MS))).toEqual({ think: "claude-opus-5-6", work: "claude-sonnet-5-6", basic: "claude-haiku-5-5" });
  });

  test("an OpenRouter-only model is announced but does not move the latest", async () => {
    await refreshCatalog(port, T0, { deps });
    openrouter = [...openrouter, "claude-opus-5.6"];
    const r = await refreshCatalog(port, T0 + REFRESH_INTERVAL_MS, { deps });
    expect(r.added.map((m) => m.id)).toEqual(["claude-opus-5-6"]);
    expect(r.latestChanged).toEqual([]);
    expect(latestTierIds(T0 + REFRESH_INTERVAL_MS).opus).toBe("claude-opus-5-5");
  });

  test("not due yet is skipped; force runs at most once per minute", async () => {
    await refreshCatalog(port, T0, { deps });
    const n = calls;
    expect((await refreshCatalog(port, T0 + REFRESH_INTERVAL_MS - 1, { deps })).ran).toBe(false);
    expect((await refreshCatalog(port, T0 + FORCE_MIN_GAP_MS - 1, { deps, force: true })).ran).toBe(false);
    expect(calls).toBe(n);
    expect((await refreshCatalog(port, T0 + FORCE_MIN_GAP_MS, { deps, force: true })).ran).toBe(true);
  });

  test("every source down: models kept, no downgrade, status stale later", async () => {
    anthropic = [...anthropic, "claude-opus-5-6"];
    await refreshCatalog(port, T0, { deps });
    down = true;
    const r = await refreshCatalog(port, T0 + REFRESH_INTERVAL_MS, { deps });
    expect(r.latestChanged).toEqual([]);
    const cat = readCatalog()!;
    expect(cat.models.some((m) => m.id === "claude-opus-5-6")).toBe(true);
    expect(cat.ok_at).toBe(new Date(T0).toISOString());
    expect(latestTierIds(T0 + 40 * 86_400_000).opus).toBe("claude-opus-5-6");
  });

  test("no catalog and no sources: the built-in table is the fallback", async () => {
    down = true;
    await refreshCatalog(port, T0, { deps });
    expect(latestTierIds(T0)).toEqual({ opus: DEFAULT_TIER_MODELS.think, sonnet: DEFAULT_TIER_MODELS.work, haiku: DEFAULT_TIER_MODELS.basic });
  });
});
