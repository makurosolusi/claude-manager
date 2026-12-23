// What he waved away is remembered in one way (IMPROVE K15): each place says how long, and the keys already in his browser keep working.
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { HowItWorks } from "../src/web/components/workspace.hero.tsx";
import { dismissedKeys, dismissedMark } from "../src/web/lib/dismissed.ts";
import { isReportRead, markReportRead } from "../src/web/lib/policy.status.ts";

const g = globalThis as { localStorage?: unknown; sessionStorage?: unknown };
const saved = [g.localStorage, g.sessionStorage];
const memory = (m: Map<string, string>) => ({ getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) });
let tab: Map<string, string>;
let browser: Map<string, string>;
beforeEach(() => { g.sessionStorage = memory(tab = new Map()); g.localStorage = memory(browser = new Map()); });
afterEach(() => { [g.localStorage, g.sessionStorage] = saved; });

test("each lasts as long as its call says", () => {
  for (const lasts of ["page", "tab", "browser"] as const) {
    const keys = dismissedKeys(lasts, `k-${lasts}`);
    keys.add("a");
    keys.add("b");
    keys.add("a");
    expect([...keys.all()]).toEqual(["a", "b"]);
    expect([keys.has("a"), keys.has("c")]).toEqual([true, false]);
  }
  expect([...tab]).toEqual([["k-tab", '["a","b"]']]);
  expect([...browser]).toEqual([["k-browser", '["a","b"]']]);
});

test("another key, an unreadable list and one that is no list mean nothing is dismissed", () => {
  tab.set("broken", "{not json");
  tab.set("number", "5");
  for (const key of ["other", "broken", "number"]) expect(dismissedKeys("tab", key).all().size).toBe(0);
});

test("blocked storage shows it again and says so once, with the key", () => {
  const no = () => { throw new Error("blocked"); };
  g.localStorage = { getItem: no, setItem: no };
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const mark = dismissedMark("browser", "k");
    expect(mark.set("1")).toBe(false);
    expect(mark.get()).toBeNull();
    expect(warn.mock.calls).toEqual([["could not remember a dismissal (k): blocked"]]);
  } finally { warn.mockRestore(); }
});

test("the strip and the report he dismissed before this stay away", () => {
  expect(renderToStaticMarkup(<HowItWorks />)).toContain("How it works");
  browser.set("cm-workspace-how-dismissed", "1");
  expect(renderToStaticMarkup(<HowItWorks />)).toBe("");
  browser.set("cm.sleep.report.read", "2026-12-22T22:00:00.000Z");
  expect([isReportRead("2026-12-22T22:00:00.000Z"), isReportRead("2026-12-23T22:00:00.000Z")]).toEqual([true, false]);
  expect(markReportRead("2026-12-23T22:00:00.000Z")).toBe(true);
  expect(browser.get("cm.sleep.report.read")).toBe("2026-12-23T22:00:00.000Z");
});
