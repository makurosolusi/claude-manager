import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { applyConfig } from "../src/config/config.apply.ts";
import { configPath, DEFAULT_TIER_MODELS, loadConfig, saveConfig, storedConfig } from "../src/config/config.store.ts";
import { writeCatalog } from "../src/models/models.catalog.ts";
import { setTierModel } from "../src/roles/roles.service.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();

/** A live catalog in the temp HOME: opus 5-6 confirmed by Anthropic, a newer OpenRouter-only sonnet (not confirmed: Q2). */
function writeTestCatalog(): void {
  const now = new Date().toISOString();
  const m = (id: string, sources: ("anthropic" | "openrouter")[]) => ({ id, family: id.split("-")[1] as "opus", display_name: null, created_at: null, lifecycle: "active", sources, first_seen: null });
  writeCatalog({
    version: 1, checked_at: now, ok_at: now, sources: [{ name: "anthropic", ok: true }], resolved: {},
    models: [m("claude-opus-5-5", ["anthropic"]), m("claude-opus-5-6", ["anthropic"]), m("claude-sonnet-5-7", ["openrouter"])],
  });
}
const onDisk = () => JSON.parse(readFileSync(configPath(), "utf8"));

describe("storedConfig", () => {
  test("drops default tiers and an empty tiers object", async () => {
    const c = await loadConfig();
    expect(storedConfig(c).tiers).toBeUndefined();
  });

  test("keeps only tiers that differ from the defaults", async () => {
    const c = await loadConfig();
    const out = storedConfig({ ...c, tiers: { ...DEFAULT_TIER_MODELS, work: "my-model" } });
    expect(out.tiers).toEqual({ work: "my-model" } as never);
  });

  test("is idempotent", async () => {
    const c = await loadConfig();
    const once = storedConfig({ ...c, tiers: { ...DEFAULT_TIER_MODELS, basic: "x" } });
    expect(storedConfig(once)).toEqual(once);
  });

  test("saveConfig and applyConfig write no default tiers, effective config unchanged", async () => {
    const c = await loadConfig();
    await saveConfig(c);
    expect(onDisk().tiers).toBeUndefined();
    await applyConfig((cur) => ({ ...cur, tiers: { ...DEFAULT_TIER_MODELS, think: "custom" } }));
    expect(onDisk().tiers).toEqual({ think: "custom" });
    const loaded = await loadConfig();
    expect(loaded.tiers).toEqual({ ...DEFAULT_TIER_MODELS, think: "custom" });
  });
});

describe("tiers follow the newest model unless pinned", () => {
  test("an unset tier resolves to the newest confirmed model and is auto", async () => {
    writeTestCatalog();
    const c = await loadConfig();
    expect(c.tiers).toEqual({ think: "claude-opus-5-6", work: "claude-sonnet-5-5", basic: "claude-haiku-5-5" });
    expect(c.tiersAuto).toEqual(c.tiers);
  });

  test("a pinned tier stays; a stored past default counts as auto (Q1)", async () => {
    writeTestCatalog();
    await Bun.write(configPath(), JSON.stringify({ tiers: { think: "claude-opus-5-5", work: "claude-sonnet-4-6" } }));
    const c = await loadConfig();
    expect(c.tiers.think).toBe("claude-opus-5-6");
    expect(c.tiers.work).toBe("claude-sonnet-4-6");
    expect(c.tiersAuto).toEqual({ think: "claude-opus-5-6", basic: "claude-haiku-5-5" });
  });

  test("storedConfig never writes an auto value nor tiersAuto", async () => {
    writeTestCatalog();
    await Bun.write(configPath(), JSON.stringify({ tiers: { work: "claude-sonnet-4-6" } }));
    await saveConfig(await loadConfig());
    expect(onDisk().tiers).toEqual({ work: "claude-sonnet-4-6" });
    expect(onDisk().tiersAuto).toBeUndefined();
  });

  test("setTierModel: an id pins, latest unpins", async () => {
    writeTestCatalog();
    const pinned = setTierModel(await loadConfig(), "think", "claude-opus-5-6");
    expect(pinned.tiersAuto?.think).toBeUndefined();
    expect(storedConfig(pinned).tiers).toEqual({ think: "claude-opus-5-6" } as never);
    const auto = setTierModel(pinned, "think", "latest");
    expect(auto.tiers.think).toBe("claude-opus-5-6");
    expect(auto.tiersAuto?.think).toBe("claude-opus-5-6");
    expect(storedConfig(auto).tiers).toBeUndefined();
  });

  test("old auto-saved default becomes auto: a past default with no pin, also with a file that has no tiersPinned", async () => {
    writeTestCatalog();
    await Bun.write(configPath(), JSON.stringify({ tiers: { think: "claude-opus-5-5", work: "claude-sonnet-5-5" }, tiersPinned: ["basic"] }));
    const c = await loadConfig();
    expect(c.tiers.think).toBe("claude-opus-5-6");
    expect(c.tiersAuto?.think).toBe("claude-opus-5-6");
    expect(c.tiersAuto?.work).toBe("claude-sonnet-5-5");
    expect(c.tiersPinned).toBeUndefined(); // a pin without a stored model is dropped
  });

  test("explicit pick of a former default stays pinned, on disk and after a reload", async () => {
    writeTestCatalog();
    await applyConfig((c) => setTierModel(c, "think", "claude-opus-5-5"));
    expect(onDisk()).toMatchObject({ tiers: { think: "claude-opus-5-5" }, tiersPinned: ["think"] });
    const c = await loadConfig();
    expect(c.tiers.think).toBe("claude-opus-5-5");
    expect(c.tiersAuto?.think).toBeUndefined();
    expect(c.tiersPinned).toEqual(["think"]);
  });

  test("latest clears the pin, and the tier follows the newest again", async () => {
    writeTestCatalog();
    await applyConfig((c) => setTierModel(setTierModel(c, "work", "claude-sonnet-5-5"), "think", "claude-opus-5-5"));
    expect(onDisk().tiersPinned).toEqual(["think", "work"]);
    await applyConfig((c) => setTierModel(c, "think", "latest"));
    expect(onDisk().tiers).toEqual({ work: "claude-sonnet-5-5" });
    expect(onDisk().tiersPinned).toEqual(["work"]);
    await applyConfig((c) => setTierModel(c, "work", "latest"));
    expect(onDisk()).not.toHaveProperty("tiers");
    expect(onDisk()).not.toHaveProperty("tiersPinned");
    expect((await loadConfig()).tiers.think).toBe("claude-opus-5-6");
  });
});
