import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { WorkerView } from "../src/host/workers.types.ts";
import { TeamStrip } from "../src/web/components/activity.team.tsx";
import { SlimDetail, dismisses, slimLabel } from "../src/web/components/activity.team.compact.tsx";
import { runningWidgetShown } from "../src/web/lib/dock.running.ts";

const speaker = { nickname: "Max", name: "manager" } as never;
const w = (taskId: string, o: Partial<WorkerView> = {}): WorkerView => ({
  taskId, agentId: null, type: "coder", description: `Task ${taskId}`, status: "running", by: null, startedAt: new Date().toISOString(),
  lastTool: null, unsafe: false, transcriptPath: null, ...o,
});
const base = { speaker, live: true, mood: "waiting" as const, label: "Waiting on 1 bot", pool: [], entries: [], onOpenChanges: () => {} };
const strip = (compact: "slim" | "alert", workers: WorkerView[]) => renderToStaticMarkup(createElement(TeamStrip, { ...base, workers, compact }));

describe("runningWidgetShown", () => {
  test("only a docked open dock with the Running widget visible and expanded", () => {
    expect(runningWidgetShown(true, [], [])).toBe(true);
    expect(runningWidgetShown(false, [], [])).toBe(false);
    expect(runningWidgetShown(true, ["running"], [])).toBe(false);
    expect(runningWidgetShown(true, [], ["running"])).toBe(false);
    expect(runningWidgetShown(true, ["notes"], ["work"])).toBe(true);
  });
});

describe("compact team strip", () => {
  test("widget visible: a working team draws nothing above the composer", () => {
    expect(strip("alert", [w("t1")])).toBe("");
  });
  test("a stalled worker still gets a one-line alert with an Open button", () => {
    const out = renderToStaticMarkup(createElement(TeamStrip, { ...base, workers: [w("t1", { stalled: true })], compact: "alert", onOpenWorker: () => {} }));
    expect(out).toContain("seems stuck");
    expect(out).toContain("Open");
  });
  test("a worker waiting on the owner gets the alert too", () => {
    expect(strip("alert", [w("t1", { status: "paused" })])).toContain("is waiting for you");
  });
  test("widget not visible: one slim, collapsed chip, 28 px tall, no worker list", () => {
    const out = strip("slim", [w("t1")]);
    expect(out).toContain("1 working");
    expect(out).toContain('aria-expanded="false"');
    expect(out).toContain("h-7");
    expect(out).not.toContain("Task t1");
    expect(out).not.toContain("Waiting on 1 bot");
  });
  test("phone tap target is 44 px", () => {
    expect(strip("slim", [w("t1")])).toContain("max-sm:h-11");
  });
  test("nothing to say, nothing shown", () => {
    expect(strip("slim", [])).not.toBe("");
    expect(renderToStaticMarkup(createElement(TeamStrip, { ...base, live: false, workers: [], compact: "slim" }))).toBe("");
  });
  test("expanded detail lists the manager state and the workers", () => {
    const out = renderToStaticMarkup(createElement(SlimDetail, { id: "x", p: { ...base, workers: [w("t1")] }, chips: [{ taskId: "t1", role: "coder", nick: "Rita", title: "Task t1", state: "running", lastTool: null, startedAt: new Date().toISOString() }], changes: null, showOutcome: false }));
    expect(out).toContain("Waiting on 1 bot");
    expect(out).toContain("Task t1");
  });
  test("labels and dismissing", () => {
    expect(slimLabel(2, true)).toBe("2 working");
    expect(slimLabel(0, true)).toBe("Working");
    expect(slimLabel(0, false)).toBe("Last turn");
    expect(dismisses("Escape", true)).toBe(true);
    expect(dismisses("a", true)).toBe(false);
    expect(dismisses(null, false)).toBe(true);
    expect(dismisses(null, true)).toBe(false);
  });
});
