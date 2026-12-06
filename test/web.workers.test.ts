import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { WorkerStatus, WorkerView } from "../src/host/workers.types.ts";
import { StopAllDialog } from "../src/web/components/manager.session.worker.list.tsx";
import { LiveWorkers } from "../src/web/components/manager.session.worker.list.tsx";
import { callThenRefresh, createWorkerSync, fetchWorkers, refreshWorkers } from "../src/web/components/manager.session.worker.sync.ts";
import { WorkerRow, isBad, resultText, stopAllText } from "../src/web/components/manager.session.worker.row.tsx";
import { TeamPanel } from "../src/web/components/manager.team.tsx";
import { emptyView, setWorkerViews, touchesWorkers, withWorkerViews } from "../src/web/components/manager.session.model.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { ManagersApiError } from "../src/web/lib/managers.client.ts";
import { listWorkers, stopAllWorkers, workerAction, workerErrorText, type WorkerOutcome } from "../src/web/lib/workers.client.ts";

// test-only fixtures
const w = (over: Partial<WorkerView> = {}): WorkerView => ({
  taskId: "t1", agentId: "a1", type: "wkr-ui", description: "Build <b>the</b> rail", status: "running", by: null,
  startedAt: new Date(Date.now() - 5 * 60_000).toISOString(), lastTool: "Edit", unsafe: false, transcriptPath: null, ...over,
});
const noop = () => {};
const row = (over: Partial<WorkerView> = {}, readOnly = false) =>
  renderToStaticMarkup(createElement("ul", null, createElement(WorkerRow, { worker: w(over), readOnly, busy: false, onAct: noop })));
const has = (html: string, label: string) => new RegExp(`>${label}</button>`).test(html);

describe("worker rows", () => {
  test("a row shows type, description as text, badge, who, last tool and age", () => {
    const html = row({ status: "paused", by: "owner" });
    expect(html).toContain("wkr-ui");
    expect(html).toContain("Build &lt;b&gt;the&lt;/b&gt; rail");
    expect(html).not.toContain("<b>the</b>");
    expect(html).toContain("paused");
    expect(html).toContain("by owner");
    expect(html).toContain("Edit");
    expect(html).toMatch(/[45]m ago/); // useNow is a cached clock, so the age can read one minute short
  });

  test("buttons follow the status", () => {
    const running = row();
    expect([has(running, "Pause"), has(running, "Stop"), has(running, "Resume")]).toEqual([true, true, false]);
    const paused = row({ status: "paused", by: "manager" });
    expect([has(paused, "Pause"), has(paused, "Resume"), has(paused, "Stop")]).toEqual([false, true, true]);
    const stoppedOwner = row({ status: "stopped", by: "owner" });
    expect([has(stoppedOwner, "Resume"), has(stoppedOwner, "Stop")]).toEqual([true, false]);
    for (const s of ["completed", "failed", "stopped"] as WorkerStatus[]) expect(row({ status: s, by: null })).not.toContain("<button");
  });

  test("stopping reads as stopping... with no buttons; a host-stopped worker offers Resume", () => {
    const stopping = row({ status: "stopping", by: "host" });
    expect(stopping).toContain("stopping…");
    expect(stopping).not.toContain("<button");
    const stopped = row({ status: "stopped", by: "host" });
    expect([has(stopped, "Resume"), has(stopped, "Stop")]).toEqual([true, false]);
    expect(stopped).toContain("by host");
  });

  test("unsafe disables Stop, shows the git badge and Force stop", () => {
    const html = row({ unsafe: true });
    expect(html).toContain("in git op");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Stop<\/button>/);
    expect(has(html, "Force stop")).toBe(true);
    expect(row()).not.toContain("Force stop");
  });

  test("read-only shows no buttons", () => {
    expect(row({ unsafe: true }, true)).not.toContain("<button");
  });

  test("refused results carry the reason", () => {
    expect(resultText({ taskId: "t1", outcome: "refused", reason: "in git op" })).toBe("Refused: in git op");
    expect(resultText({ taskId: "t1", outcome: "paused" })).toBe("Paused");
  });

  test("error outcomes read as failures with the error name, and count in the stop-all summary", () => {
    expect(resultText({ taskId: "t1", outcome: "error", reason: "EPERM" })).toBe("Failed: EPERM");
    expect(resultText({ taskId: "t1", outcome: "error" })).toBe("Failed");
    expect(isBad({ taskId: "t1", outcome: "error" })).toBe(true);
    expect(isBad({ taskId: "t1", outcome: "stopped" })).toBe(false);
    const r = (taskId: string, outcome: WorkerOutcome) => ({ taskId, outcome });
    expect(stopAllText([r("a", "stopped"), r("b", "stopped"), r("c", "error")])).toBe("Stopped 2, stopping 0, refused 0, failed 1");
    expect(stopAllText([r("a", "stopped"), r("b", "stopped"), r("c", "stopping")])).toBe("Stopped 2, stopping 1, refused 0, failed 0");
    expect(isBad({ taskId: "t1", outcome: "stopping" })).toBe(false);
  });
});

