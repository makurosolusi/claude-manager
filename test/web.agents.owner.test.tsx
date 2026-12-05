import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { AgentRow } from "../src/server/agents.types.ts";
import { AgentCard } from "../src/web/components/agent.card.tsx";
import { AgentPeek } from "../src/web/components/agent.peek.tsx";
import { cardProps } from "./web.agents.fixture.ts";
import { UpstreamBanner } from "../src/web/components/agent.default.banner.tsx";
import { UsedBy } from "../src/web/components/agent.usedby.tsx";
import { addPreferCoder, AgentsInsight } from "../src/web/components/agents.insight.tsx";
import { AgentsTeamHeader, TeamEmpty } from "../src/web/components/agents.team.header.tsx";
import { AgentsCompare } from "../src/web/components/agents.compare.tsx";
import { isTableLayout } from "../src/web/components/agents.list.tsx";
import { AgentsTabs } from "../src/web/components/agents.tabs.tsx";
import type { Notice } from "../src/web/lib/agent.write.ts";
import { builtinInsight, INSIGHT_MIN_USD, PREFER_CODER_NOTE } from "../src/web/lib/agents.insight.ts";
import type { DivisionView } from "../src/server/divisions.types.ts";
import { agentTab, deleteAnswer, editAnswer, hiredAsMap, hiredLabel, modelText, openTab, ownerLabel, ownerLink, parseCompare, purposeText, statusText, tabTotals, toggleCompare, usesByAgent } from "../src/web/lib/agents.owner.ts";
import { AGENTS_SPEC } from "../src/web/lib/agents.table.ts";
import type { GlobalBrainApi } from "../src/web/lib/brain.global.client.ts";
import { parseTableQuery } from "../src/web/lib/table.query.ts";
import { poolRows, tabRows, teamNames } from "../src/web/lib/agents.owner.ts";

const usage = { requests: 0, cost_usd: 0, unpriced: 0, last_ts: null, rerouted_pct: null };
const mk = (o: Partial<AgentRow> & { name: string }): AgentRow => ({
  default_changed: false, kind: "external", source: null, status: "enabled", description: "Does things", color: null, tier: null, pin: null, alias: null, model_id: null,
  tools: null, disallowed_tools: null, scopes: [], main_agent: false, usage, customized: [], ...o,
});
const installed: AgentRow["scopes"] = [{ scope: "user", path: "/u/a.md", state: "installed" }];
const cost = (cost_usd: number, unpriced = 0) => ({ ...usage, requests: 4, cost_usd, unpriced });
const preset = mk({ name: "coder", kind: "preset", tier: "work", alias: "sonnet", model_id: "claude-sonnet-5-5", scopes: installed, usage: cost(5) });
const custom = mk({ name: "ui-ux", kind: "custom", tier: "work", scopes: installed });
const builtin = mk({ name: "general-purpose", source: "builtin", usage: cost(98) });
const plugin = mk({ name: "acme:lint", source: "plugin", origin: { plugin: "acme", path: "/p/lint.md" } });
const pluginGone = mk({ name: "old:lint", source: "plugin" });
const project = mk({ name: "cart", source: "file", origin: { project: "shop", path: "/w/shop/.claude/agents/cart.md" } });
const own = mk({ name: "mine", source: "file", origin: { path: "/h/.claude/agents/mine.md" } });
const ghost = mk({ name: "ghost", source: "unknown", description: null });
const all = [preset, custom, builtin, plugin, pluginGone, project, own, ghost];
const roster = (manager: string, names: string[]) => ({ manager, roster: names } as Pick<DivisionView, "manager" | "roster">);
// Default holds coder and ui-ux; a division holds the loose file "mine". The manager preset is on a team as Default's manager.
const onTeam = teamNames([roster("manager", ["coder", "ui-ux"]), roster("manager", ["mine"])]);
const tabOf = (r: AgentRow) => agentTab(r, onTeam);

