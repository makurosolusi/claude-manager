import { afterEach, beforeEach, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { setCompanionMinimized } from "../src/web/components/companion.layer.tsx";
import { CentralItem, WorkingMenu } from "../src/web/components/presence.menu.tsx";

const memory = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) }; };
const g = globalThis as Record<string, unknown>;
const saved = { localStorage: g.localStorage, window: g.window };
beforeEach(() => { g.localStorage = memory(); g.window = { dispatchEvent: () => true }; setCompanionMinimized(false); });
afterEach(() => { g.localStorage = saved.localStorage; g.window = saved.window; });

const row = (id: string, over: Record<string, unknown> = {}) => ({ id, agent: "manager", status: "working", workers: 0, cwd: "/p", exit: null, lastEventAt: null, createdAt: "2026-12-05T11:00:00Z", ...over }) as never;

test("the managers menu lists Central first, by its name, linking to its chat", () => {
  const html = renderToStaticMarkup(<WorkingMenu managers={[row("m1"), row("c1", { central: true, agent: "central" })]} />);
  expect(html.indexOf("Central")).toBeGreaterThan(-1);
  expect(html.indexOf("Central")).toBeLessThan(html.indexOf("All managers"));
  expect(html).toMatch(/^<div[^>]*><div class="border-b py-1"><a href="#\/workspace\?chat=c1"/);
});

test("while the companion is minimized Central's row offers to show it again, even with no Central yet", () => {
  setCompanionMinimized(true);
  const html = renderToStaticMarkup(<WorkingMenu managers={[row("c1", { central: true, agent: "central" })]} />);
  expect(html).toContain("Show companion");
  expect(html).not.toContain('href="#/workspace?chat=c1"');
  expect(renderToStaticMarkup(<CentralItem central={null} minimized />)).toContain("Show companion");
});

test("no Central and the companion shown: no Central row", () => {
  expect(renderToStaticMarkup(<CentralItem central={null} minimized={false} />)).toBe("");
  expect(renderToStaticMarkup(<WorkingMenu managers={[row("m1")]} />)).not.toContain("Central");
});
