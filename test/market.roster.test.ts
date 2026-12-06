import { describe, expect, test } from "bun:test";
import { loadConfig } from "../src/config/config.store.ts";
import { buildRoster } from "../src/market/market.roster.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();

describe("roster classification", () => {
  test("owner-made bots are packaged, presets bundled, Claude Code built-ins claude-code; hired and unknown are left out", async () => {
    const c = await loadConfig();
    c.customRoles = {
      analyst: { tier: "work", description: "Analyses things. Use when needed.", tools: ["Read"], prompt: "x" },
      hired: { tier: "work", description: "Hired. Use when needed.", tools: ["Read"], prompt: "x", origin: { source: "market", ref: "m/a/h", version: "1.0.0", sha256: "0".repeat(64), upstreamSha256: "0".repeat(64), hiredAt: "2026-01-01T00:00:00Z" } },
    } as typeof c.customRoles;
    const packaged = new Map([["analyst", { id: "ana/analyst", version: "1.1.0" }]]);
    const { roster, unlisted } = buildRoster(c, ["analyst", "architect", "Explore", "hired", "nobody"], packaged, "3.14.0");
    expect(roster).toEqual([
      { name: "analyst", source: "packaged", listingId: "ana/analyst", version: "1.1.0" },
      { name: "architect", source: "bundled", version: "3.14.0" },
      { name: "Explore", source: "claude-code" },
    ]);
    expect(unlisted.map((u) => u.name)).toEqual(["hired", "nobody"]);
  });

  test("a bot not published yet is packaged without a listing id", async () => {
    const { roster } = buildRoster(await loadConfig(), ["analyst"], new Map([["analyst", undefined]]));
    expect(roster).toEqual([{ name: "analyst", source: "packaged" }]);
  });
});
