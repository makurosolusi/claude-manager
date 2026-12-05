import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { AgentDetail, AgentRow } from "../src/server/agents.types.ts";
import type { DivisionView } from "../src/server/divisions.types.ts";
import { AgentCard } from "../src/web/components/agent.card.tsx";
import { DivisionChecklist, membership } from "../src/web/components/agent.division.dialog.tsx";
import { AgentMenu } from "../src/web/components/agent.menu.tsx";
import { rosterText, undoOf } from "../src/web/components/agent.ops.tsx";
import { AgentDetailTabs, AgentDivisionsPanel } from "../src/web/components/agent.overview.panels.tsx";
import { DangerPanel, SourcePanel } from "../src/web/components/agent.source.panel.tsx";
import { AgentsBulkBar } from "../src/web/components/agents.bulk.bar.tsx";
import { isTableLayout } from "../src/web/components/agents.list.tsx";
import { ConfirmDialog } from "../src/web/components/confirm.dialog.tsx";
import { hiddenTabs } from "../src/web/pages/agent-detail.page.tsx";
import {
  copyName, detailTab, hasUpdate, LAYOUT_KEY, loadLayout, marketByName, needsTypedConfirm, removeKind, rosterPlan, runAgents, saveLayout, sourceBadge, sourceKey, type AgentsCtx,
} from "../src/web/lib/agents.facets.ts";
import { AGENTS_SPEC } from "../src/web/lib/agents.table.ts";
import { parseTableQuery } from "../src/web/lib/table.query.ts";
import { recordOps } from "./web.agents.fixture.ts";

const usage = { requests: 0, cost_usd: 0, unpriced: 0, last_ts: null, rerouted_pct: null };
const installed: AgentRow["scopes"] = [{ scope: "user", path: "/u/a.md", state: "installed" }];
const mk = (o: Partial<AgentRow> & { name: string }): AgentRow => ({
  default_changed: false, kind: "custom", source: null, status: "enabled", description: "Does things", color: null, tier: "work", pin: null, alias: "sonnet", model_id: null,
  tools: null, disallowed_tools: null, scopes: installed, main_agent: false, usage, customized: [], ...o,
});
const SHA = "ab".repeat(32); // test-only
const coder = mk({ name: "coder", kind: "preset", usage: { ...usage, requests: 9, last_ts: "2026-12-01T00:00:00Z" } });
const writer = mk({ name: "writer", kind: "preset", status: "disabled" });
const mine = mk({ name: "ui-copy" });
const auditor = mk({ name: "pentester", hired_from: { source: "market", ref: "m.example/acme-sec/pentester", version: "1.4.0", sha256: SHA, hired_at: "2026-11-20T00:00:00Z" } });
const linted = mk({ name: "acme-lint", hired_from: { source: "plugin", ref: "acme:lint", hired_at: "2026-11-20T00:00:00Z" }, upstream_changed: true });
const explore = mk({ name: "Explore", kind: "external", source: "builtin", tier: null });
const plugin = mk({ name: "acme:lint", kind: "external", source: "plugin", tier: null, origin: { plugin: "acme", path: "/p/lint.md" } });
const team = [coder, writer, mine, auditor, linted];
const market = marketByName([{ name: "pentester", id: "acme-sec/pentester", market: null, version: "1.4.0", latest: "2.0.0", update: true, revoked: null, edited: true, disabled: false }]);
const div = (id: string, roster: string[], implicit = false): DivisionView => ({
  id, name: id[0]!.toUpperCase() + id.slice(1), purpose: "", manager: "manager", agent: `${id}-manager`, implicit, roster, rules: "", scope: "", labels: {}, template: null, icon: null, color: null, scope_missing: false, warning: null, projects: [], pack: null,
});
const divisions = [div("default", ["coder", "ui-copy"], true), div("frontend", ["coder", "ui-copy"]), div("security", ["pentester", "coder"])];
const ctx: AgentsCtx = { market, divisions };
const html = (n: React.ReactElement) => renderToStaticMarkup(n);
const run = (q: string, table = false) => runAgents(team, parseTableQuery(new URLSearchParams(q), AGENTS_SPEC), ctx, table);

describe("source", () => {
  test("every row has one source and a badge that names version and author or plugin", () => {
    expect([...team, explore, plugin].map(sourceKey)).toEqual(["preset", "preset", "yours", "market", "plugin", "builtin", "external"]);
    expect([coder, mine, auditor, linted, explore, plugin].map(sourceBadge)).toEqual(["Preset", "Yours", "Market v1.4.0 by acme-sec", "Plugin acme", "Built-in", "Plugin: acme"]);
  });
  test("has update: a market update or a changed upstream", () => {
    expect(team.map((r) => hasUpdate(r, market))).toEqual([false, false, false, true, true]);
  });
});

