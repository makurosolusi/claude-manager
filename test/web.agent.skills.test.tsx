import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { AgentDetail } from "../src/server/agents.types.ts";
import { SkillFields } from "../src/web/components/agent.form.skills.tsx";
import { emptyForm, fromDetail, isDirty, toInput, toPatch, type FormState } from "../src/web/lib/agent.form.ts";
import { skillChoices } from "../src/web/lib/agent.skills.ts";

const detail = (o: Partial<AgentDetail> = {}): AgentDetail => ({
  default_changed: false, name: "ui-ux", kind: "custom", source: null, status: "enabled", description: "UI work", color: null,
  tier: "work", pin: null, alias: "sonnet", model_id: "m", tools: null, disallowed_tools: null,
  scopes: [], main_agent: false, usage: { requests: 0, cost_usd: 0, unpriced: 0, last_ts: null, rerouted_pct: null },
  prompt: "p", prompt_source: "config", file_path: null, warnings: [], etag: "e1", customized: [], defaults: null, ...o,
});
const form = (o: Partial<FormState> = {}): FormState => ({ ...emptyForm(), name: "ok", description: "d", ...o });
const noop = () => {};

describe("Skills in the form state", () => {
  test("an agent's skills load into the form; none means an empty list", () => {
    expect(fromDetail(detail({ skills: ["lint", "scan"] })).skills).toEqual(["lint", "scan"]);
    expect(fromDetail(detail()).skills).toEqual([]);
    expect(emptyForm().skills).toEqual([]);
  });
  test("create sends skills only when some are picked", () => {
    expect(toInput(form()).skills).toBeUndefined();
    expect(toInput(form({ skills: ["lint"] })).skills).toEqual(["lint"]);
  });
  test("edit patches skills for a custom agent: the new list, or null to clear, and nothing when only the order changed", () => {
    const a = form({ skills: ["lint", "scan"] });
    expect(toPatch(a, form({ skills: ["lint"] }), "custom")).toEqual({ skills: ["lint"] });
    expect(toPatch(a, form({ skills: [] }), "custom")).toEqual({ skills: null });
    expect(toPatch(a, form({ skills: ["scan", "lint"] }), "custom")).toEqual({});
    expect(isDirty(a, form({ skills: ["scan", "lint"] }))).toBe(false);
    expect(isDirty(a, form({ skills: ["lint"] }))).toBe(true);
  });
  test("a preset never sends skills (the server only takes them for custom agents)", () => {
    expect(toPatch(form(), form({ skills: ["lint"] }), "preset")).toEqual({});
  });
});

describe("the Skills field", () => {
  const html = (installed: string[] | null | Error, skills: string[] = []) => renderToStaticMarkup(<SkillFields state={form({ skills })} set={noop} installed={installed} />);

  test("one labelled checkbox per installed skill, the picked ones checked", () => {
    const out = html(["lint", "scan"], ["scan"]);
    expect(out).toContain("<legend");
    expect(out).toContain("Skills");
    expect(out.match(/type="checkbox"/g)).toHaveLength(2);
    expect(out.match(/checked=""/g)).toHaveLength(1);
    expect(out).toMatch(/<label[^>]*>.*?<input[^>]*type="checkbox"[^>]*checked=""[^>]*\/><span[^>]*>scan<\/span>/);
  });
  test("a picked skill that is no longer installed stays listed so it can be unticked", () => {
    const out = html(["lint"], ["gone"]);
    expect(out).toContain("gone");
    expect(out).toContain("not installed");
  });
  test("loading, empty and unreadable lists say so", () => {
    expect(html(null)).toContain("Loading skills…");
    expect(html([])).toContain("No skills are installed");
    const err = html(new Error("dashboard is read-only"), ["lint"]);
    expect(err).toContain("could not be listed (dashboard is read-only)");
    expect(err).toContain("lint");
    expect(err).not.toContain("not installed");
  });
  test("choices: installed first, then the picked-but-missing, flagged only when the list is known", () => {
    expect(skillChoices(["a", "b"], ["b", "z"])).toEqual([{ name: "a", missing: false }, { name: "b", missing: false }, { name: "z", missing: true }]);
    expect(skillChoices(null, ["z"])).toEqual([{ name: "z", missing: false }]);
  });
});
