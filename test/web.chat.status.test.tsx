import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { mapTask } from "../src/host/chat.events.tasks.ts";
import type { ChangeEntry } from "../src/host/shadow.types.ts";
import type { WorkerView } from "../src/host/workers.types.ts";
import { emptyView, reduceView } from "../src/web/components/manager.session.model.tsx";
import { ActivityStrip } from "../src/web/components/workspace.activity.tsx";
import { CLAUDE_SPEAKER } from "../src/web/lib/workspace.persona.ts";
import { liveShells, SHELL_STALE_MS, shellLabel } from "../src/web/lib/workspace.background.ts";
import { recapOf } from "../src/web/lib/workspace.turn.ts";
import { agentCall, reg, result } from "./workers.registry.fixture.ts";

// Owner order 2026-12-12 item (5): the sidebar spun while the chat said "2 bots done", a worker showed 0s, the recap repeated itself.

const MAX = CLAUDE_SPEAKER; // test-only
const T0 = Date.parse("2026-12-12T08:00:00.000Z"); // test-only

describe("bug 1: a spinning chat names what runs (background shell)", () => {
  test("the host passes a shell's command and kind through, and leaves an Agent's task event as it was", () => {
    const shell = mapTask({ task_id: "b1", task_type: "local_bash", description: "bun test" }, "started");
    expect(shell).toMatchObject({ type: "task", phase: "started", taskId: "b1", kind: "local_bash", description: "bun test" });
    const agent = mapTask({ task_id: "a1", task_type: "local_agent", description: "Plan" }, "started");
    expect(agent).not.toHaveProperty("kind");
    expect(agent).not.toHaveProperty("description");
  });

  test("a started shell is kept with the host's start time, an ended one leaves, an Agent task is never a shell", () => {
    let v = reduceView(emptyView(), { type: "task", phase: "started", taskId: "b1", kind: "local_bash", description: "bun test", at: T0 });
    expect(v.shells).toEqual([{ taskId: "b1", label: "running bun test", since: T0 }]);
    v = reduceView(v, { type: "task", phase: "started", taskId: "a1", kind: "local_agent", description: "Cody", at: T0 + 1 });
    expect(v.shells).toHaveLength(1);
    v = reduceView(v, { type: "task", phase: "notification", taskId: "b1", status: "completed", at: T0 + 5000 });
    expect(v.shells).toEqual([]);
  });

  test("the strip says what runs and for how long instead of 'done'; a shell whose end was never seen stops counting", () => {
    const shells = [{ taskId: "b1", label: shellLabel("bun test"), since: Date.now() - 125_000 }];
    const html = renderToStaticMarkup(<ActivityStrip speaker={MAX} live mood="waiting" label="Waiting on a background command" bots={[]} shells={shells} summary="2 bots · 4m 12s" outcome="done" />);
    expect(html).toContain("running bun test");
    expect(html).toContain("Background commands");
    expect(html).toMatch(/2m 0\ds/);
    expect(html).not.toContain("2 bots");
    expect(liveShells([{ taskId: "x", label: "running x", since: T0 }], T0 + SHELL_STALE_MS + 1)).toEqual([]);
  });
});

describe("bug 2: a launched background worker is running, not done after 0s", () => {
  test("the 'Async agent launched successfully' receipt (an Agent call without run_in_background) keeps it running with no end time", () => {
    const { r } = reg();
    r.onEvent(agentCall("toolu_a1", { subagent_type: "coder", description: "Fix it", prompt: "p" }));
    r.onEvent(result("toolu_a1", "Async agent launched successfully. agentId: ac1b0b42ad80c1e12 (internal ID). The agent is working in the background."));
    const w = r.list()[0]!;
    expect(w.status).toBe("running");
    expect(w.endedAt).toBeUndefined();
    r.onEvent({ type: "task", phase: "notification", taskId: "ac1b0b42ad80c1e12", toolUseId: "toolu_a1", status: "completed" });
    expect(r.list()[0]).toMatchObject({ status: "completed", startedAt: "2026-11-28T10:00:00.000Z" });
  });
});

describe("bug 3: the team recap says each worker once", () => {
  const w = (taskId: string, over: Partial<WorkerView> = {}): WorkerView => ({ taskId, agentId: taskId, type: "coder", description: "", status: "completed", by: null, startedAt: "2026-12-12T07:00:00.000Z", lastTool: null, unsafe: false, transcriptPath: null, ...over });
  const entry = (taskId: string, n: number): ChangeEntry => ({ id: `task:${taskId}`, files: Array.from({ length: n }, (_, i) => ({ path: `f${i}.ts` })) }) as never;

  test("the same worker listed twice counts once", () => {
    expect(recapOf([w("t1"), w("t1")], [entry("t1", 61)]).map((r) => [r.nick, r.files])).toEqual([["Cody", 61]]);
  });

  test("three coders that ran side by side stay three items (each opens its own worker), other bots stay", () => {
    const ws = [w("t1"), w("t2"), w("t3"), w("t4", { type: "tester" })];
    const entries = [entry("t1", 61), entry("t2", 61), entry("t3", 61)];
    expect(recapOf(ws, entries).map((r) => [r.taskId, r.nick, r.outcome, r.files])).toEqual([["t1", "Cody", "ok", 61], ["t2", "Cody", "ok", 61], ["t3", "Cody", "ok", 61], ["t4", "Tess", "ok", 0]]);
  });
});
