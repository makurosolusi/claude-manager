import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { loadConfigSync, configPath } from "../src/config/config.store.ts";
import { liveMeta } from "../src/server/dashboard.meta.ts";
import type { SyncMeta } from "../src/server/dashboard.types.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const state: SyncMeta = { synced_at: null, changed_at: null, error: null, warnings: [], interval_ms: 1 };
const save = (data: unknown) => {
  Bun.spawnSync(["mkdir", "-p", ctx.app]);
  writeFileSync(configPath(), typeof data === "string" ? data : JSON.stringify(data));
};

describe("liveMeta", () => {
  test("meta.roles reflects a config change without a restart", () => {
    const meta = liveMeta(state);
    expect(meta().roles.some((r) => r.name === "qa-extra")).toBe(false);
    save({ customRoles: { "qa-extra": { tier: "basic", description: "x" } }, tiers: { think: "claude-opus-x" } });
    const next = meta();
    expect(next.roles.find((r) => r.name === "qa-extra")).toEqual({ name: "qa-extra", tier: "basic", source: "custom" });
    expect(next.tiers.think).toBe("claude-opus-x");
  });

  test("a malformed config keeps the last good roles", () => {
    save({ customRoles: { "qa-extra": { tier: "basic", description: "x" } } });
    const meta = liveMeta(state);
    save("{ not json");
    const next = meta();
    expect(next.roles.some((r) => r.name === "qa-extra")).toBe(true);
    expect(next.error).toStartWith("config.json is not valid JSON: ");
    expect(next.error).toEndWith(" — fix it or run claude-manager doctor");
    expect(() => loadConfigSync()).toThrow("config.json is not valid JSON");
  });

  test("the config error comes first and the sync error is appended, and a fixed config clears the message", () => {
    save({ customRoles: {} });
    const s: SyncMeta = { ...state, error: "boom" };
    const meta = liveMeta(s);
    save("{ not json");
    const both = meta().error!;
    expect(both).toStartWith("config.json is not valid JSON");
    expect(both).toEndWith("; sync also failed: boom");
    s.error = null;
    expect(meta().error).toContain("config.json is not valid JSON");
    save({ customRoles: {} });
    expect(meta().error).toBeNull();
  });

  test("the interface's language follows ownerLanguage, read again on every call", () => {
    const meta = liveMeta(state);
    expect(meta().lang).toBe("en");
    save({ ownerLanguage: "id" });
    expect(meta().lang).toBe("id");
    save({ ownerLanguage: "ja" });
    expect(meta().lang).toBe("en");
    save({ ownerLanguage: "id" });
    save({});
    expect(meta().lang).toBe("en"); // "Automatic": no language set
  });

  test("sync state is spread live", () => {
    const s = { ...state };
    const meta = liveMeta(s);
    s.error = "boom";
    expect(meta().error).toBe("boom");
  });
});

test("meta carries server-measured ages of the last sync and of the running step", () => {
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
  const m = liveMeta({ ...state, synced_at: ago(30_000), busy: { step: "engine", since: ago(12_000) } })();
  expect(m.synced_age_ms).toBeGreaterThanOrEqual(30_000);
  expect(m.synced_age_ms).toBeLessThan(31_000);
  expect(m.busy?.age_ms).toBeGreaterThanOrEqual(12_000);
  expect(liveMeta(state)().synced_age_ms).toBeUndefined();
});
