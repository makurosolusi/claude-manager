import { afterEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CAPABILITIES } from "../src/policy/policy.presets.ts";
import type { Capability } from "../src/policy/policy.types.ts";
import type { AgentRow } from "../src/server/agents.types.ts";
import type { PolicyResponse, PolicyRow } from "../src/server/policy.types.ts";
import { AgentStateLine, AGENT_STATE_NOTE } from "../src/web/components/agent.permissions.tsx";
import { AgentNameCell } from "../src/web/components/agent.name.cell.tsx";
import { OutsideAccess } from "../src/web/components/agent.outside.tsx";
import { ExtraNote, PolicyMatrix } from "../src/web/components/policy.matrix.tsx";
import { OUTSIDE_EMPTY, outsideError, outsideLine, outsideView, parseGlobs, saveOutside, type OutsideView } from "../src/web/lib/agent.outside.ts";
import { ApiWriteError, resetSession } from "../src/web/lib/api.write.ts";
import { PRIVACY_HIDDEN } from "../src/web/lib/privacy.ts";

// test-only fixtures: synthetic rows and globs, no real paths.
const GLOBS = ["~/notes/**", "~/docs/readme.md"];
const row = (name: string, kind: PolicyRow["kind"], globs?: string[]): PolicyRow => ({
  row: name, kind,
  cells: Object.fromEntries(CAPABILITIES.map((c: Capability) => [c, { decision: "default", source: "preset" }])) as PolicyRow["cells"],
  ...(globs ? { extraPaths: { globs, source: "override" as const } } : {}),
});
const policy = (rows: PolicyRow[], status: PolicyResponse["status"] = "enforced") =>
  ({ status, reasons: [], config: null, rows, settings_path: null, hook_command: null, hook_source: "binary", can_apply: true, installed_scopes: [], warnings: [], audit_summary: [], sleep: null, etag: "e1" }) as unknown as PolicyResponse;
const agent = { name: "steward", kind: "preset" } as Pick<AgentRow, "name" | "kind">;
const off: OutsideView = { row: "steward", on: false, count: 0, globs: [], stored: null, applied: true, notApplied: null };
const on: OutsideView = { ...off, on: true, count: GLOBS.length, globs: GLOBS, stored: GLOBS };
const full = (view: OutsideView, o: Partial<Parameters<typeof OutsideAccess>[0]> = {}) =>
  renderToStaticMarkup(createElement(OutsideAccess, { view, etag: "e1", canWrite: true, canApply: true, privacy: false, onChanged: () => {}, ...o }));
/** The card without its (closed) confirm dialog, whose confirm button repeats the trigger's label. */
const card = (view: OutsideView, o: Partial<Parameters<typeof OutsideAccess>[0]> = {}) => full(view, o).replace(/<dialog[\s\S]*<\/dialog>/, "");

describe("outsideView", () => {
  test("off: a policy row without globs", () => {
    const v = outsideView(policy([row("steward", "preset"), row("unknown", "unknown")]), agent)!;
    expect(v).toMatchObject({ row: "steward", on: false, globs: [], applied: true, notApplied: null });
    expect(outsideLine(v.count)).toBe("Off");
  });
  test("on: counts the places", () => {
    const v = outsideView(policy([row("steward", "preset", GLOBS)]), agent)!;
    expect(v.on).toBe(true);
    expect(outsideLine(v.count)).toBe("On: 2 places");
    expect(outsideLine(1)).toBe("On: 1 place");
  });
  test("not applied when the policy is not enforced, and it says why", () => {
    const v = outsideView(policy([row("steward", "preset", GLOBS)], "disabled"), agent)!;
    expect(v.applied).toBe(false);
    expect(v.notApplied).toBe("Not applied: the policy is off, so workers ask for every tool.");
  });
  test("no setting for externals, unlisted roles or before the policy loads", () => {
    const rows = [row("coder", "preset"), row("unknown", "unknown", GLOBS)];
    expect(outsideView(policy(rows), { name: "steward", kind: "preset" })).toBeUndefined();
    expect(outsideView(policy(rows), { name: "coder", kind: "external" })).toBeUndefined();
    expect(outsideView(undefined, agent)).toBeUndefined();
  });
});

describe("OutsideAccess card", () => {
  test("off: line, and a button that opens a confirm whose list starts empty", () => {
    expect(card(off)).toContain("Outside the project: </span><span class=\"font-medium\">Off</span>");
    expect(card(off)).toContain(">Allow outside access</button>");
    expect(card(off)).not.toContain("Turn off outside access");
    const out = full(off);
    expect(out).toMatch(/<textarea[^>]*><\/textarea>/);
    expect(out).toContain("without asking its manager");
    expect(out).toContain("Allow steward outside the project?");
  });
  test("on: count, globs under a disclosure, and Turn off", () => {
    const out = full(on);
    expect(out).toContain(">On: 2 places</span>");
    expect(out).toContain("<details");
    expect(out).toContain("<code class=\"font-mono break-all\">~/notes/**</code>");
    expect(out).toContain(">Turn off outside access</button>");
    expect(card(on)).not.toContain(">Allow outside access</button>");
    expect(out).not.toMatch(/<textarea[^>]*>[^<]/);
  });
  test("read-only: the line stays, no controls", () => {
    const out = card(on, { canWrite: false });
    expect(out).toContain("On: 2 places");
    expect(out).not.toContain("Turn off outside access");
    expect(card(off, { canWrite: false })).not.toContain(">Allow outside access</button>");
  });
  test("not applied: the server's reason is shown", () => {
    const out = card({ ...on, applied: false, notApplied: "Not applied: the policy is drift, so workers ask for every tool." });
    expect(out).toContain("Not applied: the policy is drift");
  });
  test("source run: controls stay but are disabled with the reason", () => {
    const out = card(on, { canApply: false });
    expect(out).toMatch(/<button[^>]*disabled=""[^>]*title="Unavailable: this dashboard runs from source[^"]*"[^>]*>Turn off outside access/);
  });
  test("privacy mode: count shown, paths and the On control hidden", () => {
    const out = card(on, { privacy: true });
    expect(out).toContain("On: 2 places");
    expect(out).toContain(PRIVACY_HIDDEN);
    expect(out).not.toContain("~/notes");
    expect(out).toContain(">Turn off outside access</button>");
    expect(card(off, { privacy: true })).not.toContain(">Allow outside access</button>");
  });
});

