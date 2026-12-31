import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { DivisionsResponse, DivisionView } from "../src/server/divisions.types.ts";
import { menuStep } from "../src/web/components/division.controls.tsx";
import { MemberCard, memberMenu } from "../src/web/components/division.member.tsx";
import { DivisionTeam } from "../src/web/components/division.team.tsx";
import type { DivisionWrite } from "../src/web/lib/divisions.client.ts";
import { removeConfirm, removeMembers } from "../src/web/lib/divisions.remove.ts";
import { filterMembers, membersOf, modelChip, sortMembers } from "../src/web/lib/divisions.team.ts";
import { loadLayout, saveLayout } from "../src/web/lib/use.layout.pref.ts";

// test-only fixtures
const d: DivisionView = {
  id: "frontend", name: "Frontend", purpose: "", manager: "manager", agent: "frontend-manager", implicit: false,
  roster: ["tester", "coder", "Explore"], rules: "", scope: "", labels: { tester: "blue" }, template: null, icon: null, color: null, scope_missing: false, warning: null, projects: [], pack: null,
};
const pool: DivisionsResponse["pool"] = [
  { name: "coder", kind: "preset", disabled: false, description: "", tier: "work", model: null },
  { name: "tester", kind: "preset", disabled: true, description: "", tier: "basic", model: "sonnet" },
  { name: "Explore", kind: "builtin", disabled: false, description: "Searches code", tier: null, model: null },
];
const data: DivisionsResponse = { items: [d], pool, templates: [], limits: { warn: 15, max: 30 }, etag: "e" };

const g = globalThis as { localStorage?: unknown };
function fakeStorage(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  g.localStorage = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
  return m;
}
const realFetch = globalThis.fetch;
afterEach(() => { delete g.localStorage; globalThis.fetch = realFetch; });

describe("members", () => {
  const rows = membersOf(d, pool);
  test("nickname, job, model chip (pin over tier), state and team label per member", () => {
    const by = Object.fromEntries(rows.map((m) => [m.name, m]));
    expect(by.coder).toMatchObject({ nickname: "Cody", job: "Ships the smallest change that works, with tests.", on: true });
    expect(modelChip(by.coder!)).toBe("work");
    expect(modelChip(by.tester!)).toBe("sonnet");
    expect(modelChip(by.Explore!)).toBe("Built-in");
    expect(by.tester).toMatchObject({ on: false, label: "blue" });
    expect(by.Explore!.nickname).toBe("Explore");
  });
  test("search matches name, nickname or job; sort by name, model or state, both ways", () => {
    expect(filterMembers(rows, "cody").map((m) => m.name)).toEqual(["coder"]);
    expect(filterMembers(rows, "searches").map((m) => m.name)).toEqual(["Explore"]);
    expect(sortMembers(rows, { key: "name", dir: "asc" }).map((m) => m.name)).toEqual(["coder", "Explore", "tester"]);
    expect(sortMembers(rows, { key: "name", dir: "desc" }).map((m) => m.name)).toEqual(["tester", "Explore", "coder"]);
    expect(sortMembers(rows, { key: "state", dir: "asc" }).map((m) => m.name)).toEqual(["tester", "coder", "Explore"]);
    expect(sortMembers(rows, { key: "model", dir: "asc" }).map((m) => m.name)).toEqual(["Explore", "tester", "coder"]);
  });
  test("the card is a link to the agent page; its menu opens the agent and asks before removing", () => {
    const html = renderToStaticMarkup(<MemberCard m={rows[1]!} onSelect={() => {}} onRemove={() => {}} />);
    expect(html).toContain('href="#/agents/coder"');
    expect(html).toContain("Cody");
    let asked = 0;
    const items = memberMenu(rows[1]!, () => asked++);
    expect(items.map((i) => [i.label, !!i.destructive])).toEqual([["Open agent", false], ["Remove from division", true]]);
    expect(items[0]!.href).toBe("#/agents/coder");
    items[1]!.onSelect!();
    expect(asked).toBe(1); // the menu only opens the confirm; nothing is written yet
    expect(memberMenu(rows[1]!).map((i) => i.id)).toEqual(["open"]);
  });
});

describe("remove", () => {
  function recordingWrite() {
    const bodies: unknown[] = [];
    const notices: ReturnType<Parameters<DivisionWrite>[1]>[] = [];
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      if (init?.body) bodies.push(JSON.parse(String(init.body)));
      return Response.json({ token: "t", items: [], etag: "e2" });
    }) as unknown as typeof fetch;
    const onWrite: DivisionWrite = async (work, ok) => { const r = await work("e1"); notices.push(ok(r)); return true; };
    return { onWrite, bodies, notices };
  }
  test("the confirm names the agent and the division, and says it stays in the pool", () => {
    expect(removeConfirm(["coder"], "Frontend")).toEqual({
      title: "Remove coder from Frontend?", body: "Its manager can no longer delegate to it. The agent stays in your pool.", confirm: "Remove",
    });
  });
  test("bulk: the confirm carries the count", () => {
    expect(removeConfirm(["coder", "tester"], "Frontend")).toEqual({
      title: "Remove 2 agents from Frontend?", body: "Its manager can no longer delegate to them. The agents stay in your pool.", confirm: "Remove 2 agents",
    });
  });
  test("confirmed remove unassigns, and Undo assigns the same agents back", async () => {
    const w = recordingWrite();
    await removeMembers(w.onWrite, d, ["coder", "tester"]);
    expect(w.bodies).toEqual([{ unassign: ["coder", "tester"] }]);
    expect(w.notices[0]!.text).toBe("Removed 2 agents from Frontend.");
    w.notices[0]!.undo!();
    await Bun.sleep(0);
    expect(w.bodies[1]).toEqual({ assign: ["coder", "tester"] });
    expect(w.notices[1]!.text).toBe("2 agents are back on Frontend.");
  });
});

describe("layout", () => {
  test("Grid by default; List is remembered per view; junk or blocked storage falls back to Grid", () => {
    expect(loadLayout("division-team")).toBe("grid"); // no storage at all
    const m = fakeStorage();
    expect(loadLayout("division-team")).toBe("grid");
    saveLayout("division-team", "list");
    expect(m.get("cm-layout:division-team")).toBe("list");
    expect(loadLayout("division-team")).toBe("list");
    expect(loadLayout("divisions")).toBe("grid");
    fakeStorage({ "cm-layout:divisions": "cards" });
    expect(loadLayout("divisions")).toBe("grid");
  });
  test("a saved List renders the team as a sortable table, still linking each member", () => {
    fakeStorage({ "cm-layout:division-team": "list" });
    const html = renderToStaticMarkup(<DivisionTeam division={d} data={data} editable busy={false} onWrite={async () => true} />);
    expect(html).toContain("<table");
    expect(html).toContain('aria-sort="ascending"');
    expect(html.match(/aria-sort=/g)).toHaveLength(3);
    expect(html).toContain('href="#/agents/coder"');
    expect(html).toContain('aria-label="Select all"');
    expect(html).toMatch(/aria-pressed="true"[^>]*>.*?List/);
  });
});

describe("menu keys", () => {
  test("arrows wrap, Home and End jump, other keys do nothing", () => {
    expect(menuStep("ArrowDown", 2, 3)).toBe(0);
    expect(menuStep("ArrowUp", 0, 3)).toBe(2);
    expect(menuStep("ArrowDown", -1, 3)).toBe(0);
    expect(menuStep("Home", 2, 3)).toBe(0);
    expect(menuStep("End", 0, 3)).toBe(2);
    expect(menuStep("a", 0, 3)).toBeNull();
  });
});
