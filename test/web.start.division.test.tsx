import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { DivisionChoices } from "../src/server/managers.types.ts";
import { DivisionSelect } from "../src/web/components/division.select.tsx";
import { initialDivision, lastDivision, rememberDivision, startTarget } from "../src/web/lib/division.choice.ts";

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
    expect(html).toContain("max-sm:h-touch"); // 44 px tap target on phones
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
