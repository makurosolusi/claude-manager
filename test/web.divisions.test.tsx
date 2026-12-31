import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { DivisionView } from "../src/server/divisions.types.ts";
import { hireRefOf, HirePreviewBody } from "../src/web/components/agent.hire.dialog.tsx";
import { DivisionAssignPicker } from "../src/web/components/division.assign.picker.tsx";
import { DivisionCard, NewDivisionCard, divisionColumns, type DivisionRow } from "../src/web/components/division.card.tsx";
import { DataTable } from "../src/web/components/data.table.tsx";
import { copyBody, filterDivisions, lastActiveByAgent, sortDivisions } from "../src/web/lib/divisions.list.ts";
import { activeNav, crumbs, NAV_GROUPS } from "../src/web/lib/shell.routes.ts";
import { rosterHint } from "../src/web/lib/divisions.text.ts";
import { freeId, idFromName, managerRows, runningFor } from "../src/web/lib/divisions.view.ts";

const LIMITS = { warn: 15, max: 30 };
const base: DivisionView = {
  id: "frontend", name: "Frontend", purpose: "Screens", manager: "manager", agent: "frontend-manager", implicit: false,
  roster: ["architect", "coder", "tester"], rules: "", scope: "", labels: {}, template: "frontend", icon: null, color: null, scope_missing: false, warning: null, projects: [], pack: null,
};
const card = (d: DivisionView, running?: number) => renderToStaticMarkup(<DivisionCard division={d} limits={LIMITS} running={running} />);

describe("DivisionCard", () => {
  test("the whole card links to the division page and shows purpose, faces and the team size", () => {
    const html = card(base);
    expect(html).toMatch(/<a href="#\/divisions\/frontend" class="[^"]*after:absolute after:inset-0/);
    expect(html).toContain("Screens");
    expect(html).toContain("3 agents");
    // The manager leads (linking to its profile), the three members follow as a face stack.
    expect(html.match(/data-avatar=/g)).toHaveLength(4);
    expect(html).toContain('href="#/agents/frontend-manager"');
    expect(html).toContain('aria-label="Frontend team: Archie, Cody and Tess"');
  });
  test("actions live in the ⋯ menu only: no buttons on the card face", () => {
    const html = card(base);
    for (const word of ["Edit", "Delete", "Start manager", "<button"]) expect(html).not.toContain(word);
    const menu = renderToStaticMarkup(<DivisionCard division={base} limits={LIMITS} menu={[{ id: "open", label: "Open", href: "#/divisions/frontend" }]} />);
    expect(menu).toContain('aria-label="More actions for Frontend"');
    expect(menu).toContain('aria-haspopup="menu"');
    expect(menu).toContain('role="menuitem"');
  });
  test("over the recommended size only past the warning limit; running managers and project defaults when known", () => {
    expect(card(base)).not.toContain("recommended");
    expect(card({ ...base, roster: Array.from({ length: 16 }, (_, i) => `a${i}`) })).toContain("over 15 recommended");
    expect(card(base, 2)).toContain("2 managers running");
    expect(card(base)).not.toContain("running");
    expect(card({ ...base, projects: ["/a", "/b"] })).toContain("Default for 2 projects");
    expect(card({ ...base, id: "default", name: "Default", implicit: true })).toContain("Default</span>");
  });
});

describe("picker", () => {
  const pool = [{ name: "coder", kind: "preset" as const, disabled: false, description: "x", tier: "work", model: null }, { name: "mine", kind: "custom" as const, disabled: true, description: "My own helper", tier: "work", model: null }];
  const pick = (count: number, selected = new Set<string>()) => renderToStaticMarkup(
    <DivisionAssignPicker pool={pool} selected={selected} hidden={new Set()} count={count} limits={LIMITS} labels={{}} onToggle={() => {}} />,
  );
  test("rows carry each agent's one-line job: preset tagline, else the description", () => {
    const html = pick(1);
    expect(html).toContain("Ships the smallest change that works, with tests.");
    expect(html).toContain("My own helper");
    expect(html).toContain("Turned off");
  });
  test("the token hint shows from 16 agents and unticked rows lock at 30", () => {
    expect(pick(15)).not.toContain("We recommend");
    expect(pick(16)).toContain("16 agents. We recommend 15 or fewer: each costs tokens every turn.");
    const full = pick(30, new Set(["coder"]));
    expect(full).toContain("Divisions can have up to 30 agents.");
    expect(full.match(/disabled=""/g)).toHaveLength(1);
    expect(full).toContain('aria-label="Unselect coder"');
  });
});

describe("hire dialog body", () => {
  const preview = {
    name: "p-auditor", tools: [{ name: "Read", risk: "normal" as const }, { name: "Bash", risk: "high" as const }],
    dropped: ["hooks", "weird (unknown)"], droppedTools: ["Foo"], promptWords: 12,
  };
  test("marks Bash as high risk and lists what is not copied", () => {
    const html = renderToStaticMarkup(<HirePreviewBody preview={preview} />);
    expect(html).toMatch(/danger[^>]*>(?:<svg.*?<\/svg>)?<span[^>]*>Bash/);
    expect(html).not.toMatch(/danger[^>]*>(?:<svg.*?<\/svg>)?<span[^>]*>Read/);
    expect(html).toContain("hooks");
    expect(html).toContain("weird (unknown)");
    expect(html).toContain("Foo");
    expect(html).toContain("p-auditor");
  });
  test("no tool list means all tools, shown as a danger badge", () => {
    expect(renderToStaticMarkup(<HirePreviewBody preview={{ ...preview, tools: null, dropped: [], droppedTools: [] }} />)).toContain("All tools");
  });
  test("refs: a plugin agent by name, a file by path, built-ins and presets are not hireable", () => {
    const mk = (o: Parameters<typeof hireRefOf>[0]) => hireRefOf(o);
    expect(mk({ kind: "external", source: "plugin", name: "p:a", origin: undefined })).toBe("p:a");
    expect(mk({ kind: "external", source: "file", name: "x", origin: { path: "/w/.claude/agents/x.md" } })).toBe("/w/.claude/agents/x.md");
    expect(mk({ kind: "external", source: "builtin", name: "Explore", origin: undefined })).toBeUndefined();
    expect(mk({ kind: "preset", source: null, name: "coder", origin: undefined })).toBeUndefined();
  });
});

