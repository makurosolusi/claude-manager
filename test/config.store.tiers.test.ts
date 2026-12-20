import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { applyConfig } from "../src/config/config.apply.ts";
import { configPath, DEFAULT_TIER_MODELS, loadConfig, saveConfig, storedConfig } from "../src/config/config.store.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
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
