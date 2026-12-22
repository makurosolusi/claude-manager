import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { openDb } from "../src/db/db.schema.ts";
import { configEtag } from "../src/config/config.apply.ts";
import { configPath, DEFAULT_TIER_MODELS } from "../src/config/config.store.ts";
import { catalogRates, DEFAULT_PRICING, type Pricing, type Rates } from "../src/ingest/pricing.service.ts";
import { modelFamily, type ModelCatalog, type ModelInfo } from "../src/models/models.catalog.ts";
import { buildTiers, loadTiersConfig, TIER_DAYS, type TiersConfig } from "../src/tiers/tiers.catalog.ts";
import { useTempHome } from "./test.home.ts";

// test-only fixtures: synthetic rows, never real logs.
useTempHome();
const NOW = new Date("2026-11-28T00:00:00.000Z");
const rate = (input: number, output: number, extra: Partial<Rates> = {}): Rates => ({
  inputTokens: input, outputTokens: output, promptCacheWriteTokens: 0, promptCacheWrite1hTokens: 0, promptCacheReadTokens: 0, webSearchRequests: 0, ...extra,
});
const PRICING: Pricing = { version: "t", table: { "claude-opus-5-5": rate(4, 20), "claude-sonnet-5-5": rate(2, 10), "claude-old": rate(1, 5), "claude-haiku-5-5": rate(0.1, 0.5) } };
const CONFIG: TiersConfig = { tiers: { ...DEFAULT_TIER_MODELS }, etag: "none" };

let db: Database;
let n = 0;
beforeEach(() => {
  db = openDb();
  db.run("INSERT INTO sessions (id) VALUES ('s1')");
});
afterEach(() => db.close());

function req(model: string, o: { ts?: string; input?: number; output?: number; cost?: number | null } = {}) {
  db.run(
    `INSERT INTO requests (message_id, session_id, ts, model, input, cache_5m, cache_1h, cache_read, output, thinking, web_search, cost_usd, pricing_version, is_sidechain)
     VALUES (?, 's1', ?, ?, ?, 0, 0, 0, ?, 0, 0, ?, 'v', 0)`,
    [`m${n++}`, o.ts ?? "2026-11-20T00:00:00.000Z", model, o.input ?? 1_000_000, o.output ?? 100_000, o.cost === undefined ? 6 : o.cost],
  );
}

