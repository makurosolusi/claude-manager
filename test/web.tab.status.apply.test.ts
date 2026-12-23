import { expect, spyOn, test } from "bun:test";
import { applyTabStatus, LOGO_URL, restoreTab, type TabEnv } from "../src/web/lib/tab.status.apply.ts";

const noop = (o: Record<string, unknown>) => new Proxy(o, { get: (t, k: string) => (k in t ? t[k] : () => {}), set: () => true });

function env(over: Partial<TabEnv> = {}) {
  const icons: string[] = [];
  const titles: string[] = [];
  const e: TabEnv = {
    base: "claude-manager",
    setTitle: (t) => titles.push(t),
    setIcon: (href) => icons.push(href),
    context: () => noop({ canvas: { toDataURL: () => "data:image/png;base64,x" } }) as never,
    logo: () => null,
    ...over,
  };
  return { e, icons, titles };
}

test("restoreTab (unmount) puts the base title and the plain logo back", () => {
  const { e, icons, titles } = env();
  const stop = applyTabStatus({ mode: "needs", count: 1, severity: "amber" }, true, e);
  stop();
  restoreTab(e);
  expect(titles.at(-1)).toBe("claude-manager");
  expect(icons.at(-1)).toBe(LOGO_URL);
});

test("a canvas failure warns and falls back to the plain logo, and the loop stops", () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  const { e, icons } = env({ context: () => noop({ canvas: { toDataURL: () => { throw new Error("SecurityError"); } } }) as never });
  const stop = applyTabStatus({ mode: "needs", count: 2, severity: "red" }, false, e);
  expect(icons).toEqual([LOGO_URL]);
  expect(warn).toHaveBeenCalledTimes(1);
  expect(String(warn.mock.calls[0]![0])).toContain("SecurityError");
  stop();
  warn.mockRestore();
});

test("idle uses the plain logo without a canvas", () => {
  const { e, icons } = env({ context: () => { throw new Error("must not be called"); } });
  applyTabStatus({ mode: "idle", count: 0 }, false, e);
  expect(icons).toEqual([LOGO_URL]);
});