describe("workers panel", () => {
  const rail = (workerViews: WorkerView[] | null, workers = [] as never[]) =>
    renderToStaticMarkup(createElement(TeamPanel, { workers, workerViews, tools: {}, readOnly: false, manager: {
      id: "m1", cwd: "/a/b", projectKey: "k", brainKey: "k", agent: "manager", mode: "chat", pinned: false, status: "waiting", transcriptPath: null, createdAt: "2026-11-28T10:00:00Z", lastEventAt: null, pid: 1, exit: null, restarts: [],
    } }));

  test("status workers render with Stop all in the header", () => {
    const html = rail([w(), w({ taskId: "t2", status: "completed" })]);
    expect(html).toContain("wkr-ui");
    expect(has(html, "Stop all workers")).toBe(true);
    expect(html).toContain("1 running worker");
  });

  test("falls back to the Agent-call derivation when the host sent no workers", () => {
    const html = rail(null, [{ parentToolUseId: "p1", count: 2, kinds: { assistant: 2 } }] as never);
    expect(html).toContain("2 events");
    expect(html).not.toContain("Stop all");
  });

  test("withWorkerViews takes an array and keeps the old value otherwise", () => {
    const v = withWorkerViews(emptyView(), { workers: [w()] });
    expect(v.workerViews).toHaveLength(1);
    expect(withWorkerViews(v, {}).workerViews).toHaveLength(1);
    expect(emptyView().workerViews).toBeNull();
  });

  test("read-only panel has no Stop all and no buttons", () => {
    const html = renderToStaticMarkup(createElement(LiveWorkers, { managerId: "m1", workers: [w({ unsafe: true })], readOnly: true }));
    expect(html).not.toContain("<button");
  });

  test("Stop all lists the unsafe workers and offers Force", () => {
    const html = renderToStaticMarkup(createElement(StopAllDialog, { workers: [w(), w({ taskId: "t2", description: "Rebase main", unsafe: true })], busy: false, onConfirm: noop, onCancel: noop }));
    expect(html).toContain("2 running workers");
    expect(html).toContain("Rebase main");
    expect(html).toContain("Force");
    const safe = renderToStaticMarkup(createElement(StopAllDialog, { workers: [w()], busy: false, onConfirm: noop, onCancel: noop }));
    expect(safe).not.toContain("Force");
  });

  test("501 reads as a terminal hint", () => {
    expect(workerErrorText(new ManagersApiError("POST", "/x", 501, "no host control"))).toBe("This manager runs in a terminal; stop workers there.");
    expect(workerErrorText(new ManagersApiError("POST", "/x", 409, "unsafe"))).toContain("unsafe");
  });
});

describe("workers client", () => {
  const realFetch = globalThis.fetch;
  let calls: { url: string; init: RequestInit }[];
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
  beforeEach(() => {
    calls = [];
    resetSession();
    globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
      calls.push({ url, init });
      return url === "/api/session" ? json({ write: true, token: "tok" }) : json({ results: [] });
    }) as unknown as typeof fetch;
  });
  afterEach(() => { globalThis.fetch = realFetch; resetSession(); });

  test("stop-all sends the token and confirm:true as JSON", async () => {
    await stopAllWorkers("m 1", true);
    const c = calls.find((x) => x.url === "/api/managers/m%201/workers/stop-all")!;
    expect((c.init.headers as Record<string, string>)["X-CM-Token"]).toBe("tok");
    expect((c.init.headers as Record<string, string>)["Content-Type"]).toBe("application/json");
    expect(JSON.parse(String(c.init.body))).toEqual({ confirm: true, force: true });
  });

  test("a row action posts to its verb with force only when set", async () => {
    await workerAction("m1", "t1", "pause");
    await workerAction("m1", "t1", "stop", true);
    const bodies = calls.filter((x) => x.url.startsWith("/api/managers/m1/workers/t1/")).map((x) => [x.url, JSON.parse(String(x.init.body))]);
    expect(bodies).toEqual([["/api/managers/m1/workers/t1/pause", {}], ["/api/managers/m1/workers/t1/stop", { force: true }]]);
  });
});