describe("agent state wording", () => {
  test("Agent: Enabled / Disabled, with a note that it is not a permission", () => {
    expect(renderToStaticMarkup(createElement(AgentStateLine, { status: "enabled" }))).toContain(">Enabled</span>");
    const out = renderToStaticMarkup(createElement(AgentStateLine, { status: "disabled" }));
    expect(out).toContain("Agent: </span>");
    expect(out).toContain(">Disabled</span>");
    expect(out).toContain(AGENT_STATE_NOTE);
  });
});

describe("agents list badge", () => {
  const r = { name: "steward", kind: "preset", source: null, status: "enabled", scopes: [], main_agent: false } as unknown as AgentRow;
  const cell = (outside?: OutsideView) => renderToStaticMarkup(createElement(AgentNameCell, { row: r, showMain: false, outside }));
  test("shown only where it is on", () => {
    expect(cell(on)).toContain("Outside access");
    expect(cell(on)).toContain("On: 2 places");
    expect(cell(off)).not.toContain("Outside access");
    expect(cell(undefined)).not.toContain("Outside access");
  });
  test("carries no path", () => expect(cell(on)).not.toContain("~/notes"));
});

describe("policy matrix note", () => {
  const html = (rows: PolicyRow[]) => renderToStaticMarkup(createElement(PolicyMatrix, { policy: policy(rows), editable: true, onChanged: () => {}, onFailure: () => {} }));
  test("steward says off when it has no paths; other rows stay quiet", () => {
    const out = html([row("coder", "preset"), row("steward", "preset")]);
    expect(out.match(/Outside the project: off/g)).toHaveLength(2); // desktop table + phone list, steward only
    expect(html([row("coder", "preset")])).not.toContain("Outside the project: off");
  });
  test("steward with paths: no off note; the first render hides the paths until privacy is known to be off", () => {
    const out = html([row("steward", "preset", GLOBS)]);
    expect(out).not.toContain("Outside the project: off");
    expect(out).toContain(PRIVACY_HIDDEN);
    expect(out).not.toContain("~/notes");
    const shown = (hidden: boolean) => renderToStaticMarkup(createElement(ExtraNote, { r: row("steward", "preset", GLOBS), hidden }));
    expect(shown(false)).toContain("~/notes/**, ~/docs/readme.md");
    expect(shown(true)).not.toContain("~/notes");
  });
});

describe("writes", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; resetSession(); });
  test("the client sends what it is given (null, [] or a list) with If-Match", async () => {
    const calls: { url: string; method: string; body: unknown; ifMatch: string | null }[] = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (url === "/api/session") return Response.json({ write: true, token: "t" });
      calls.push({ url, method: init!.method!, body: JSON.parse(String(init!.body)), ifMatch: new Headers(init!.headers).get("If-Match") });
      return Response.json({ etag: `e${calls.length + 1}` });
    }) as unknown as typeof fetch;
    expect(await saveOutside("steward", null, "e1")).toEqual({ etag: "e2" });
    await saveOutside("steward", GLOBS, "e2");
    expect(calls.map((c) => [c.url, c.method, c.body, c.ifMatch])).toEqual([
      ["/api/policy/rows/steward", "PATCH", { extraPaths: null }, "e1"],
      ["/api/policy/rows/steward", "PATCH", { extraPaths: GLOBS }, "e2"],
    ]);
  });
  test("parseGlobs trims, drops blanks and repeats; empty input is how On is refused", () => {
    expect(parseGlobs("  ~/a/**\n\n~/b\n~/a/**  \n")).toEqual(["~/a/**", "~/b"]);
    expect(parseGlobs(" \n ")).toEqual([]);
    expect(OUTSIDE_EMPTY).toContain("Add at least one path");
  });
  test("errors say what failed, why and the fix", () => {
    expect(outsideError(new ApiWriteError("PATCH", "/x", 400, "steward.extraPaths: \"x\" must start with ~/, / or **/."))).toBe(
      "Could not change outside access. steward.extraPaths: \"x\" must start with ~/, / or **/. Check the paths, then try again.");
    expect(outsideError(new ApiWriteError("PATCH", "/x", 412, "etag mismatch"))).toContain("Reload the page, then try again.");
  });
});
