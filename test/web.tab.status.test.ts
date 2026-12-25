import { expect, test } from "bun:test";
import { setCurrentLang } from "../src/lang/lang.ts";
import { FRAME_MS, runTab, startFrames } from "../src/web/lib/tab.status.loop.ts";
import { countLegible, drawIcon, type Ctx } from "../src/web/lib/tab.status.icon.ts";
import { tabState, tabStatus, titleFor } from "../src/web/lib/tab.status.ts";
import type { ManagerRow } from "../src/server/managers.types.ts";

const ZERO = { working: 0, needs: 0, danger: false, unread: 0 };
const row = (id: string, o: Partial<ManagerRow> = {}) => ({ id, status: "waiting", createdAt: "2026-12-11T00:00:00Z", lastEventAt: "2026-12-11T23:59:00Z", ...o }) as ManagerRow;
test("tabStatus: idle, working count, needs beats working, red beats amber", () => {
  expect(tabStatus(ZERO)).toEqual({ mode: "idle", count: 0 });
  expect(tabStatus({ ...ZERO, working: 3 })).toEqual({ mode: "working", count: 3 });
  expect(tabStatus({ ...ZERO, working: 3, needs: 1 })).toEqual({ mode: "needs", count: 1, severity: "amber" });
  expect(tabStatus({ ...ZERO, working: 1, needs: 3, danger: true })).toEqual({ mode: "needs", count: 3, severity: "red" });
});

test("tabState takes the one number of the Needs you list and the sidebar's working test; a crash the list does not hold adds nothing", () => {
  const rows = [row("a", { status: "working" }), row("b", { status: "waiting", workers: 2 }), row("c"), row("d", { status: "exited", exit: { reason: "crash" } as never })];
  expect(tabState({ count: 2, view: null }, rows, 1)).toEqual({ working: 2, needs: 2, danger: false, unread: 1 });
  expect(tabState({ count: 1, view: { items: [{ tone: "danger" }] } as never }, [], 0).danger).toBe(true);
});

test("titleFor", () => {
  expect(titleFor({ mode: "idle", count: 0 }, "claude-manager")).toBe("claude-manager");
  expect(titleFor({ mode: "working", count: 3 }, "claude-manager")).toBe("(3) working · claude-manager");
  expect(titleFor({ mode: "needs", count: 2, severity: "red" }, "claude-manager")).toBe("! 2 need you · claude-manager");
  setCurrentLang("id");
  try {
    expect(titleFor({ mode: "needs", count: 3, severity: "amber" }, "claude-manager")).toBe("! 3 menunggu Anda · claude-manager");
  } finally {
    setCurrentLang("en");
  }
});

function fakeTimers() {
  const q = new Map<number, () => void>();
  let next = 1;
  return {
    q,
    setTimer: (fn: () => void) => { q.set(next, fn); return next++; },
    clearTimer: (h: unknown) => { q.delete(h as number); },
    fire: () => { const [id, fn] = [...q][0]!; q.delete(id); fn(); },
  };
}

test("frames run at FRAME_MS while working and stop when stopped (idle)", () => {
  const t = fakeTimers();
  const delays: number[] = [];
  const drawn: number[] = [];
  const stop = startFrames({ draw: (n) => drawn.push(n), setTimer: (fn, ms) => { delays.push(ms); return t.setTimer(fn); }, clearTimer: t.clearTimer });
  t.fire(); t.fire();
  expect(drawn).toEqual([0, 1, 2]);
  expect(delays.every((d) => d === FRAME_MS)).toBe(true);
  stop();
  expect(t.q.size).toBe(0);
  expect(drawn.length).toBe(3);
});

test("no timer is scheduled for idle, needs or reduced motion: one steady frame", () => {
  for (const [mode, reduced] of [["idle", false], ["needs", false], ["working", true]] as const) {
    const t = fakeTimers();
    const drawn: number[] = [];
    runTab(mode, reduced, { draw: (n) => drawn.push(n), ...t });
    expect(drawn).toEqual([0]);
    expect(t.q.size).toBe(0);
  }
  const t = fakeTimers();
  runTab("working", false, { draw: () => {}, ...t });
  expect(t.q.size).toBe(1);
});

test("drawIcon: count only when legible, badge colour follows severity", () => {
  const rec = () => {
    const calls: string[] = [];
    const ctx = new Proxy({ fillStyle: "" } as Record<string, unknown>, {
      get: (o, k: string) => (k in o ? o[k] : (...a: unknown[]) => { calls.push(k === "fillText" ? `fillText:${a[0]}` : k); }),
      set: (o, k: string, v) => { o[k] = v; if (k === "fillStyle") calls.push(`fill=${v}`); return true; },
    }) as unknown as Ctx;
    return { ctx, calls };
  };
  const a = rec(); drawIcon(a.ctx, null, { mode: "needs", count: 3, severity: "red" }, 0);
  expect(a.calls).toContain("fill=#dc2626"); expect(a.calls).toContain("fillText:3");
  const b = rec(); drawIcon(b.ctx, null, { mode: "needs", count: 12, severity: "amber" }, 0);
  expect(b.calls).toContain("fill=#f59e0b"); expect(b.calls.some((c) => c.startsWith("fillText"))).toBe(false);
  expect(countLegible(9)).toBe(true); expect(countLegible(10)).toBe(false);
});
