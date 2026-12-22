import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  catalogPath, catalogStatus, latestInFamily, latestTierIds, mergeSources, readCatalog, resolveLatest, writeCatalog,
  type ModelCatalog, type ModelInfo, type SourceResult,
} from "../src/models/models.catalog.ts";
import { DEFAULT_TIER_MODELS } from "../src/config/config.tiers.ts";
import { LATEST_MODEL, modelVersion } from "../src/roles/model.ids.ts";

const NOW = Date.parse("2026-12-22T00:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();
const DAY = 86_400_000;
const info = (id: string, o: Partial<ModelInfo> = {}): ModelInfo => ({
  id, family: "opus", display_name: null, created_at: null, lifecycle: "active", sources: ["anthropic"], first_seen: null, ...o,
});
const cat = (models: ModelInfo[], o: Partial<ModelCatalog> = {}): ModelCatalog => ({
  version: 1, checked_at: iso(NOW), ok_at: iso(NOW), sources: [{ name: "anthropic", ok: true }], models, resolved: {}, ...o,
});

const dirs: string[] = [];
const saved = { home: process.env.CLAUDE_MANAGER_HOME, cc: process.env.CLAUDE_CONFIG_DIR };
beforeEach(() => {
  const d = mkdtempSync(join(tmpdir(), "models-cat-"));
  dirs.push(d);
  process.env.CLAUDE_MANAGER_HOME = join(d, "app");
  process.env.CLAUDE_CONFIG_DIR = join(d, "cc");
});
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  for (const [key, value] of [["CLAUDE_MANAGER_HOME", saved.home], ["CLAUDE_CONFIG_DIR", saved.cc]] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe("model ids", () => {
  test("LATEST_MODEL sentinel and shared modelVersion", () => {
    expect(LATEST_MODEL).toBe("latest");
    expect(modelVersion("claude-opus-5-6")).toEqual({ family: "opus", major: 5, minor: 6 });
    expect(modelVersion("claude-haiku-4-5-20251001[1m]")).toEqual({ family: "haiku", major: 4, minor: 5 });
    expect(modelVersion("gpt-5.5")).toBeNull();
  });
});

describe("latestInFamily", () => {
  test("5-6 beats 5-5, retired and deprecated are skipped, other families ignored", () => {
    const models = [info("claude-opus-5-5"), info("claude-opus-5-6"), info("claude-opus-6", { lifecycle: "retired" }), info("claude-sonnet-9-9", { family: "sonnet" })];
    expect(latestInFamily(models, "opus")).toBe("claude-opus-5-6");
    expect(latestInFamily([info("claude-opus-5-5"), info("claude-opus-5-6", { lifecycle: "Deprecated" })], "opus")).toBe("claude-opus-5-5");
    expect(latestInFamily(models, "haiku")).toBeNull();
  });

  test("equal versions: later created_at wins, then the shorter id", () => {
    const a = info("claude-haiku-4-5-20251001", { created_at: "2025-10-01T00:00:00Z" });
    const b = info("claude-haiku-4-5", { created_at: "2025-10-02T00:00:00Z" });
    expect(latestInFamily([a, b], "haiku")).toBe("claude-haiku-4-5");
    expect(latestInFamily([info("claude-haiku-4-5-20251001"), info("claude-haiku-4-5")], "haiku")).toBe("claude-haiku-4-5");
  });

  test("confirmed: an OpenRouter-only id is not taken", () => {
    const models = [info("claude-opus-5-5", { sources: ["claude-code"] }), info("claude-opus-5-6", { sources: ["openrouter"] })];
    expect(latestInFamily(models, "opus", { confirmed: true })).toBe("claude-opus-5-5");
    expect(latestInFamily(models, "opus")).toBe("claude-opus-5-6");
  });
});

describe("mergeSources", () => {
  const sm = (id: string, o: object = {}) => ({ id, display_name: null, created_at: null, lifecycle: null, ...o });

  test("joins sources per id with field and price precedence", () => {
    const results: SourceResult[] = [
      { name: "openrouter", models: [sm("claude-opus-5-6", { display_name: "OR name", created_at: "2026-12-01T00:00:00.000Z", price: { in: 5, out: 25 } })] },
      { name: "anthropic", models: [sm("claude-opus-5-6", { display_name: "Claude Opus 5.6", lifecycle: "active" })] },
      { name: "claude-code", models: [sm("claude-opus-5-6", { price: { in: 4, out: 20 } }), sm("claude-sonnet-5-6")] },
    ];
    const out = mergeSources(results, [], iso(NOW), false);
    const opus = out.find((m) => m.id === "claude-opus-5-6")!;
    expect(opus.display_name).toBe("Claude Opus 5.6");
    expect(opus.created_at).toBe("2026-12-01T00:00:00.000Z");
    expect(opus.price).toEqual({ in: 4, out: 20 });
    expect(opus.sources.sort()).toEqual(["anthropic", "claude-code", "openrouter"]);
    expect(opus.first_seen).toBe(iso(NOW));
    const sonnet = out.find((m) => m.id === "claude-sonnet-5-6")!;
    expect(sonnet.family).toBe("sonnet");
    expect(sonnet.price).toBeUndefined();
  });

  test("seeding leaves first_seen null; a known id keeps its first_seen", () => {
    expect(mergeSources([{ name: "anthropic", models: [sm("claude-opus-5-5")] }], [], iso(NOW), true)[0]!.first_seen).toBeNull();
    const prev = [info("claude-opus-5-5", { first_seen: iso(NOW - DAY) })];
    expect(mergeSources([{ name: "anthropic", models: [sm("claude-opus-5-5")] }], prev, iso(NOW), false)[0]!.first_seen).toBe(iso(NOW - DAY));
  });

  test("a model of a failed source stays; one an answering source dropped goes", () => {
    const prev = [info("claude-opus-5-5", { sources: ["openrouter"] }), info("claude-opus-5-4", { sources: ["anthropic"] })];
    const out = mergeSources([{ name: "openrouter", models: null }, { name: "anthropic", models: [] }], prev, iso(NOW), false);
    expect(out.map((m) => m.id)).toEqual(["claude-opus-5-5"]);
  });
});

describe("resolveLatest", () => {
  test("live catalog first, then Claude Code ids, then the built-in table", () => {
    const live = cat([info("claude-opus-5-6"), info("claude-sonnet-5-6", { family: "sonnet" })]);
    expect(resolveLatest(live, ["claude-haiku-9-1"], NOW)).toEqual({ opus: "claude-opus-5-6", sonnet: "claude-sonnet-5-6", haiku: "claude-haiku-9-1" });
    expect(resolveLatest(null, [], NOW)).toEqual({ opus: DEFAULT_TIER_MODELS.think, sonnet: DEFAULT_TIER_MODELS.work, haiku: DEFAULT_TIER_MODELS.basic });
  });

  test("a catalog older than 30 days is not trusted", () => {
    const old = cat([info("claude-opus-9-9")], { ok_at: iso(NOW - 31 * DAY) });
    expect(resolveLatest(old, ["claude-opus-5-6"], NOW).opus).toBe("claude-opus-5-6");
  });

  test("never below the last resolved id (no downgrade on fetch failure)", () => {
    const failed = cat([], { ok_at: null, resolved: { opus: "claude-opus-5-6" } });
    expect(resolveLatest(failed, ["claude-opus-5-5"], NOW).opus).toBe("claude-opus-5-6");
  });
});

describe("catalog file", () => {
  test("write then read round-trips, owner-only; corrupt reads as null", () => {
    expect(readCatalog()).toBeNull();
    const c = cat([info("claude-opus-5-6")], { resolved: { opus: "claude-opus-5-6" } });
    writeCatalog(c);
    expect(readCatalog()).toEqual(c);
    expect(statSync(catalogPath()).mode & 0o777).toBe(0o600);
    writeFileSync(catalogPath(), "{not json");
    expect(readCatalog()).toBeNull();
  });

  test("latestTierIds reads the saved catalog and Claude Code's cost cache", () => {
    const ccDir = process.env.CLAUDE_CONFIG_DIR!;
    mkdirSync(ccDir, { recursive: true });
    writeFileSync(join(ccDir, ".claude.json"), JSON.stringify({ additionalModelCostsCache: { "claude-sonnet-5-6": { inputTokens: 2, outputTokens: 10 } } }));
    writeCatalog(cat([info("claude-opus-5-6")]));
    const ids = latestTierIds(NOW);
    expect(ids.opus).toBe("claude-opus-5-6");
    expect(ids.sonnet).toBe("claude-sonnet-5-6");
    expect(ids.haiku).toBe(DEFAULT_TIER_MODELS.basic);
  });

  test("catalogStatus: fallback, live, stale", () => {
    expect(catalogStatus(null, NOW).state).toBe("fallback");
    expect(catalogStatus(cat([info("claude-opus-5-6")]), NOW).state).toBe("live");
    expect(catalogStatus(cat([info("claude-opus-5-6")], { ok_at: iso(NOW - DAY) }), NOW).state).toBe("stale");
  });
});
