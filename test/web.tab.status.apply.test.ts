import { expect, spyOn, test } from "bun:test";
import { applyTabStatus, LOGO_URL, restoreTab, type TabEnv } from "../src/web/lib/tab.status.apply.ts";
import { isTabError, tabState } from "../src/web/lib/tab.status.ts";
import type { ManagerRow } from "../src/server/managers.types.ts";
import type { InboxItem } from "../src/web/lib/managers.inbox.ts";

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

const NOW = Date.parse("2026-12-12T12:00:00Z");
const m = (id: string, o: Record<string, unknown> = {}) => ({ id, status: "waiting", createdAt: "2026-12-10T00:00:00Z", lastEventAt: "2026-12-12T11:59:00Z", ...o }) as unknown as ManagerRow;
const item = (kind: string, managerId: string) => ({ kind, id: managerId + kind, managerId }) as unknown as InboxItem;

test("a recent crash is red, an old one is not, a failed turn is red, stuck is not", () => {
  expect(isTabError(m("a", { status: "exited", exit: { reason: "crash", at: "2026-12-12T10:00:00Z" } }), NOW)).toBe(true);
  expect(isTabError(m("a", { status: "exited", exit: { reason: "crash", at: "2026-12-01T10:00:00Z" } }), NOW)).toBe(false);
  expect(isTabError(m("a", { lastTurnOk: false, lastError: { class: "api", message: "x", at: "2026-12-12T11:00:00Z" } }), NOW)).toBe(true);
  expect(isTabError(m("a", { status: "stuck" }), NOW)).toBe(false);
});

test("a manager with an approval and an error counts once, as an error", () => {
  const crashed = m("a", { status: "exited", exit: { reason: "crash", at: "2026-12-12T10:00:00Z" } });
  expect(tabState([item("approval", "a"), item("manager", "a")], [crashed], NOW)).toEqual({ working: 0, approvals: 0, questions: 0, errors: 1 });
});