describe("ownership", () => {
  test("every agent has one owner and one tab", () => {
    expect(all.map((r) => [ownerLabel(r), tabOf(r)])).toEqual([
      ["claude-manager", "team"], ["Yours", "team"], ["Claude Code", "available"], ["Plugin: acme", "available"], ["Plugin: old", "available"],
      ["Project: shop", "available"], ["Yours", "team"], ["Owner unknown", "available"],
    ]);
  });
  test("edit and delete answers give the reason", () => {
    expect(all.map((r) => editAnswer(r, true).yes)).toEqual([true, true, false, false, false, false, false, false]);
    expect(all.map((r) => deleteAnswer(r, true).yes)).toEqual([false, true, false, false, false, false, false, false]);
    expect(editAnswer(builtin, true).why).toBe("it is part of Claude Code");
    expect(editAnswer(plugin, true).why).toBe("the plugin acme owns it");
    expect(editAnswer(project, true).why).toBe("it belongs to the repository shop");
    expect(editAnswer(own, true).why).toContain("your own file");
    expect(deleteAnswer(preset, true).why).toBe("it ships with claude-manager. Turn it off instead");
    expect(editAnswer(custom, false)).toEqual({ yes: false, why: "the dashboard is read-only" });
    expect(deleteAnswer(custom, false).yes).toBe(false);
  });
  test("status says why it is off or unknown", () => {
    expect(all.map((r) => statusText(r).word)).toEqual(["Active", "Active", "Active", "Active", "Unknown", "Active", "Active", "Unknown"]);
    expect(statusText({ ...preset, status: "disabled" })).toEqual({ word: "Off", why: "turned off in claude-manager" });
    expect(statusText({ ...builtin, denied: true })).toEqual({ word: "Off", why: "blocked in your Claude Code settings" });
    expect(statusText({ ...preset, scopes: [{ ...installed[0]!, state: "missing" }] }).word).toBe("Off");
  });
  test("purpose and model are always words", () => {
    expect(purposeText(ghost)).toBe("No description from Claude Code");
    expect(purposeText({ ...project, description: null })).toBe("No description in its file");
    expect(modelText(builtin)).toBe("Same model as the session that starts it");
    expect(modelText({ ...builtin, alias: "inherit" })).toBe("Same model as the session that starts it");
    expect(modelText(preset)).toBe("sonnet-5-5, the model of the work tier");
    expect(modelText({ ...preset, pin: "claude-opus-5-5", model_id: "claude-opus-5-5" })).toBe("Always opus-5-5");
    expect(modelText(ghost)).toContain("Not known");
  });
  test("only plugin and project agents link to their owner", () => {
    expect(all.map((r) => ownerLink(r)?.label ?? null)).toEqual([null, null, null, "Open in plugin", "Open in plugin", "Open in project", null, null]);
    expect(ownerLink(plugin)!.href).toBe("#/settings/claude-code?tab=plugins&q=acme");
  });
});

describe("tabs follow the rosters", () => {
  test("the manager preset stays in My team; an agent on no roster is Available", () => {
    const manager = mk({ name: "manager", kind: "preset", scopes: installed });
    const fresh = mk({ name: "fresh", kind: "custom", scopes: installed });
    expect([tabOf(manager), tabOf(fresh), tabOf(preset)]).toEqual(["team", "available", "team"]);
    expect(agentTab(manager, teamNames([]))).toBe("available");
  });
  test("a built-in on a roster is on the team; Default and divisions count alike", () => {
    expect(agentTab(builtin, teamNames([roster("frontend-base", ["general-purpose"])]))).toBe("team");
    expect([...teamNames([roster("manager", ["a"]), roster("lead", ["a", "b"])])]).toEqual(["manager", "a", "lead", "b"]);
  });
});