describe("buildTiers", () => {
  test("models are the deduped union of pricing, usage and config; synthetic dropped", () => {
    req("claude-opus-5-5-20261101[1m]");
    req("<synthetic>");
    req("claude-seen-only");
    const cfg: TiersConfig = { ...CONFIG, tiers: { ...CONFIG.tiers, basic: "my-pinned:model" } };
    const ids = buildTiers(cfg, db, PRICING, NOW).models.map((m) => m.id);
    expect(ids).toEqual([...new Set(ids)].sort());
    expect(ids).toEqual(expect.arrayContaining(["claude-opus-5-5", "claude-old", "claude-seen-only", "my-pinned:model", "claude-sonnet-5-5"]));
    expect(ids).not.toContain("<synthetic>");
    const byId = Object.fromEntries(buildTiers(cfg, db, PRICING, NOW).models.map((m) => [m.id, m]));
    expect(byId["claude-opus-5-5"]).toMatchObject({ input_usd: 4, output_usd: 20, in_pricing: true, requests_30d: 1 });
    expect(byId["claude-seen-only"]).toMatchObject({ input_usd: null, in_pricing: false, requests_30d: 1 });
  });

  test("counts cover only the served model and the 30-day window", () => {
    req("claude-opus-5-5");
    req("claude-opus-5-5-20261101[1m]", { cost: null });
    req("claude-sonnet-5-5");
    req("claude-opus-5-5", { ts: "2026-10-01T00:00:00.000Z" });
    const res = buildTiers(CONFIG, db, PRICING, NOW);
    expect(res.days).toBe(TIER_DAYS);
    const think = res.tiers.find((t) => t.tier === "think")!;
    expect(think).toMatchObject({ alias: "opus", env: "ANTHROPIC_DEFAULT_OPUS_MODEL", requests_30d: 2, cost_30d: 6, unpriced_30d: 1 });
    expect(res.tiers.find((t) => t.tier === "work")!.requests_30d).toBe(1);
    expect(res.tiers.find((t) => t.tier === "basic")!.requests_30d).toBe(0);
  });

  test("estimate for the current model matches cost_30d; other models re-price the same tokens", () => {
    req("claude-opus-5-5", { cost: 6 });
    req("claude-opus-5-5", { cost: 6 });
    const think = buildTiers(CONFIG, db, PRICING, NOW).tiers.find((t) => t.tier === "think")!;
    // 2 requests x (1M in x $4 + 0.1M out x $20) = $12
    expect(think.estimate_30d["claude-opus-5-5"]).toBeCloseTo(12, 9);
    expect(think.cost_30d).toBe(12);
    expect(think.estimate_30d["claude-old"]).toBeCloseTo(2 * (1 + 0.5), 9);
    expect(think.estimate_30d["claude-sonnet-5-5"]).toBeCloseTo(2 * (2 + 1), 9);
  });

  test("an option without rates estimates null; long-prompt rates apply per option threshold", () => {
    const pricing: Pricing = { version: "t", table: { ...PRICING.table, "claude-long": rate(1, 1, { longPrompt: { abovePromptTokens: 500_000, inputTokens: 3, outputTokens: 1 } as Rates["longPrompt"] }) } };
    req("claude-opus-5-5");
    req("claude-ghost-model");
    const think = buildTiers(CONFIG, db, pricing, NOW).tiers.find((t) => t.tier === "think")!;
    expect(think.estimate_30d["claude-ghost-model"]).toBeNull();
    // 1M prompt tokens > 500k threshold: input at 3, output at 1 -> 3 + 0.1
    expect(think.estimate_30d["claude-long"]).toBeCloseTo(3.1, 9);
  });

  test("etag comes from the config the tiers were read from", async () => {
    expect(buildTiers(CONFIG, db, PRICING, NOW).etag).toBe("none");
    expect((await loadTiersConfig()).etag).toBe("none");
    const text = JSON.stringify({ tiers: { think: "claude-opus-9" } });
    await Bun.write(configPath(), text);
    const read = await loadTiersConfig();
    expect(read.etag).toBe(configEtag(text));
    expect(read.tiers).toEqual({ ...DEFAULT_TIER_MODELS, think: "claude-opus-9" });
    expect(buildTiers(read, db, PRICING, NOW).etag).toBe(configEtag(text));
  });

  test("options take the live catalog: catalog-only id with a null price, non-Claude ids dropped, retired hidden unless current", () => {
    const info = (id: string, more: Partial<ModelInfo> = {}): ModelInfo => ({
      id, family: modelFamily(id), display_name: null, created_at: null, lifecycle: "active", sources: ["anthropic"], first_seen: null, ...more,
    });
    const catalog: ModelCatalog = {
      version: 1, checked_at: NOW.toISOString(), ok_at: NOW.toISOString(), sources: [{ name: "anthropic", ok: true }], resolved: {},
      models: [
        info("claude-opus-5-6", { display_name: "Claude Opus 5.6", created_at: "2026-11-20T00:00:00Z", first_seen: "2026-11-25T00:00:00Z" }),
        info("gpt-5.5", { sources: ["openai"] }),
        info("claude-opus-4-1", { lifecycle: "retired" }),
        info("claude-sonnet-4-0", { lifecycle: "retired" }),
      ],
    };
    const cfg: TiersConfig = { tiers: { ...CONFIG.tiers, work: "claude-sonnet-4-0" }, tiersAuto: { think: "claude-opus-5-5" }, etag: "none" };
    const res = buildTiers(cfg, db, PRICING, NOW, { catalog, latest: { opus: "claude-opus-5-6", sonnet: "claude-sonnet-5-5", haiku: "claude-haiku-5-5" } });
    const byId = Object.fromEntries(res.models.map((m) => [m.id, m]));
    expect(byId["claude-opus-5-6"]).toEqual({
      id: "claude-opus-5-6", input_usd: null, output_usd: null, in_pricing: false, requests_30d: 0,
      display_name: "Claude Opus 5.6", created_at: "2026-11-20T00:00:00Z", is_new: true, lifecycle: "active", sources: ["anthropic"],
    });
    expect(byId["claude-old"]).toMatchObject({ display_name: null, is_new: false, lifecycle: "active", sources: [] });
    expect(byId["gpt-5.5"]).toBeUndefined();
    expect(byId["claude-opus-4-1"]).toBeUndefined();
    expect(byId["claude-sonnet-4-0"]).toMatchObject({ lifecycle: "retired" });
    expect(res.tiers.map((t) => [t.tier, t.follows_latest, t.latest])).toEqual([
      ["think", true, "claude-opus-5-6"], ["work", false, "claude-sonnet-5-5"], ["basic", false, "claude-haiku-5-5"],
    ]);
    expect(res.catalog).toEqual({ state: "live", checked_at: NOW.toISOString(), sources: [{ name: "anthropic", ok: true }] });
    expect(buildTiers(CONFIG, db, PRICING, NOW, { catalog: null, latest: { opus: "a", sonnet: "b", haiku: "c" } }).catalog.state).toBe("fallback");
  });

  test("loadTiersConfig reports which tiers are auto", async () => {
    expect((await loadTiersConfig()).tiersAuto).toEqual({ ...DEFAULT_TIER_MODELS });
    await Bun.write(configPath(), JSON.stringify({ tiers: { think: "claude-opus-9" } }));
    expect((await loadTiersConfig()).tiersAuto).toEqual({ work: DEFAULT_TIER_MODELS.work, basic: DEFAULT_TIER_MODELS.basic });
  });

  test("catalog list prices are a pricing layer with derived cache rates; non-Claude ids skipped", () => {
    const cat: ModelCatalog = {
      version: 1, checked_at: null, ok_at: null, sources: [], resolved: {},
      models: [
        { id: "claude-opus-5-6", family: "opus", display_name: null, created_at: null, lifecycle: "active", sources: ["openrouter"], first_seen: null, price: { in: 4, out: 20 } },
        { id: "claude-haiku-5-5", family: "haiku", display_name: null, created_at: null, lifecycle: "active", sources: ["openrouter"], first_seen: null, price: { in: 0.2, out: 1 } },
        { id: "gpt-5.5", family: "other", display_name: null, created_at: null, lifecycle: "active", sources: ["openai"], first_seen: null, price: { in: 1, out: 2 } },
        { id: "claude-sonnet-5-6", family: "sonnet", display_name: null, created_at: null, lifecycle: "active", sources: ["anthropic"], first_seen: null },
      ],
    };
    const t = catalogRates(cat);
    expect(Object.keys(t).sort()).toEqual(["claude-haiku-5-5", "claude-opus-5-6"]);
    expect(t["claude-opus-5-6"]).toMatchObject({ inputTokens: 4, outputTokens: 20, promptCacheWriteTokens: 5, promptCacheWrite1hTokens: 8, promptCacheReadTokens: 0.4 });
    expect(t["claude-haiku-5-5"]!.inputTokens).toBe(0.2);
    expect(t["claude-haiku-5-5"]!.longPrompt).toEqual(DEFAULT_PRICING["claude-haiku-5-5"]!.longPrompt);
    expect(catalogRates(null)).toEqual({});
  });

  test("a broken config.json is a server error", async () => {
    await Bun.write(configPath(), "{nope");
    await expect(loadTiersConfig()).rejects.toThrow("config.json is not valid JSON");
  });
});
