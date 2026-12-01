import { describe, expect, test } from "bun:test";
import type { AgentRow } from "../src/server/agents.types.ts";
import { BUILTIN_AGENT_INFO } from "../src/roles/roles.builtins.ts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AgentsHierarchy } from "../src/web/components/agents.hierarchy.tsx";
import { affectedBy, buildHierarchy, pinTier } from "../src/web/lib/agents.hierarchy.ts";

const row = (o: Partial<AgentRow> & { name: string }): AgentRow => ({
  default_changed: false, kind: "preset", source: null, status: "enabled", description: null, color: null, tier: "work", pin: null, alias: "sonnet",
  model_id: "claude-sonnet-5-5", tools: null, disallowed_tools: null, scopes: [], main_agent: false, customized: [],
  usage: { requests: 0, cost_usd: 0, unpriced: 0, last_ts: null, rerouted_pct: null }, ...o,
});
const ext = (name: string, alias: string | null) => row({ name, kind: "external", tier: null, alias, model_id: null });

describe("buildHierarchy", () => {
  test("main detection: none, one, two", () => {
    expect(buildHierarchy([row({ name: "coder" })]).mains).toHaveLength(0);
    expect(buildHierarchy([row({ name: "manager", main_agent: true })]).mains.map((a) => a.name)).toEqual(["manager"]);
    expect(buildHierarchy([row({ name: "a", main_agent: true }), row({ name: "b", main_agent: true })]).mains).toHaveLength(2);
  });
  test("main agent also appears in its tier", () => {
    const h = buildHierarchy([row({ name: "manager", tier: "think", main_agent: true })]);
    expect(h.tiers.think.map((a) => a.name)).toEqual(["manager"]);
  });
  test("pinned and disabled placement; externals are unmanaged", () => {
    const h = buildHierarchy([
      row({ name: "pinned", pin: "claude-opus-5-5" }),
      row({ name: "off", status: "disabled", tier: "basic" }),
      ext("Explore", "opus"),
    ]);
    expect(h.pinned.map((a) => a.name)).toEqual(["pinned"]);
    expect(h.tiers.work).toHaveLength(0);
    expect(h.tiers.basic.map((a) => a.name)).toEqual(["off"]);
    expect(h.unmanaged.map((a) => a.name)).toEqual(["Explore"]);
  });
});

describe("alias pins", () => {
  test("pinTier maps opus/sonnet/haiku to their tier; fable and full ids have none", () => {
    expect([pinTier("opus"), pinTier("sonnet"), pinTier("haiku")]).toEqual(["think", "work", "basic"]);
    expect(pinTier("fable")).toBeNull();
    expect(pinTier("claude-sonnet-5-5")).toBeNull();
    expect(pinTier(null)).toBeNull();
  });
  test("an alias-pinned agent sits on its alias's tier, not in Pinned", () => {
    const h = buildHierarchy([
      row({ name: "reviewer", tier: "think", pin: "sonnet" }),
      row({ name: "full", pin: "claude-opus-5-5" }),
      row({ name: "fab", pin: "fable" }),
    ]);
    expect(h.tiers.work.map((a) => a.name)).toEqual(["reviewer"]);
    expect(h.tiers.think).toHaveLength(0);
    expect(h.pinned.map((a) => a.name)).toEqual(["full", "fab"]);
  });
  test("affectedBy lists alias pins under their alias's tier only, enabled only", () => {
    const items = [row({ name: "reviewer", tier: "think", pin: "sonnet" }), row({ name: "gone", pin: "sonnet", status: "disabled" }), row({ name: "fab", pin: "fable" })];
    const names = (t: "think" | "work" | "basic") => affectedBy(t, items).filter((i) => i.kind === "agent").map((i) => i.label);
    expect(names("work")).toEqual(["reviewer"]);
    expect(names("think")).toEqual([]);
  });
});

describe("affectedBy", () => {
  test("basic includes background tasks and the /model session item", () => {
    const l = affectedBy("basic", []).map((i) => i.label);
    expect(l).toContain("Claude Code background tasks (haiku alias)");
    expect(l).toContain("Any session started with /model haiku or --model haiku");
    expect(l).toContain("web-fetch");
  });
  test("work includes statusline-setup, enabled routed agents and externals; excludes pinned and disabled", () => {
    const l = affectedBy("work", [
      row({ name: "coder" }),
      row({ name: "pinned", pin: "claude-sonnet-5-6" }),
      row({ name: "off", status: "disabled" }),
      ext("custom-ext", "sonnet"),
    ]).map((i) => i.label);
    expect(l).toContain("statusline-setup");
    expect(l).toContain("coder");
    expect(l).toContain("custom-ext");
    expect(l).not.toContain("pinned");
    expect(l).not.toContain("off");
  });
  test("built-ins come from BUILTIN_AGENT_INFO by alias; inherit built-ins never appear", () => {
    for (const [tier, alias] of [["think", "opus"], ["work", "sonnet"], ["basic", "haiku"]] as const) {
      const want = Object.entries(BUILTIN_AGENT_INFO).filter(([, i]) => i.model === alias).map(([n]) => n);
      const got = affectedBy(tier, []).filter((i) => i.kind === "builtin").map((i) => i.label);
      expect(got).toEqual(want);
    }
    expect(affectedBy("think", []).map((i) => i.label)).not.toContain("Explore");
    expect(affectedBy("work", []).map((i) => i.label)).not.toContain("general-purpose");
  });
  test("inherit built-ins routed by cm-smart show as manager-session text under their routed tier only", () => {
    const routed = (t: "think" | "work" | "basic") => affectedBy(t, []).filter((i) => i.kind === "text" && i.label.includes("in manager sessions")).map((i) => i.label.split(" ")[0]);
    expect(routed("basic")).toEqual(["Explore"]);
    expect(routed("work")).toEqual(["general-purpose"]);
    expect(routed("think")).toEqual([]);
  });
  test("the routed tiers match the mod's ROUTED table", async () => {
    const mod = await Bun.file(new URL("../src/mod/register.js", import.meta.url)).text();
    const want = Object.fromEntries(Object.entries(BUILTIN_AGENT_INFO).filter(([, i]) => i.managerRoute).map(([n, i]) => [n, i.managerRoute]));
    const literal = /const ROUTED = (\{[^}]*\})/.exec(mod)?.[1];
    expect(literal).toBeDefined();
    expect(new Function(`return ${literal}`)()).toEqual(want); // test-only: evaluates our own mod's object literal
  });
  test("an external named like a built-in is not listed twice", () => {
    const l = affectedBy("think", [ext("statusline-setup", "opus")]).filter((i) => i.label === "statusline-setup");
    expect(l).toHaveLength(0);
    const w = affectedBy("work", [ext("statusline-setup", "sonnet")]).filter((i) => i.label === "statusline-setup");
    expect(w).toHaveLength(1);
  });
});

describe("AgentsHierarchy faces", () => {
  test("bots show a 40 px face and nickname; a custom agent keeps its name", () => {
    const items = [row({ name: "manager", tier: "think", main_agent: true }), row({ name: "coder", pin: "claude-opus-5-5" }), row({ name: "ui-ux", kind: "custom", status: "disabled" })];
    const html = renderToStaticMarkup(createElement(AgentsHierarchy, { items, tiers: undefined, write: false, onEdit: () => {} }));
    expect(html).toContain('data-avatar="coder"');
    expect(html).toContain('width="40"');
    for (const s of ["Max", "Cody", "ui-ux", "min-h-11"]) expect(html).toContain(s);
  });
});
