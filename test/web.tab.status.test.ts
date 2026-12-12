import { expect, test } from "bun:test";
import { FRAME_MS, runTab, startFrames } from "../src/web/lib/tab.status.loop.ts";
import { countLegible, drawIcon, type Ctx } from "../src/web/lib/tab.status.icon.ts";
import { tabState, tabStatus, titleFor } from "../src/web/lib/tab.status.ts";
import type { InboxItem } from "../src/web/lib/managers.inbox.ts";
import type { ManagerRow } from "../src/server/managers.types.ts";

const ZERO = { working: 0, approvals: 0, questions: 0, errors: 0 };
const NOW = Date.parse("2026-12-12T00:00:00Z");
const row = (id: string, o: Partial<ManagerRow> = {}) => ({ id, status: "waiting", createdAt: "2026-12-11T00:00:00Z", lastEventAt: "2026-12-11T23:59:00Z", ...o }) as ManagerRow;
const item = (kind: InboxItem["kind"], id: string) => ({ kind, id, managerId: id, title: "", createdAt: "", action: { verb: "open", label: "" } }) as InboxItem;

test("tabStatus: idle, working count, needs beats working, red beats amber", () => {
  expect(tabStatus(ZERO)).toEqual({ mode: "idle", count: 0 });
  expect(tabStatus({ ...ZERO, working: 3 })).toEqual({ mode: "working", count: 3 });
  expect(tabStatus({ ...ZERO, working: 3, approvals: 1 })).toEqual({ mode: "needs", count: 1, severity: "amber" });
  expect(tabStatus({ ...ZERO, questions: 2 }).severity).toBe("amber");
  expect(tabStatus({ ...ZERO, working: 1, approvals: 2, errors: 1 })).toEqual({ mode: "needs", count: 3, severity: "red" });
});

test("tabState reads the sidebar's working test, the inbox and errored managers", () => {
  const rows = [row("a", { status: "working" }), row("b", { status: "waiting", workers: 2 }), row("c"), row("d", { status: "exited", exit: { reason: "crash" } as never })];
  const s = tabState([item("approval", "x"), item("policy", "y"), item("manager", "c")], rows, NOW);
  expect(s).toEqual({ working: 2, approvals: 2, questions: 1, errors: 1 });
});

test("titleFor", () => {
  expect(titleFor({ mode: "idle", count: 0 }, "claude-manager")).toBe("claude-manager");
  expect(titleFor({ mode: "working", count: 3 }, "claude-manager")).toBe("(3) working · claude-manager");
  expect(titleFor({ mode: "needs", count: 2, severity: "red" }, "claude-manager")).toBe("! Needs you · claude-manager");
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