describe("tab rows and the pool", () => {
  const onBuiltin = teamNames([roster("manager", ["coder", "ui-ux", "general-purpose", "mine"])]);
  test("the manager header and tier lanes keep the pool only: a built-in or loose file on a roster never becomes a worker", () => {
    expect(tabRows(all, "team", onBuiltin, new Map(), false).map((r) => r.name)).toEqual(["coder", "ui-ux", "general-purpose", "mine"]);
    expect(poolRows(all).map((r) => r.name)).toEqual(["coder", "ui-ux"]);
    const idle = mk({ name: "idle", kind: "custom", scopes: installed });
    expect(poolRows([...all, idle]).map((r) => r.name)).toContain("idle");
  });
  test("Available hides hired originals, and external rows unless privacy mode is known off", () => {
    const names = (privacy: boolean | undefined) => tabRows(all, "available", onTeam, new Map([["acme:lint", "acme-lint"]]), privacy).map((r) => r.name);
    expect(names(false)).toEqual(["general-purpose", "old:lint", "cart", "ghost"]);
    const fresh = mk({ name: "fresh", kind: "custom", scopes: installed });
    expect(tabRows([...all, fresh], "available", onTeam, new Map(), true).map((r) => r.name)).toEqual(["fresh"]);
    expect(names(undefined)).toEqual([]);
  });
});

describe("tabs", () => {
  const open = (q: string) => { const p = new URLSearchParams(q); return openTab(p, all, parseTableQuery(p, AGENTS_SPEC), onTeam); };
  test("named tab wins, old filters open the first tab they match", () => {
    expect([open(""), open("tab=plugins"), open("tab=usage&q=coder"), open("tab=nope")]).toEqual(["team", "available", "usage", "team"]);
    expect([open("kind=preset"), open("tier=work"), open("q=general"), open("q=acme"), open("q=zzz"), open("kind=external&q=cart")]).toEqual(["team", "team", "available", "available", "team", "available"]);
  });
  test("totals stay apart", () => {
    const of = (id: string) => tabTotals(all.filter((r) => tabOf(r) === id));
    expect(of("team")).toEqual({ count: 3, requests: 4, cost: 5, unpriced: 0 });
    expect(of("available")).toEqual({ count: 5, requests: 4, cost: 98, unpriced: 0 });
  });
  test("links mark the open tab and keep only range and comparison", () => {
    const html = renderToStaticMarkup(<AgentsTabs tab="available" params={new URLSearchParams("q=x&range=7d&compare=a")} counts={{ team: 3 }} />);
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(html).toContain("#/agents?tab=usage&amp;range=7d&amp;compare=a");
    expect(html).not.toContain("q=x");
    expect(html).toContain("min-h-11");
  });
  test("cards by default, table behind the toggle and for old grouped links", () => {
    expect(["", "layout=table", "group=kind", "group=kind&layout=cards"].map((q) => isTableLayout(new URLSearchParams(q)))).toEqual([false, true, true, false]);
  });
});

describe("compare", () => {
  test("at most three distinct names", () => {
    expect(parseCompare(new URLSearchParams("compare=a,b,a,c,d"))).toEqual(["a", "b", "c"]);
    expect(toggleCompare(["a", "b"], "c")).toEqual(["a", "b", "c"]);
    expect(toggleCompare(["a", "b", "c"], "d")).toEqual(["a", "b", "c"]);
    expect(toggleCompare(["a", "b"], "a")).toEqual(["b"]);
  });
  test("an unknown name says so", () => {
    const html = renderToStaticMarkup(<AgentsCompare names={["coder", "nobody"]} items={all} write usesOf={() => ({ rows: [] })} onRemove={() => {}} onClear={() => {}} />);
    expect(html).toContain("No agent with this name.");
    expect(html).toContain("claude-manager");
  });
});