describe("helpers and navigation", () => {
  test("Divisions is a tab of Team and its page belongs to the Team item", () => {
    const team = NAV_GROUPS.flatMap((g) => g.items).find((i) => i.label === "Team")!;
    expect(team.tabs!.map((t) => t.path)).toContain("/divisions");
    expect(activeNav("/divisions")).toBe(team.path);
    expect(crumbs("/divisions")).toEqual([{ label: "Divisions" }]);
  });
  test("ids, free ids and roster hints", () => {
    expect(idFromName("Data Team!")).toBe("data-team");
    expect(idFromName("123")).toBe("");
    expect(freeId("", new Set())).toBe("team");
    expect(freeId("team", new Set(["team"]))).toBe("team-2");
    expect(freeId("frontend", new Set(["frontend", "frontend-2"]))).toBe("frontend-3");
    expect(rosterHint(15, LIMITS)).toBeNull();
    expect(rosterHint(30, LIMITS)).toBe("Divisions can have up to 30 agents.");
  });
  test("running managers count only live ones of the division's agent", () => {
    const rows = [{ agent: "frontend-manager", status: "working" as const }, { agent: "frontend-manager", status: "exited" as const }, { agent: "manager", status: "waiting" as const }];
    expect(runningFor(rows, "frontend-manager")).toBe(1);
  });
  test("managers list: loading is undefined; a failure or a host-down answer (no managers) is null", () => {
    expect(managerRows({})).toBeUndefined();
    expect(managerRows({ error: new Error("x") })).toBeNull();
    expect(managerRows({ data: {} })).toBeNull();
    expect(managerRows({ data: { managers: [1] } })).toEqual([1]);
  });
});

describe("list page", () => {
  const def: DivisionView = { ...base, id: "default", name: "Default", implicit: true, agent: "manager", roster: ["a", "b", "c", "d"], purpose: "Every enabled agent" };
  const docs: DivisionView = { ...base, id: "docs", name: "Docs", agent: "docs-manager", roster: ["writer"], purpose: "Guides and READMEs" };
  const items = [base, docs, def];
  test("search matches name or purpose, case-insensitive", () => {
    expect(filterDivisions(items, "readme").map((d) => d.id)).toEqual(["docs"]);
    expect(filterDivisions(items, "FRONT").map((d) => d.id)).toEqual(["frontend"]);
    expect(filterDivisions(items, " ").length).toBe(3);
  });
  test("sort by name, most agents or recent activity; Default stays first", () => {
    expect(sortDivisions(items, "name").map((d) => d.id)).toEqual(["default", "docs", "frontend"]);
    expect(sortDivisions(items, "agents").map((d) => d.id)).toEqual(["default", "frontend", "docs"]);
    const active = lastActiveByAgent([
      { agent: "docs-manager", lastEventAt: "2026-12-02T10:00:00Z", createdAt: "2026-12-01T00:00:00Z" },
      { agent: "frontend-manager", lastEventAt: null, createdAt: "2026-11-01T00:00:00Z" },
      { agent: "docs-manager", lastEventAt: "2026-11-02T10:00:00Z", createdAt: "2026-11-01T00:00:00Z" },
    ]);
    expect(active.get("docs-manager")).toBe("2026-12-02T10:00:00Z");
    expect(sortDivisions(items, "active", active).map((d) => d.id)).toEqual(["default", "docs", "frontend"]);
  });
  test("list view: a row per division linking to its page, with counts and the ⋯ menu", () => {
    const rows: DivisionRow[] = items.map((d) => ({ d, running: 0, active: null, menu: [{ id: "open", label: "Open", href: "#" }] }));
    const html = renderToStaticMarkup(<DataTable label="Divisions" columns={divisionColumns()}rows={rows} rowKey={(r) => r.d.id} rowHref={(r) => `#/divisions/${r.d.id}`} />);
    expect(html).toContain('href="#/divisions/docs"');
    expect(html).toContain("Guides and READMEs");
    expect(html.match(/More actions for/g)).toHaveLength(3);
  });
  test("with only the Default team, a card offers a new division and says why", () => {
    const html = renderToStaticMarkup(<NewDivisionCard onClick={() => {}} />);
    expect(html).toContain('<button type="button"');
    expect(html).toContain("New division");
    expect(html).toContain("Split your team so each manager only uses the agents it needs.");
  });
  test("duplicate: a free id and name, same team, look, rules and scope", () => {
    const src = { ...base, icon: "code", color: "blue", rules: "Be brief", scope: "lab only" };
    const body = copyBody(src, new Set(["frontend", "frontend-copy"]), new Set(["Frontend", "Frontend copy"]));
    expect(body).toEqual({
      id: "frontend-copy-2", name: "Frontend copy 2", purpose: "Screens", roster: ["architect", "coder", "tester"], manager: "manager",
      template: "frontend", icon: "code", color: "blue", rules: "Be brief", scope: "lab only",
    });
  });
});
