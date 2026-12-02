import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { DivisionChoices, ManagerRow } from "../src/server/managers.types.ts";
import { DivisionSelect } from "../src/web/components/division.select.tsx";
import { initialDivision, lastDivision, rememberDivision, startTarget } from "../src/web/lib/division.choice.ts";
import { deliver, emptyDraft, NEW, reduceDraft, type Draft, type DraftAction, type SendDeps } from "../src/web/lib/home.draft.ts";

// test-only fixtures
const choices: DivisionChoices = { divisions: [{ id: "frontend", name: "Frontend", roster: ["coder"] }, { id: "docs", name: "Docs", roster: ["writer"] }] };
const none: DivisionChoices = { divisions: [] };

/** An in-memory localStorage, as the browser has one; removed after each test. */
function fakeStorage() {
  const m = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
}
afterEach(() => { delete (globalThis as { localStorage?: unknown }).localStorage; });

describe("division select", () => {
  test("Default comes first, then the divisions; the value is selected", () => {
    const html = renderToStaticMarkup(<DivisionSelect choices={choices} value="docs" onChange={() => {}} />);
    expect([...html.matchAll(/<option value="([^"]+)"/g)].map((m) => m[1])).toEqual(["default", "frontend", "docs"]);
    expect(html).toMatch(/<option value="docs" selected/);
    expect(html).toContain("h-11 "); // 44 px tap target on phones
  });
  test("nothing renders without explicit divisions or before they load", () => {
    expect(renderToStaticMarkup(<DivisionSelect choices={none} value="default" onChange={() => {}} />)).toBe("");
    expect(renderToStaticMarkup(<DivisionSelect choices={undefined} value={undefined} onChange={() => {}} />)).toBe("");
  });
});

describe("remembered division", () => {
  test("the last division of a folder wins over the project default; a deleted one is ignored", () => {
    fakeStorage();
    const withDefault: DivisionChoices = { ...choices, projectDefault: "docs" };
    expect(initialDivision(withDefault, "/w/app")).toBe("docs");
    rememberDivision("/w/app", "frontend");
    expect(lastDivision("/w/app")).toBe("frontend");
    expect(initialDivision(withDefault, "/w/app")).toBe("frontend");
    expect(initialDivision(withDefault, "/w/other")).toBe("docs");
    rememberDivision("/w/app", "gone");
    expect(initialDivision(withDefault, "/w/app")).toBe("docs");
    rememberDivision("/w/app", "default");
    expect(initialDivision(withDefault, "/w/app")).toBe("default");
    expect(initialDivision(choices, "/w/new")).toBe("default");
  });
  test("blocked storage does not throw", () => {
    expect(lastDivision("/w/app")).toBeNull();
    expect(() => rememberDivision("/w/app", "docs")).not.toThrow();
    expect(initialDivision(choices, "/w/app")).toBe("default");
  });
});

describe("what a start sends", () => {
  test("a typed agent wins; the manager agent plus a division sends the division; no division sends the agent as before", () => {
    expect(startTarget("manager", "frontend")).toEqual({ division: "frontend" });
    expect(startTarget("  ", "default")).toEqual({ division: "default" });
    expect(startTarget("reviewer", "frontend")).toEqual({ agent: "reviewer" });
    expect(startTarget("manager", undefined)).toEqual({ agent: "manager" });
  });
});

describe("Home first manager", () => {
  const row = { id: "n1", cwd: "/w/app", projectKey: "k", brainKey: "k", agent: "frontend-manager", mode: "chat", pinned: false, status: "waiting", transcriptPath: null, createdAt: "", lastEventAt: null, pid: null, exit: null, restarts: [] } as ManagerRow;
  const run = (d: Draft, ...as: DraftAction[]) => as.reduce(reduceDraft, d);
  const go = async (d: Draft) => {
    const started: unknown[] = [];
    const deps: SendDeps = { list: async () => ({ managers: [] }), start: async (o) => (started.push(o), row), post: async () => undefined };
    await deliver(d, (id) => id, () => undefined, deps);
    return started;
  };
  const first = (division?: string) => run(emptyDraft(), { type: "targets", ids: [] }, { type: "cwd", cwd: "/w/app" }, { type: "division", division }, { type: "type", text: "go" });

  test("the picked division is sent to start and remembered for the folder", async () => {
    fakeStorage();
    expect(first("frontend").target).toBe(NEW);
    expect(await go(first("frontend"))).toEqual([{ cwd: "/w/app", division: "frontend" }]);
    expect(lastDivision("/w/app")).toBe("frontend");
  });
  test("without divisions the start is exactly as before", async () => {
    expect(await go(first(undefined))).toEqual([{ cwd: "/w/app" }]);
  });
  test("the division is fixed while the folder is locked (text typed) and while busy", () => {
    expect(run(first("docs"), { type: "division", division: "frontend" }).division).toBe("docs");
    expect(run(emptyDraft(), { type: "division", division: "docs" }).division).toBe("docs");
  });
});