describe("facets and sort", () => {
  test("source, status and has-update filter; counts ignore their own facet", () => {
    expect(run("source=preset").filtered.map((r) => r.name)).toEqual(["coder", "writer"]);
    expect(run("status=disabled").filtered.map((r) => r.name)).toEqual(["writer"]);
    expect(run("update=yes").filtered.map((r) => r.name)).toEqual(["acme-lint", "pentester"]);
    expect(run("source=preset").counts.source!.get("market")).toBe(1);
  });
  test("division is many-valued: an agent in two divisions matches either; Default is a value like any other", () => {
    expect(run("division=security").filtered.map((r) => r.name)).toEqual(["coder", "pentester"]);
    expect(run("division=frontend&division=security").filtered.map((r) => r.name)).toEqual(["coder", "pentester", "ui-copy"]);
    expect([...run("").counts.division!]).toEqual([["default", 2], ["frontend", 2], ["security", 2]]);
    expect(run("division=default").filtered.map((r) => r.name)).toEqual(["coder", "ui-copy"]);
    expect(run("source=preset").counts.division!.get("security")).toBe(1);
  });
  test("sort by recent use puts used agents first; search still applies", () => {
    expect(run("sort=last&dir=desc").filtered[0]!.name).toBe("coder");
    expect(run("q=pent").filtered.map((r) => r.name)).toEqual(["pentester"]);
  });
});

describe("layout persistence", () => {
  const store = new Map<string, string>();
  const g = globalThis as { localStorage?: unknown };
  afterEach(() => { delete g.localStorage; store.clear(); });
  test("the saved choice applies unless the URL says otherwise", () => {
    expect(isTableLayout(new URLSearchParams(""), "list")).toBe(true);
    expect(isTableLayout(new URLSearchParams("layout=cards"), "list")).toBe(false);
    expect(isTableLayout(new URLSearchParams(""), "grid")).toBe(false);
  });
  test("save and load round-trip; blocked storage falls back to Grid", () => {
    g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) };
    expect(loadLayout()).toBe("grid");
    saveLayout("list");
    expect(store.get(LAYOUT_KEY)).toBe("list");
    expect(loadLayout()).toBe("list");
    g.localStorage = { getItem: () => { throw new Error("blocked"); } };
    expect(loadLayout()).toBe("grid");
  });
});

describe("card and its menu", () => {
  const menu = (row: AgentRow, write = true) => html(<AgentMenu row={row} write={write} ops={recordOps().ops} market={market} />);
  test("a preset offers open, edit, division, duplicate and disable, never remove", () => {
    const m = menu(coder);
    for (const s of ["Open", "?edit=1", "Add to division…", "Duplicate", "Disable"]) expect(m).toContain(s);
    expect(m).not.toContain("Remove…");
    expect(menu(writer)).toContain("Enable");
  });
  test("a market copy offers its update and Fire; a plugin copy offers Take upstream and Remove", () => {
    const m = menu(auditor);
    expect(m).toContain("Update to v2.0.0");
    expect(m).toContain("#/market?agent=acme-sec%2Fpentester");
    expect(m).toContain("Fire…");
    const p = menu(linted);
    expect(p).toContain("Take upstream…");
    expect(p).toContain("tab=source");
    expect(p).toContain("Remove…");
  });
  test("a built-in can join a division but not be edited or copied; read-only shows only links", () => {
    const b = menu(explore);
    expect(b).toContain("Add to division…");
    for (const s of ["Duplicate", "?edit=1", "Remove…"]) expect(b).not.toContain(s);
    const ro = menu(coder, false);
    for (const s of ["Duplicate", "Disable", "Add to division…"]) expect(ro).not.toContain(s);
    expect(ro).toContain("Open");
  });
  test("the card links as a whole, shows division chips, update/edited badges and the select box", () => {
    const out = html(<AgentCard row={auditor} write ops={recordOps().ops} market={market} divisions={[{ id: "security", name: "Security" }]} selected onSelect={() => {}} />);
    expect(out).toContain("after:absolute after:inset-0");
    expect(out).toContain('href="#/divisions/security"');
    for (const s of ["Update v2.0.0", "Edited by you", "Market v1.4.0 by acme-sec", 'aria-label="Select pentester"', "data-selected"]) expect(out).toContain(s);
    expect(out).not.toMatch(/<a [^>]*>(?:(?!<\/a>).)*<(button|input)/);
  });
});

