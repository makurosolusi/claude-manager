import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { WorkerView } from "../src/host/workers.types.ts";
import { TeamStrip } from "../src/web/components/activity.team.tsx";

const speaker = { nickname: "Max", name: "manager" } as never;
const w = (taskId: string, o: Partial<WorkerView> = {}): WorkerView => ({
  taskId, agentId: null, type: "coder", description: `Task ${taskId}`, status: "running", by: null, startedAt: new Date().toISOString(),
  lastTool: null, unsafe: false, transcriptPath: null, ...o,
});
const base = { speaker, live: true, mood: "waiting" as const, label: "Waiting on 1 bot", pool: [], entries: [], onOpenChanges: () => {} };

describe("TeamStrip", () => {
  test("a chip per worker, a labeled collapsed toggle and a +N chip past four", () => {
    const workers = [1, 2, 3, 4, 5, 6].map((i) => w(`t${i}`, i === 1 ? {} : { status: "completed", endedAt: new Date().toISOString() }));
    const out = renderToStaticMarkup(createElement(TeamStrip, { ...base, workers }));
    expect(out).toContain("Team · 1 working");
    expect(out).toContain('aria-expanded="false"');
    expect(out).toContain("Task t1");
    expect(out).toContain("+2");
    // The fifth and sixth chips live only inside the "+2" popover, after its button.
    expect(out.indexOf("Task t5")).toBeGreaterThan(out.indexOf("2 more workers"));
  });
  test("a finished turn shows what changed with a View changes button", () => {
    const entries = [{ id: "u1", kind: "turn", managerId: "m", turnId: null, at: "x", state: "done", added: 3, removed: 1, files: [{ path: "a.ts", status: "modified", added: 3, removed: 1, binary: false }] }] as never;
    const out = renderToStaticMarkup(createElement(TeamStrip, { ...base, live: false, outcome: "done", summary: "Answered directly", workers: [], entries, lastUserId: "u1" }));
    expect(out).toContain("1 file changed +3 −1");
    expect(out).toContain("View changes");
  });
  test("no data, nothing shown", () => {
    expect(renderToStaticMarkup(createElement(TeamStrip, { ...base, live: false, workers: null }))).toBe("");
  });
});