describe("hired agents in the pool", () => {
  const hired = mk({ name: "acme-lint", kind: "custom", tier: "work", scopes: installed, hired_from: { source: "plugin", ref: "acme:lint", hired_at: "2026-12-01T00:00:00Z" } });
  const hiredFile = mk({ name: "mine-copy", kind: "custom", tier: "work", scopes: installed, hired_from: { source: "file", ref: "/h/.claude/agents/mine.md", hired_at: "2026-12-01T00:00:00Z" } });
  const card = (row: AgentRow, extra: { hiredAs?: string } = {}) => renderToStaticMarkup(<AgentCard {...cardProps(row)} {...extra} />);

  test("a hired copy stays in My team with a Hired from badge; labels follow the source", () => {
    expect(agentTab(hired, new Set(["acme-lint"]))).toBe("team");
    expect(tabOf(hired)).toBe("available");
    expect(hiredLabel(hired)).toBe("Hired from acme");
    expect(hiredLabel(hiredFile)).toBe("Hired from mine");
    expect(hiredLabel(custom)).toBeNull();
    expect(card(hired)).toContain("Plugin acme");
    expect(card(custom)).not.toContain("Plugin acme");
  });
  test("the original shows Hired as, matched by plugin ref or file path", () => {
    const map = hiredAsMap([plugin, own, hired, hiredFile, { ...hired, name: "acme-x", hired_from: { source: "market", ref: "h/a/x", hired_at: "t" } }]);
    expect([...map]).toEqual([["acme:lint", "acme-lint"], ["mine", "mine-copy"]]);
    expect(card(plugin, { hiredAs: "acme-lint" })).toContain("Hired as acme-lint");
  });
  test("upstream changed and source removed get their own badge", () => {
    expect(card({ ...hired, upstream_changed: true })).toContain("Upstream changed");
    const gone = card({ ...hired, upstream_gone: true });
    expect(gone).toContain("Source removed");
    expect(gone).not.toContain("Upstream changed");
    expect(card(hired)).not.toContain("Upstream changed");
  });
  test("the detail banner offers Take upstream and Keep mine, only when writable", () => {
    const banner = (a: Partial<AgentRow>, write: boolean) => renderToStaticMarkup(<UpstreamBanner agent={{ ...hired, etag: "e", ...a }} write={write} onNotice={() => {}} onReload={() => {}} />);
    const changed = banner({ upstream_changed: true }, true);
    for (const s of ["Take upstream", "Keep mine", "acme"]) expect(changed).toContain(s);
    expect(banner({ upstream_changed: true }, false)).not.toContain("Keep mine");
    expect(banner({ upstream_gone: true }, true)).toContain("Your copy keeps working");
    expect(banner({}, true)).toBe("");
    expect(banner({ upstream_changed: true, hired_from: undefined }, true)).toBe("");
  });
});

