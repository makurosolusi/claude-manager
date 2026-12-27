import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { AgentRow } from "../src/server/agents.types.ts";
import type { WorkerView } from "../src/host/workers.types.ts";
import type { DivisionView } from "../src/server/divisions.types.ts";
import type { ManagerRow } from "../src/server/managers.types.ts";
import { AgentCard } from "../src/web/components/agent.card.tsx";
import { untitled } from "../src/web/components/agent.usedby.tsx";
import { AgentsTeamHeader } from "../src/web/components/agents.team.header.tsx";
import { choiceStep, ChoiceMenu, onChoiceKey } from "../src/web/components/choice.menu.tsx";
import { DivisionCard, leadLine } from "../src/web/components/division.card.tsx";
import { DivisionPeek } from "../src/web/components/division.peek.tsx";
import { rosterNote } from "../src/web/components/division.overview.tsx";
import { MemberCard } from "../src/web/components/division.member.tsx";
import { MarketWelcome } from "../src/web/components/market.welcome.tsx";
import { RoleCell } from "../src/web/components/roles.columns.tsx";
import { roleGroups } from "../src/web/components/roles.groups.tsx";
import { DataTable } from "../src/web/components/data.table.tsx";
import type { TieredRow } from "../src/web/lib/roles.aggregate.ts";
import { MarketPage } from "../src/web/pages/market.page.tsx";
import { liveByAgent, liveLine } from "../src/web/lib/agents.live.ts";
import { managerPersona } from "../src/web/lib/bot.persona.ts";
import { cardProps } from "./web.agents.fixture.ts";
import { accentKey, accentText, accentTile } from "../src/web/lib/division.accent.ts";

const html = renderToStaticMarkup;
const NOW = Date.parse("2026-12-05T12:00:00Z"); // test-only
const mgr = (over: Partial<ManagerRow> = {}): ManagerRow => ({
  id: "m1", cwd: "/tmp/proj/shop-web", agent: "frontend-manager", status: "waiting", createdAt: "2026-12-05T11:00:00Z", lastEventAt: "2026-12-05T11:59:00Z", workers: 1, ...over,
} as ManagerRow);
const worker = (type: string, status = "running", description = "Fix the header"): WorkerView => ({ taskId: type, agentId: type, type, description, status, by: null, startedAt: "", lastTool: null, unsafe: false, transcriptPath: null } as WorkerView);
const division: DivisionView = {
  id: "frontend", name: "Frontend", purpose: "Screens", manager: "manager", agent: "frontend-manager", implicit: false,
  roster: ["coder", "tester"], rules: "", scope: "", labels: {}, template: "frontend", icon: null, color: null, scope_missing: false, warning: null, projects: ["/p/shop"], pack: null,
};

describe("live bots", () => {
  test("a running manager is live by its agent, its running workers by their type; ended managers and finished workers are not", () => {
    const live = liveByAgent([mgr(), mgr({ id: "m2", agent: "docs-manager", status: "exited" })], { m1: [worker("coder"), worker("tester", "completed")], m2: [worker("writer")] }, NOW);
    expect(live.get("frontend-manager")).toMatchObject({ presence: "idle", project: "proj/shop-web" });
    expect(live.get("coder")).toMatchObject({ presence: "working", manager: "frontend-manager", task: "Fix the header" });
    expect(live.has("tester")).toBe(false);
    expect(live.has("writer")).toBe(false);
  });
  test("a cached worker list stops counting once the manager reports no running workers (1 → 0)", () => {
    const cached = { m1: [worker("coder")] };
    expect(liveByAgent([mgr({ workers: 1 })], cached, NOW).get("coder")?.presence).toBe("working");
    const after = liveByAgent([mgr({ workers: 0 })], cached, NOW);
    expect(after.has("coder")).toBe(false);
    expect(after.get("frontend-manager")?.presence).toBe("idle");
  });
  test("the busiest entry wins when a bot works for two managers", () => {
    const live = liveByAgent([mgr({ id: "a", agent: "manager" }), mgr({ id: "b" })], { b: [worker("manager")] }, NOW);
    expect(live.get("manager")?.presence).toBe("working");
  });
  test("lines read as sentences with the persona, never the raw role", () => {
    const live = liveByAgent([mgr()], { m1: [worker("coder")] }, NOW);
    expect(liveLine("coder", live.get("coder"))).toBe(`Working for ${managerPersona("frontend-manager").nickname} on proj/shop-web`);
    expect(liveLine("frontend-manager", live.get("frontend-manager"))).toBe("Idle on proj/shop-web");
    expect(liveLine("coder", undefined)).toBeNull();
  });
});

