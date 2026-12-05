import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { DivisionView, PoolAgent } from "../src/server/divisions.types.ts";
import type { ManagerRow } from "../src/server/managers.types.ts";
import type { WorkerView } from "../src/host/workers.types.ts";
import { TeamHero } from "../src/web/components/workspace.hero.tsx";
import { TeamStarters } from "../src/web/components/workspace.starters.tsx";
import { TeamSwitcher } from "../src/web/components/workspace.team.switcher.tsx";
import { authStatus, CONNECTION_TEXT } from "../src/web/components/workspace.rail.tsx";
import { STARTERS } from "../src/web/lib/workspace.model.ts";
import { askDirectly, heroOf, isTeamAgent, placeholderFor, sendLabelFor, startersFor, STARTERS_MAX, startOfDay, teamCards, teamSpend } from "../src/web/lib/workspace.hero.ts";
import { busyAgents } from "../src/web/lib/workspace.hero.use.ts";
import { duplicateStamps } from "../src/web/lib/workspace.recents.ts";

// test-only fixtures
const div = (over: Partial<DivisionView>): DivisionView => ({
  id: "default", name: "Default", purpose: "", manager: "manager", agent: "manager", implicit: true, roster: [], rules: "", scope: "", labels: {},
  template: null, icon: null, color: null, pack: null, scope_missing: false, warning: null, projects: [], ...over,
});
const agent = (name: string, over: Partial<PoolAgent> = {}): PoolAgent => ({ name, kind: "preset", disabled: false, description: "", tier: "work", model: null, ...over });
const pool = [agent("coder"), agent("tester"), agent("reviewer", { tier: "think" }), agent("debugger"), agent("writer", { disabled: true }), agent("scraper", { kind: "custom", description: "Pulls pages from the web" })];
const snap = {
  items: [div({ id: "frontend", name: "Frontend", purpose: "Builds the UI", agent: "frontend-manager", implicit: false, roster: ["coder", "reviewer", "scraper"] }), div({ roster: ["coder", "tester", "reviewer", "debugger", "writer"] })],
  pool,
};

describe("hero view model", () => {
  test("Default: the manager by nickname, bots with persona and tier, disabled bots left out", () => {
    const h = heroOf("manager", snap);
    expect(h.name).toBe("Default");
    expect(h.manager).toEqual({ role: "manager", nickname: "Max", title: "Manager" });
    expect(h.agent).toBe("manager");
    expect(h.bots.map((b) => b.name)).toEqual(["coder", "tester", "reviewer", "debugger"]);
    expect(h.bots[0]).toMatchObject({ nickname: "Cody", model: "work" });
    expect(h.bots[0]!.goodFor).toContain("Implementing a clearly described task");
    expect(h.bots[2]!.model).toBe("think");
  });
  test("a division: its own name, purpose and manager agent; a custom bot keeps its name and description", () => {
    const h = heroOf("division:frontend", snap);
    expect(h).toMatchObject({ key: "division:frontend", name: "Frontend", purpose: "Builds the UI", agent: "frontend-manager" });
    expect(h.manager?.title).toBe("Frontend manager");
    expect(h.bots.find((b) => b.name === "scraper")).toMatchObject({ nickname: "scraper", job: "Pulls pages from the web", goodFor: "Pulls pages from the web" });
  });
  test("plain Claude, a deleted division and a snapshot still loading are all plain Claude", () => {
    for (const h of [heroOf("claude", snap), heroOf("division:gone", snap), heroOf("manager", undefined)]) {
      expect(h.key).toBe("claude");
      expect(h.manager).toBeUndefined();
      expect(h.bots).toEqual([]);
    }
  });
  test("switcher cards: Default first, then divisions, then plain Claude", () => {
    expect(teamCards(snap).map((c) => c.key)).toEqual(["manager", "division:frontend", "claude"]);
    expect(teamCards(undefined).map((c) => c.key)).toEqual(["claude"]);
  });
});

describe("starters from the team's roles", () => {
  test("Default: build splits across coder + tester, then reviewer and debugger, each with the faces that take part", () => {
    const s = startersFor(heroOf("manager", snap), "zoomin");
    expect(s.map((x) => x.label)).toEqual(["Plan and build a feature", "Review the last changes", "Find why something fails", "Test a feature end to end"]);
    expect(s[0]).toMatchObject({ hint: "Manager splits it across coder + tester", faces: ["manager", "coder", "tester"] });
    expect(s[1]!.faces).toEqual(["manager", "reviewer"]);
    expect(s[0]!.prompt).toContain("zoomin");
    expect(s.length).toBeLessThanOrEqual(STARTERS_MAX);
  });
  test("a team without a tester gets the coder-only build; a custom bot gets a direct starter", () => {
    const s = startersFor(heroOf("division:frontend", snap), "shop");
    expect(s[0]).toMatchObject({ label: "Plan and build a feature", faces: ["manager", "coder"] });
    expect(s.filter((x) => x.label === "Plan and build a feature")).toHaveLength(1);
    expect(s.at(-1)).toMatchObject({ label: "Ask scraper for help", faces: ["manager", "scraper"] });
  });
  test("a team with no bots still gets one manager starter; plain Claude gets the generic three without faces", () => {
    const empty = startersFor(heroOf("manager", { items: [div({})], pool: [] }), "p");
    expect(empty).toEqual([{ label: "Plan a piece of work", hint: "Manager", prompt: "Plan this piece of work in p and tell me the steps: ", faces: ["manager"] }]);
    const plain = startersFor(heroOf("claude", snap), "p");
    expect(plain.map((x) => x.prompt)).toEqual(STARTERS.map((x) => x.prompt));
    expect(plain.every((x) => x.faces.length === 0)).toBe(true);
  });
});