describe("card", () => {
  const card = (row: AgentRow, write = true, compareFull = false) => renderToStaticMarkup(
    <AgentCard {...cardProps(row)} write={write} compare={{ on: false, full: compareFull, toggle: () => {} }} />);
  const peek = (row: AgentRow, write = true) => renderToStaticMarkup(<AgentPeek open onClose={() => {}} row={row} write={write} divisions={[{ id: "frontend", name: "Frontend" }]} href="#/agents/x" />);
  test("a built-in shows its source on the card; the peek explains it and offers no write action", () => {
    const html = card(builtin);
    expect(html).toContain("Built-in");
    for (const s of ["Disable", "Enable", "Remove…", "?edit=1"]) expect(html).not.toContain(s);
    expect(html).not.toContain("—");
    const p = peek(builtin);
    for (const s of ["it is part of Claude Code", "Same model as the session that starts it", "Open profile", 'href="#/divisions/frontend"']) expect(p).toContain(s);
  });
  test("a preset card: nickname, role, tagline, a quiet state line and change badges; the model lives in the peek", () => {
    const html = card({ ...preset, customized: ["prompt"], default_changed: true });
    for (const s of ["Cody", ">coder<", "Ships the smallest change that works, with tests.", "Edited by you", "New default available", 'aria-label="Peek at Cody"']) expect(html).toContain(s);
    // Active is the normal case, so it is not a badge; the model is not repeated on the card.
    for (const s of [">Active<", "Model", "Used by"]) expect(html).not.toContain(s);
    expect(html).toContain('data-avatar="coder"');
    expect(card({ ...preset, customized: ["prompt"] })).not.toContain("New default available");
    for (const s of ["Good for", "Model", "Last used", "30 days"]) expect(peek(preset)).toContain(s);
  });
  test("a custom agent shows its own name and description, no persona facts", () => {
    const html = card({ ...custom, description: "Reviews UI copy" });
    expect(html).toContain("ui-ux");
    expect(html).toContain("Reviews UI copy");
    expect(html).not.toContain("Good for");
    expect(html).not.toContain("Edited by you");
    expect(html).not.toContain("New default available");
  });
  test("a disabled agent says Off and its face is greyscale", () => {
    const html = card({ ...preset, status: "disabled" });
    expect(html).toContain("Off");
    expect(html).toContain("data-off");
    expect(html).toContain("grayscale");
  });
  test("phone layout: smaller face, 44 px targets, no button inside a link", () => {
    const html = card(preset);
    expect(html).toContain("sm:hidden");
    expect(html).toContain("max-sm:min-h-11");
    expect(html).toContain("max-sm:size-11");
    expect(html).not.toMatch(/<a [^>]*>(?:(?!<\/a>).)*<button/);
  });
  test("actions only where they work", () => {
    expect(card(preset)).toContain("Disable");
    expect(card(preset)).not.toContain("Remove…");
    expect(card(custom)).toContain("Remove…");
    expect(card(plugin)).toContain("Open in plugin");
    expect(card(preset, false)).not.toContain("?edit=1");
  });
  test("a full comparison says why Compare is off", () => {
    expect(card(preset, true, true)).toContain("Three agents are already being compared");
  });
});

describe("used by", () => {
  const u = (session_id: string, agent = "coder") => ({ agent, session_id, title: null, project_cwd: "/w/app", main_agent: "manager", runs: 2, last_ts: "2026-11-29T00:00:00.000Z" });
  test("groups by agent, shows two and counts the rest", () => {
    const rows = usesByAgent([u("s1"), u("s2"), u("x", "writer"), u("s3")]).get("coder")!;
    expect(rows.map((r) => r.session_id)).toEqual(["s1", "s2", "s3"]);
    const html = renderToStaticMarkup(<UsedBy uses={{ rows }} requests={3} />);
    expect(html).toContain("and 1 more session");
    expect(html).toContain('data-bot="manager"'); // the manager by face and nickname, never the raw role
    expect(html).toContain(">Max<");
    expect(html).toContain("Untitled · w/app");
  });
  test("empty states tell unused from cut off, and errors are announced", () => {
    const text = (p: Parameters<typeof UsedBy>[0]) => renderToStaticMarkup(<UsedBy {...p} />);
    expect(text({ uses: { rows: [] }, requests: 0 })).toContain("No session in 30 days.");
    expect(text({ uses: { rows: [], truncated: true }, requests: 4 })).toContain("Not among the 200 newest uses.");
    expect(text({ uses: { error: new Error("x") }, requests: 0 })).toContain('role="alert"');
  });
});