describe("live worker sync", () => {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const feed = (n: { calls: number }, list: WorkerView[]) => (async () => { n.calls++; return { workers: list }; }) as unknown as typeof listWorkers;

  test("task events trigger one refetch, and a burst inside the window still triggers one", async () => {
    const n = { calls: 0 };
    const got: WorkerView[][] = [];
    const sync = createWorkerSync("m1", (l) => got.push(l), 20, feed(n, [w()]));
    sync.poke(); sync.poke(); sync.poke();
    expect(n.calls).toBe(0);
    await wait(60);
    expect(n.calls).toBe(1);
    expect(got).toHaveLength(1);
    sync.poke();
    await wait(60);
    expect(n.calls).toBe(2);
  });

  test("a steady stream still refetches once the max wait passes", async () => {
    const n = { calls: 0 };
    const sync = createWorkerSync("m-max", noop, 30, feed(n, []), 80);
    const tick = setInterval(() => sync.poke(), 10); // always inside the 30 ms window: trailing debounce alone never fires
    sync.poke();
    await wait(200);
    clearInterval(tick);
    sync.cancel();
    expect(n.calls).toBeGreaterThanOrEqual(1);
  });

  test("a stale response never overwrites a newer one", async () => {
    const got: string[] = [];
    const slow = (async () => { await wait(40); return { workers: [w({ taskId: "old" })] }; }) as unknown as typeof listWorkers;
    const fast = (async () => ({ workers: [w({ taskId: "new" })] })) as unknown as typeof listWorkers;
    const onWorkers = (l: WorkerView[]) => got.push(l[0]!.taskId);
    const first = fetchWorkers("m-seq", onWorkers, slow);
    await fetchWorkers("m-seq", onWorkers, fast);
    await first;
    expect(got).toEqual(["new"]);
  });

  test("an action that succeeded but whose refetch failed still reports success, with a note", async () => {
    const down = (async () => { throw new Error("host down"); }) as unknown as typeof listWorkers;
    const got: WorkerView[][] = [];
    const r = await callThenRefresh(async () => ({ results: [{ taskId: "t1", outcome: "stopped" as const }] }), "m-run", (l) => got.push(l), down);
    expect(r.results[0]!.outcome).toBe("stopped");
    expect(r.note).toContain("couldn't refresh");
    expect(got).toEqual([]);
    await expect(callThenRefresh(async () => { throw new Error("boom"); }, "m-run", noop, down)).rejects.toThrow("boom");
  });

  test("cancel drops a pending refetch and a failing host never throws", async () => {
    const n = { calls: 0 };
    const sync = createWorkerSync("m1", noop, 20, feed(n, []));
    sync.poke(); sync.cancel();
    await wait(50);
    expect(n.calls).toBe(0);
    const got: WorkerView[][] = [];
    await refreshWorkers("m1", (l) => got.push(l), (async () => { throw new Error("host down"); }) as unknown as typeof listWorkers);
    expect(got).toEqual([]);
  });

  test("only task, turn_end and Agent/Task calls starting or returning touch workers", () => {
    const tools = { a: { name: "Agent" }, b: { name: "Read" } };
    const ev = (e: object) => e as never;
    expect(touchesWorkers(ev({ type: "task" }), tools)).toBe(true);
    expect(touchesWorkers(ev({ type: "turn_end" }), tools)).toBe(true);
    expect(touchesWorkers(ev({ type: "tool_result", toolUseId: "a" }), tools)).toBe(true);
    expect(touchesWorkers(ev({ type: "tool_result", toolUseId: "b" }), tools)).toBe(false);
    expect(touchesWorkers(ev({ type: "message", toolUses: [{ id: "c", name: "Read" }] }), tools)).toBe(false);
    // A foreground worker has no task event: its start is the Agent call itself.
    expect(touchesWorkers(ev({ type: "message", toolUses: [{ id: "c", name: "Agent" }] }), tools)).toBe(true);
  });

  test("mount refetch lands in the parent, and a remounted rail shows the parent's new state", async () => {
    let view = withWorkerViews(emptyView(), { workers: [w()] });
    await refreshWorkers("m1", (l) => { view = setWorkerViews(view, l); }, feed({ calls: 0 }, [w({ status: "stopped", by: "owner" })]));
    const html = renderToStaticMarkup(createElement(LiveWorkers, { managerId: "m1", workers: view.workerViews!, readOnly: false }));
    expect(html).toContain("0 running workers");
    expect(html).toContain("stopped");
  });
});