describe("composer words", () => {
  test("the placeholder names the manager; plain Claude keeps the project", () => {
    expect(placeholderFor(heroOf("manager", snap), "zoomin")).toBe("Tell Max what you need…");
    expect(placeholderFor(heroOf("claude", snap), "zoomin")).toBe("Ask Claude about zoomin");
  });
  test("Send reads Send to team only when a team answers", () => {
    expect(sendLabelFor(heroOf("division:frontend", snap))).toBe("Send to team");
    expect(sendLabelFor(heroOf("claude", snap))).toBeUndefined();
    expect(askDirectly({ name: "coder" })).toBe("Ask the coder agent directly: ");
  });
});

describe("live state", () => {
  test("today's spend counts the team's manager and bots only", () => {
    const rows = [{ role: "manager", cost_usd: 1.5 }, { role: "coder", cost_usd: 0.25 }, { role: "frontend-manager", cost_usd: 9 }, { role: "main", cost_usd: 4 }];
    expect(teamSpend(rows, heroOf("manager", snap))).toBe(1.75);
    expect(teamSpend(rows, heroOf("claude", snap))).toBe(0);
    expect(startOfDay(new Date(2026, 11, 5, 15, 30))).toBe(new Date(2026, 11, 5).toISOString());
  });
  test("busy agents: working managers by agent and running workers by type, asking only running chats", async () => {
    const asked: string[] = [];
    const m = (id: string, status: ManagerRow["status"], workers: number, a = "manager") => ({ id, status, workers, agent: a }) as ManagerRow;
    const w = (type: string, status: WorkerView["status"]) => ({ type, status }) as WorkerView;
    const busy = await busyAgents({
      list: async () => ({ managers: [m("a", "working", 2), m("b", "exited", 0, "frontend-manager"), m("c", "waiting", 0)], others: [], max: 4 }),
      workers: async (id) => { asked.push(id); return { workers: id === "a" ? [w("coder", "running"), w("tester", "completed")] : [w("reviewer", "stopping")] }; },
    });
    expect([...busy].sort()).toEqual(["coder", "manager", "reviewer"]);
    expect(asked.sort()).toEqual(["a", "c"]);
  });
});

describe("components", () => {
  const hero = heroOf("manager", snap);
  test("hero: manager large, bots by name, busy pulse and today's spend", () => {
    const html = renderToStaticMarkup(createElement(TeamHero, { hero, cards: teamCards(snap), onPick: () => {}, busy: new Set(["coder"]), spendUsd: 1.75, onAsk: () => {} }));
    expect(html).toContain("Max · Default");
    expect(html).toContain("Plans the work, hands it to the team, checks the result.");
    expect(html).toContain('aria-label="Cody, coder, busy in another chat"');
    expect(html).toContain("Good for: Implementing a clearly described task");
    expect(html).toContain("1 busy in other chats right now");
    expect(html).toContain("$1.75 spent by this team today");
    expect(html).toContain("Ask Cody directly");
  });
  test("switcher: one radio per card, the current one checked", () => {
    const html = renderToStaticMarkup(createElement(TeamSwitcher, { cards: teamCards(snap), value: "division:frontend", onPick: () => {} }));
    expect(html.match(/type="radio"/g)).toHaveLength(3);
    expect(html).toContain('checked="" value="division:frontend"');
    expect(html).toContain("Plain Claude");
    expect(html).toContain("Max + 3 bots");
  });
  test("starters show who takes part", () => {
    const html = renderToStaticMarkup(createElement(TeamStarters, { starters: startersFor(hero, "p"), onPick: () => {} }));
    expect(html).toContain("Manager splits it across coder + tester");
    expect(html).toContain('data-avatar="tester"');
  });
});

describe("rail", () => {
  test("duplicate titles get a time; unique ones and chats without a time get none", () => {
    const now = new Date(2026, 11, 5, 18, 0);
    const out = duplicateStamps([
      { title: "Fix login", at: new Date(2026, 11, 5, 15, 5).toISOString() },
      { title: "Fix login", at: new Date(2026, 11, 3, 9, 0).toISOString() },
      { title: "Fix login", at: null },
      { title: "Docs", at: new Date(2026, 11, 5, 15, 5).toISOString() },
    ], now);
    expect(out[0]).toMatch(/\d/);
    expect(out[1]).toMatch(/\d/);
    expect(out[0]).not.toBe(out[1]);
    expect(out[1]!.length).toBeGreaterThan(out[0]!.length); // another day adds the date
    expect(out[2]).toBeNull();
    expect(out[3]).toBeNull();
    const sameMinute = duplicateStamps([{ title: "A", at: new Date(2026, 11, 5, 12, 27, 5).toISOString() }, { title: "A", at: new Date(2026, 11, 5, 12, 27, 40).toISOString() }], now);
    expect(sameMinute[0]).not.toBe(sameMinute[1]);
  });
  test("team chats are told apart from plain ones", () => {
    expect(isTeamAgent("manager")).toBe(true);
    expect(isTeamAgent("frontend-manager")).toBe(true);
    expect(isTeamAgent("claude")).toBe(false);
    expect(isTeamAgent(undefined)).toBe(false);
  });
  test("a custom endpoint reads as plain status with where to change it", () => {
    const view = { state: "connection", login: { state: "idle" } } as never;
    const s = authStatus({ view, err: null });
    expect(s.text).toBe(CONNECTION_TEXT);
    expect(s.text).toBe("Claude connected · via custom endpoint");
    expect(s.tip).toContain("Settings › Claude Code");
    expect(s.sheet).toBe(false);
  });
});