describe("add to division", () => {
  test("membership is all, none or some; untouched mixed rows stay as they are", () => {
    expect(membership(divisions[1]!, ["coder", "ui-copy"])).toBe("all");
    expect(membership(divisions[2]!, ["coder", "ui-copy"])).toBe("some");
    expect(rosterPlan(["coder", "ui-copy"], divisions, new Map())).toEqual([]);
  });
  test("ticking assigns the missing ones, unticking unassigns; Default changes like any division", () => {
    const plan = rosterPlan(["coder", "ui-copy"], divisions, new Map([["security", true], ["frontend", false]]));
    expect(plan).toEqual([{ id: "frontend", assign: [], unassign: ["coder", "ui-copy"] }, { id: "security", assign: ["ui-copy"], unassign: [] }]);
    expect(rosterPlan(["coder"], divisions, new Map([["default", false]]))).toEqual([{ id: "default", assign: [], unassign: ["coder"] }]);
    expect(undoOf(plan)).toEqual([{ id: "frontend", assign: ["coder", "ui-copy"], unassign: [] }, { id: "security", assign: [], unassign: ["ui-copy"] }]);
    expect(rosterText(plan, divisions)).toBe("Added ui-copy to Security · Removed 2 agents from Frontend.");
  });
  test("the checklist lists every division, Default first, with its size and ticks full membership", () => {
    const out = html(<DivisionChecklist divisions={[divisions[1]!, divisions[2]!, divisions[0]!]} names={["coder"]} want={new Map()} onToggle={() => {}} />);
    expect(out.indexOf(">Default<")).toBeGreaterThan(-1);
    expect(out.indexOf(">Default<")).toBeLessThan(out.indexOf(">Frontend<"));
    expect(out.match(/checked=""/g)).toHaveLength(3);
    expect(out).toContain("2 agents");
    expect(out).not.toContain("every enabled agent");
    expect(html(<DivisionChecklist divisions={[]} names={["coder"]} want={new Map()} onToggle={() => {}} />)).toContain("Create a division");
  });
  test("the overview panel lists divisions with a remove button that unassigns with Undo", () => {
    const { ops } = recordOps();
    const out = html(<AgentDivisionsPanel agent={{ ...coder, etag: "e" } as AgentDetail} divisions={divisions} write ops={ops} />);
    expect(out).toContain('aria-label="Remove coder from Security"');
    expect(out).toContain("Add to division…");
  });
});

describe("bulk and remove", () => {
  test("the bulk bar appears with a selection and offers division, disable and remove", () => {
    const { ops } = recordOps();
    expect(html(<AgentsBulkBar rows={[]} shown={team} ops={ops} onSelect={() => {}} />)).toBe("");
    const out = html(<AgentsBulkBar rows={[coder, mine]} shown={team} ops={ops} onSelect={() => {}} />);
    for (const s of ["2 agents selected", "Select all 5", "Add to division…", "Disable…", "Remove…"]) expect(out).toContain(s);
  });
  test("what remove does and when the name must be typed", () => {
    expect([coder, mine, auditor, linted, explore].map(removeKind)).toEqual([null, "delete", "fire", "delete", null]);
    expect([mine, auditor, linted].map(needsTypedConfirm)).toEqual([false, true, true]);
    expect(copyName("coder", new Set(["coder", "coder-copy"]))).toBe("coder-copy-2");
  });
  test("a typed confirm starts locked and names the text to type", () => {
    const out = html(<ConfirmDialog open title="Fire pentester?" body="x" confirmLabel="Fire" typed="pentester" onConfirm={() => {}} onCancel={() => {}} />);
    expect(out).toContain('aria-label="Type pentester to confirm"');
    expect(out).toMatch(/<button[^>]*disabled=""[^>]*>Fire<\/button>/);
    expect(html(<ConfirmDialog open title="t" body="x" confirmLabel="Go" onConfirm={() => {}} onCancel={() => {}} />)).not.toContain("to confirm");
  });
  test("the danger zone fires market copies, removes yours and turns presets off", () => {
    const { ops } = recordOps();
    const d = (r: AgentRow) => html(<DangerPanel agent={{ ...r, etag: "e" } as AgentDetail} write ops={ops} />);
    expect(d(auditor)).toContain("Fire agent…");
    expect(d(linted)).toContain("type its name");
    expect(d(coder)).toContain("Disable");
    expect(d(coder)).not.toContain("Remove agent");
    expect(d(explore)).toContain("belongs to someone else");
  });
});

describe("agent page tabs and source", () => {
  test("the tab lives in the URL; unknown falls back to Overview; the open tab is marked", () => {
    expect(["", "tab=source", "tab=nope"].map((q) => detailTab(new URLSearchParams(q)))).toEqual(["overview", "source", "overview"]);
    const out = html(<AgentDetailTabs name="coder" tab="source" hide={[]} />);
    expect(out).toMatch(/aria-current="page"[^>]*>Source</);
    expect(out).toContain('href="#/agents/coder?tab=danger"');
    expect(hiddenTabs({ ...explore, prompt: null })).toEqual(["prompt"]);
  });
  test("a market copy shows version, full sha256, upstream state and the market link", () => {
    const out = html(<SourcePanel agent={{ ...auditor, etag: "e" } as AgentDetail} market={market} />);
    for (const s of ["m.example/acme-sec/pentester", "v1.4.0", SHA, "v2.0.0 is available", "Update to v2.0.0", "Changed after hiring"]) expect(out).toContain(s);
  });
  test("a plugin copy shows its ref and that the upstream changed", () => {
    const out = html(<SourcePanel agent={{ ...linted, etag: "e" } as AgentDetail} market={new Map()} />);
    for (const s of ["Plugin agent", "acme:lint", "Changed since you hired it"]) expect(out).toContain(s);
  });
});