describe("insight", () => {
  const other = (c: number) => mk({ name: "Explore", source: "builtin", usage: cost(c) });
  test("real numbers, share and model, with the one action", () => {
    const i = builtinInsight([preset, builtin, other(2)])!;
    expect(i.text).toStartWith("general-purpose used $98.00 (est.) in 30 days, 98.0% of built-in cost. It runs on the session's model");
    expect(i.preferCoder).toBe(true);
  });
  test("thresholds: minimum cost and half of the tab's cost", () => {
    expect(builtinInsight([])).toBeNull();
    expect(builtinInsight([other(0)])).toBeNull();
    expect(builtinInsight([other(INSIGHT_MIN_USD - 0.01)])).toBeNull();
    expect(builtinInsight([other(INSIGHT_MIN_USD)])).not.toBeNull();
    const third = (n: string) => mk({ name: n, source: "builtin", usage: cost(40) });
    expect(builtinInsight([third("a"), third("b"), third("c")])).toBeNull();
    expect(builtinInsight([mk({ ...plugin, usage: cost(999) })])).toBeNull();
  });
  test("no coder, a coder that is off or another agent on top: no action", () => {
    expect(builtinInsight([builtin])!.preferCoder).toBe(false);
    expect(builtinInsight([builtin, { ...preset, status: "disabled" }])!.preferCoder).toBe(false);
    expect(builtinInsight([other(50), preset])!.preferCoder).toBe(false);
  });
  test("unpriced requests are named", () => {
    expect(builtinInsight([{ ...builtin, usage: cost(98, 3) }])!.text).toContain("3 requests without a known price are left out.");
  });
  test("read-only shows the line without the action", () => {
    const insight = builtinInsight([preset, builtin]);
    expect(renderToStaticMarkup(<AgentsInsight insight={insight} write={false} onNotice={() => {}} />)).not.toContain("Prefer coder for coding work</button>");
    expect(renderToStaticMarkup(<AgentsInsight insight={insight} write onNotice={() => {}} />)).toContain("Prefer coder for coding work</button>");
  });

  const run = async (merged: boolean, fail = false) => {
    const calls: unknown[] = [], notices: Notice[] = [];
    const api = {
      add: async (t: string) => { if (fail) throw new Error("disk full"); calls.push(["add", t]); return { result: { item: { id: "g7" }, merged } }; },
      item: async (id: string, a: string) => { calls.push([a, id]); return {}; },
    } as unknown as GlobalBrainApi;
    await addPreferCoder((x) => notices.push(x), api);
    return { calls, notices };
  };
  test("the action adds the note and Undo removes that note", async () => {
    const { calls, notices } = await run(false);
    await notices[0]!.undo!();
    expect(calls).toEqual([["add", PREFER_CODER_NOTE], ["remove", "g7"]]);
  });
  test("a note the brain already had is never removed, and a failure says why", async () => {
    expect((await run(true)).notices[0]!.undo).toBeUndefined();
    expect((await run(false, true)).notices[0]).toMatchObject({ tone: "danger", text: "Couldn't add the note. disk full. Try again." });
  });
});

describe("team header and empty state", () => {
  test("manager, worker count, active count", () => {
    const manager = mk({ name: "manager", kind: "preset", tier: "think", scopes: installed });
    const html = renderToStaticMarkup(<AgentsTeamHeader rows={[manager, preset, { ...custom, status: "disabled" }]} />);
    for (const s of ["Your manager", "Max", "2 workers", "1 active", "in 30 days"]) expect(html).toContain(s);
    expect(renderToStaticMarkup(<AgentsTeamHeader rows={[preset]} />)).toContain("Not installed");
  });
  test("the empty team shows the install command with a copy button", () => {
    const html = renderToStaticMarkup(<TeamEmpty />);
    expect(html).toContain("No agents yet");
    expect(html).toContain("claude-manager install");
    expect(html).toContain("Copy install command");
  });
});

describe("card order", () => {
  test("manager first, then workers alphabetically", async () => {
    const { runCards } = await import("../src/web/lib/agents.table.ts");
    const rows = [mk({ name: "coder", kind: "preset" }), mk({ name: "manager", kind: "preset", main_agent: true }), mk({ name: "architect", kind: "preset" })];
    const state = { q: "", filters: {}, sort: "name", dir: "asc" as const, page: 1, size: 20 };
    expect(runCards(rows, state).page.map((r) => r.name)).toEqual(["manager", "architect", "coder"]);
    expect(runCards(rows, { ...state, size: 1, page: 2 }).page.map((r) => r.name)).toEqual(["architect"]);
  });
});