describe("division accents", () => {
  test("a chosen colour wins, Default stays neutral, others get a stable colour from the id", () => {
    expect(accentKey({ id: "x", color: "red", implicit: false })).toBe("red");
    expect(accentKey({ id: "default", color: null, implicit: true })).toBe("slate");
    const auto = accentKey({ id: "backend", color: null, implicit: false });
    expect(auto).not.toBe("slate");
    expect(accentKey({ id: "backend", color: null, implicit: false })).toBe(auto);
    expect(accentText({ id: "x", color: "blue", implicit: false })).toBe("text-blue-500");
    expect(accentTile({ id: "x", color: "blue", implicit: false })).toContain("bg-blue-500/15");
  });
});

describe("division squad card and peek", () => {
  const live = liveByAgent([mgr()], { m1: [worker("coder")] }, NOW);
  test("the manager leads with where it runs; working members show the think mark; peek is a button above the card link", () => {
    const out = html(<DivisionCard division={division} limits={{ warn: 15, max: 30 }} live={live} onPeek={() => {}} active="2026-12-05T11:59:00Z" />);
    expect(out).toContain("Frontend manager · idle on proj/shop-web");
    expect(out).toContain('aria-label="Peek at Frontend"');
    expect(out).toContain('data-act="think"');
    expect(out).not.toMatch(/border-l-|border-l"/); // colour lives on the icon tile, not a left border
  });
  test("lead line: unknown, not running, or where it works", () => {
    expect(leadLine(division)).toBe("Frontend manager");
    expect(leadLine(division, new Map())).toBe("Frontend manager · not running");
    expect(leadLine({ ...division, implicit: true, agent: "manager" }, new Map())).toBe("Manager · not running");
  });
  test("peek lists the members with what they are doing, the manager's profile link and the actions", () => {
    const out = html(<DivisionPeek division={division} live={live} onClose={() => {}} onStart={() => {}} />);
    for (const s of ["Cody", "Working", 'href="#/agents/frontend-manager"', "Start manager", "Open division", "proj/shop"]) expect(out).toContain(s);
    expect(out).toMatch(/<h3 id="peek-team"[^>]*><svg[^>]*lucide-users/);
    expect(html(<DivisionPeek division={null} onClose={() => {}} />)).not.toContain("Open division");
  });
  test("the roster note only speaks near or past a limit", () => {
    expect(rosterNote(6, { warn: 15, max: 30 })).toBeUndefined();
    expect(rosterNote(16, { warn: 15, max: 30 })).toBe("Over the 15 we recommend");
    expect(rosterNote(24, { warn: 30, max: 30 })).toBe("Up to 30 per division");
  });
  test("a member card shows live work instead of a tier chip, and the model in plain words", () => {
    const m = { name: "coder", nickname: "Cody", job: "Builds", tier: "work", model: null, on: true, builtin: false, label: null };
    const out = html(<MemberCard m={m} live={live.get("coder")} />);
    expect(out).toContain("Working");
    expect(out).toContain("Fix the header");
    expect(out).toContain("Everyday model");
    expect(out).not.toContain(">work<");
  });
});

describe("agents surfaces", () => {
  test("the team header is an org chart: Max leads, each team shows its faces", () => {
    const row = { name: "manager", kind: "preset", tier: "think", status: "active", scopes: [{ state: "ok" }], usage: { cost_usd: 0, unpriced: 0 } } as never;
    const out = html(<AgentsTeamHeader rows={[row]} divisions={[division]} live={liveByAgent([mgr()], { m1: [worker("coder")] }, NOW)} />);
    expect(out).toContain('aria-label="Frontend team: Cody and Tess"');
    expect(out).toContain('href="#/divisions/frontend"');
  });
  test("every role in the usage table has a face, a readable name and its raw name", () => {
    expect(html(<RoleCell role="coder" />)).toContain(">Cody<");
    for (const [role, name] of [["main", "Your own chat"], ["fork", "Fork of the chat"], ["general-purpose", "General helper"]] as const) {
      const out = html(<RoleCell role={role} />);
      expect(out).toContain(`data-bot="${role}"`);
      expect(out).toContain(`>${name}<`);
      expect(out).toContain(`>${role}</code>`);
    }
  });
  test("on a phone the raw name gives its room to the readable one and stays in the tooltip", () => {
    const out = html(<RoleCell role="fork" />);
    expect(out).toContain('title="fork"');
    expect(out).toMatch(/<code class="[^"]*max-sm:hidden[^"]*">fork<\/code>/);
    expect(out).toMatch(/^<span class="[^"]*max-w-full[^"]*min-w-0/);
    const [group] = roleGroups([{ role: "fork", model: "m", tier: "work", requests: 1, input: 0, output: 0, cache_read: 0, cache_write: 0, cost_usd: 0, unpriced: 0, rerouted: 0 }],
      { view: "role", share: () => 0, isOpen: () => false, toggle: () => {} });
    expect(html(<>{group!.label}</>)).toMatch(/^<span class="flex min-w-0 items-center/);
  });
  test("on a phone the name gets the group header: count and arrow leave it, the link moves into the open group", () => {
    const row = { model: "m", tier: "work" as const, requests: 1, input: 0, output: 0, cache_read: 0, cache_write: 0, cost_usd: 0, unpriced: 0, rerouted: 0 };
    const groups = roleGroups([{ ...row, role: "coder" }, { ...row, role: "main" }], { view: "role", share: () => 0, isOpen: () => true, toggle: () => {} });
    const out = html(<DataTable label="Roles" rows={[]} groups={groups} columns={[{ id: "name", header: "Role", cell: (r: TieredRow) => r.model }]} rowKey={(r) => r.role} />);
    expect(out).toMatch(/<span class="rounded-full [^"]*max-sm:hidden[^"]*">1<\/span>/);
    expect(out).toContain('<span class="contents max-sm:hidden">');
    expect(out.match(/<tr class="border-b sm:hidden">/g)).toHaveLength(1);
    expect(out).toContain("Open coder on the Agents page<svg");
  });
  test("an untitled session reads as words, not an id", () => {
    expect(untitled({ project_cwd: "/w/shop-web", last_ts: "2026-11-25T10:00:00Z" })).toBe("Untitled · w/shop-web · Nov 25");
  });
});

describe("agent card", () => {
  const usage = { requests: 0, cost_usd: 0, unpriced: 0, last_ts: null, rerouted_pct: null };
  const preset = {
    name: "coder", kind: "preset", source: null, status: "enabled", description: "", color: null, tier: "work", pin: null, alias: null, model_id: null, default_changed: false,
    tools: null, disallowed_tools: null, scopes: [{ scope: "user", path: "/u/a.md", state: "installed" }], main_agent: false, usage, customized: [],
  } as unknown as AgentRow; // test-only
  test("a live agent says who it works for and where, with a ringed face; an off one says why", () => {
    const live = { presence: "working" as const, manager: "manager", managerId: "m1", project: "proj/shop-web", task: "Fix the header" };
    const out = html(<AgentCard {...cardProps(preset)} live={live} />);
    expect(out).toContain("Working for Max on proj/shop-web");
    expect(out).toContain('data-live="working"');
    const off = html(<AgentCard {...cardProps({ ...preset, status: "disabled" })} />);
    expect(off).toContain("Off");
    expect(off).toContain("turned off in claude-manager");
  });
});

describe("choice menu", () => {
  const g = globalThis as Record<string, unknown>;
  /** Presses `key` in an open menu of fake items with `at` focused; returns the focused index, tab stops and whether it closed. */
  function press(key: string, at: number, labels = ["Name", "Newest", "Most requests", "Cost"]) {
    const saved = g.document;
    const focused: number[] = [];
    let closed = false, prevented = false, triggerFocused = false;
    const items = labels.map((textContent, i) => ({ textContent, tabIndex: -1, focus: () => focused.push(i) }));
    g.document = { activeElement: items[at] };
    try {
      onChoiceKey({ key, preventDefault: () => { prevented = true; }, currentTarget: { querySelectorAll: () => items, hidePopover: () => { closed = true; } } } as never,
        () => ({ focus: () => { triggerFocused = true; } }) as never);
    } finally {
      g.document = saved;
    }
    return { focused, tabs: items.map((i) => i.tabIndex), closed, prevented, triggerFocused };
  }
  test("arrows wrap with a roving tabindex; Home and End jump", () => {
    expect(press("ArrowDown", 0)).toMatchObject({ focused: [1], tabs: [-1, 0, -1, -1], prevented: true });
    expect(press("ArrowUp", 0).focused).toEqual([3]);
    expect(press("End", 1).focused).toEqual([3]);
    expect(press("Home", 2).focused).toEqual([0]);
  });
  test("a letter jumps to the next item starting with it, cycling; other keys are left alone", () => {
    expect(press("n", 0).focused).toEqual([1]);
    expect(press("n", 1).focused).toEqual([0]);
    expect(press("M", 0).focused).toEqual([2]);
    expect(press("z", 0)).toMatchObject({ focused: [], prevented: false });
    expect(press("Tab", 0)).toMatchObject({ focused: [], prevented: false });
    expect(choiceStep("ArrowDown", 0, [])).toBeNull();
  });
  test("Esc closes the menu and returns focus to its button", () => {
    expect(press("Escape", 1)).toMatchObject({ closed: true, triggerFocused: true, prevented: true });
  });
  test("a button names the choice; the menu offers radio items with the current one checked", () => {
    const out = html(<ChoiceMenu label="Sort" value="b" options={[{ value: "a", label: "Name" }, { value: "b", label: "Newest" }]} onChange={() => {}} />);
    expect(out).toContain('aria-label="Sort: Newest"');
    expect(out.match(/role="menuitemradio"/g)).toHaveLength(2);
    expect(out).toMatch(/aria-checked="true"[^>]*>.*Newest/);
    expect(out).not.toContain("<select");
    expect(out).toContain('aria-haspopup="menu"');
    expect(out).not.toContain('role="dialog"'); // the menu is the popover itself
    expect(out).toMatch(/aria-checked="true" tabindex="0"/);
    expect(out).toMatch(/aria-checked="false" tabindex="-1"/);
  });
  test("the menu starts closed: no display utility on the popover itself may override the UA display:none", () => {
    const tag = html(<ChoiceMenu label="Sort" value="a" options={[{ value: "a", label: "Name" }]} onChange={() => {}} />).match(/<div[^>]*popover="auto"[^>]*>/)![0];
    expect(tag).not.toMatch(/\b(flex|grid|block|inline-flex|contents)\b/);
  });
});

describe("market", () => {
  test("the tabs render before any market answers, so Divisions and Installed stay reachable", () => {
    const out = html(<MarketPage dataVersion={0} params={new URLSearchParams("tab=installed")} />);
    expect(out).toContain('aria-label="Market sections"');
    for (const s of ["Browse", "Divisions", "Installed"]) expect(out).toContain(s);
  });
  test("the welcome sells with sample bots, one primary action and the steps as one short list", () => {
    const out = html(<MarketWelcome local={null} write etag="e" onNotice={() => {}} onReload={() => {}} />);
    expect(out.match(/data-avatar=/g)).toHaveLength(3);
    expect(out.slice(0, out.indexOf("</section>")).match(/<button/g)).toHaveLength(1);
    expect(out).toContain('aria-label="How it works"');
  });
});
