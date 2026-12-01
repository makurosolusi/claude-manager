import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PRESET_ROLES } from "../src/roles/roles.presets.ts";
import type { AgentDetail } from "../src/server/agents.types.ts";
import { AgentForm } from "../src/web/components/agent.form.tsx";
import { customizedOf, fromDefaults, fromDetail, resetFields } from "../src/web/lib/agent.form.ts";

const manager = PRESET_ROLES.find((r) => r.name === "manager")!;
const defaults = { description: manager.description, tools: manager.tools!, disallowed_tools: null, color: "purple", prompt: manager.prompt, tier: manager.tier };
const detail = (o: Partial<AgentDetail> = {}): AgentDetail => ({
  default_changed: false, name: "manager", kind: "preset", source: null, status: "enabled", description: defaults.description, color: "purple",
  tier: "think", pin: null, alias: "opus", model_id: "claude-opus-5-5", tools: defaults.tools, disallowed_tools: null,
  scopes: [], main_agent: false, usage: { requests: 0, cost_usd: 0, unpriced: 0, last_ts: null, rerouted_pct: null },
  prompt: defaults.prompt, prompt_source: "default", file_path: null, warnings: [], etag: "e1", customized: [], defaults, ...o,
});
const tiers = { think: "claude-opus-5-5", work: "claude-sonnet-5-5", basic: "claude-haiku-5-5" };
const html = (agent: AgentDetail) => renderToStaticMarkup(createElement(AgentForm, { agent, tiers, knownTools: ["Agent", "Read", "Edit"], etag: "e1", onReload: () => {} }));

describe("form customized state", () => {
  test("defaults have nothing customized; edits and pins are", () => {
    const d = detail();
    const base = fromDefaults(d)!;
    expect(customizedOf(fromDetail(d), base, "preset")).toEqual([]);
    const edited = fromDetail(detail({ description: "Lead", tools: ["Read"], pin: "fable", tier: null }));
    expect(customizedOf(edited, base, "preset")).toEqual(["description", "model", "tools"]);
    expect(customizedOf(resetFields(edited, base, ["tools"]), base, "preset")).toEqual(["description", "model"]);
    expect(customizedOf(resetFields(edited, base), base, "preset")).toEqual([]);
  });

  test("custom roles only mark blocked tools", () => {
    const d = detail({ kind: "custom", name: "ui-ux", description: "x", defaults: { ...defaults, description: "y", disallowed_tools: ["Agent"] }, tools: null, disallowed_tools: [] });
    expect(customizedOf(fromDetail(d), fromDefaults(d)!, "custom")).toEqual(["blocked"]);
  });
});

describe("AgentForm on a preset", () => {
  test("edits description, prompt and tools; no reset UI at the defaults", () => {
    const page = html(detail());
    expect(page).toContain("When to use");
    expect(page).toContain("<textarea");
    expect(page).toContain("Only these");
    expect(page).not.toContain("Reset all to default");
    expect(page).not.toContain(">edited<");
  });

  test("customized fields show the edited dot, a per-field Reset and Reset all", () => {
    const page = html(detail({ description: "Lead", tools: ["Read"], customized: ["description", "tools"] }));
    expect(page).toContain("Reset all to default");
    expect(page).toContain('aria-label="Reset description to default"');
    expect(page).toContain('aria-label="Reset tools to default"');
    expect(page).not.toContain('aria-label="Reset system prompt to default"');
    expect(page.match(/>edited</g)).toHaveLength(2);
  });

  test("a changed effort is marked and resets to the default level", () => {
    const d = detail({ effort: "max", defaults: { ...defaults, effort: "high" } });
    const base = fromDefaults(d)!;
    expect(customizedOf(fromDetail(d), base, "preset")).toEqual(["effort"]);
    expect(resetFields(fromDetail(d), base, ["effort"]).effort).toBe("high");
    expect(html(d)).toContain('aria-label="Reset effort to default"');
  });

  test("blocked tools picker shows in all-tools mode", () => {
    const page = html(detail({ tools: null, disallowed_tools: ["Edit"] }));
    expect(page).toContain("Blocked tools");
    expect(page).toContain('aria-label="Reset blocked tools to default"');
  });
});
