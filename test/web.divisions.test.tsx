import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { DivisionView } from "../src/server/divisions.types.ts";
import { hireRefOf, HirePreviewBody } from "../src/web/components/agent.hire.dialog.tsx";
import { DivisionCard } from "../src/web/components/division.card.tsx";
import { activeNav, crumbs, NAV_GROUPS } from "../src/web/lib/shell.routes.ts";
import { idFromName, rosterText } from "../src/web/lib/divisions.view.ts";

const LIMITS = { warn: 15, max: 30 };
const base: DivisionView = {
  id: "frontend", name: "Frontend", purpose: "Screens", manager: "manager", agent: "frontend-manager", implicit: false,
  roster: ["architect", "coder", "tester"], rules: "", scope: "", labels: {}, template: "frontend", icon: null, color: null, scope_missing: false, warning: null, projects: [],
};
const card = (d: DivisionView, write = true) =>
  renderToStaticMarkup(<DivisionCard division={d} limits={LIMITS} write={write} editing={false} onEdit={() => {}} onDelete={() => {}} />);

describe("DivisionCard", () => {
  test("shows purpose, roster faces, the count against the limit and Start manager", () => {
    const html = card(base);
    expect(html).toContain("Screens");
    expect(html).toContain("3 agents (limit 30)");
    expect(html.match(/data-avatar=/g)).toHaveLength(3);
    expect(html).toContain("Start manager");
  });
  test("Default has no Edit and no Delete; a normal division has both", () => {
    const def = card({ ...base, id: "default", name: "Default", implicit: true, agent: "manager" });
    expect(def).toContain("Start manager");
    expect(def).not.toContain("Delete");
    expect(def).not.toContain("Edit");
    const own = card(base);
    expect(own).toContain("Delete");
    expect(own).toContain("Edit");
    expect(card(base, false)).not.toContain("Delete");
  });
  test("a security division shows team colours and the missing-scope warning", () => {
    const html = card({ ...base, id: "sec", name: "Security", template: "security", roster: ["pentester", "reviewer"], labels: { pentester: "red", reviewer: "white" }, scope_missing: true });
    expect(html).toContain("red team");
    expect(html).toContain("white team");
    expect(html).toContain("red-team agents get no work");
    expect(card(base)).not.toContain("get no work");
  });
});

describe("hire dialog body", () => {
  const preview = {
    name: "p-auditor", tools: [{ name: "Read", risk: "normal" as const }, { name: "Bash", risk: "high" as const }],
    dropped: ["hooks", "weird (unknown)"], droppedTools: ["Foo"], promptWords: 12,
  };
  test("marks Bash as high risk and lists what is not copied", () => {
    const html = renderToStaticMarkup(<HirePreviewBody preview={preview} />);
    expect(html).toMatch(/danger[^>]*>[^<]*<span[^>]*>Bash/);
    expect(html).not.toMatch(/danger[^>]*>[^<]*<span[^>]*>Read/);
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
  test("Divisions sits under Work and its page belongs to its nav item", () => {
    expect(NAV_GROUPS.find((g) => g.id === "work")!.items.map((i) => i.path)).toContain("/divisions");
    expect(activeNav("/divisions")).toBe("/divisions");
    expect(crumbs("/divisions")).toEqual([{ label: "Divisions" }]);
  });
  test("ids and roster text", () => {
    expect(idFromName("Data Team!")).toBe("data-team");
    expect(idFromName("123")).toBe("");
    expect(rosterText(1, LIMITS)).toBe("1 agent (limit 30)");
    expect(rosterText(16, LIMITS)).toContain("over the 15 we recommend");
  });
});
