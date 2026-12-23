import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MANAGERS_DEFAULTS } from "../src/config/config.managers.ts";
import type { UiEvent } from "../src/host/chat.events.ts";
import { workerBusyMaxMs } from "../src/host/manager.lifecycle.ts";
import type { ManagerRegistry } from "../src/host/manager.registry.ts";
import type { WorkerView } from "../src/host/workers.types.ts";
import { toMessage } from "../src/managers/transcript.read.ts";
import { hookBeat, writeBeat } from "../src/policy/heartbeat.ts";
import { emptyView, reduceView, touchesWorkers } from "../src/web/components/manager.session.model.tsx";
import { ActivityStrip } from "../src/web/components/workspace.activity.tsx";
import { DelegatedCard } from "../src/web/components/workspace.delegation.tsx";
import { chatGlyph, workingLabel } from "../src/web/components/workspace.projects.row.tsx";
import { TeamView } from "../src/web/components/workspace.team.tsx";
import { fetchLiveWorkers, workingFor } from "../src/web/lib/agents.live.ts";
import { fetchWorkers } from "../src/web/components/manager.session.worker.sync.ts";
import type { listWorkers } from "../src/web/lib/workers.client.ts";
import type { ManagerRow } from "../src/server/managers.types.ts";
import type { ChatLine } from "../src/web/lib/workspace.sidebar.model.ts";
import type { ToolCall } from "../src/web/lib/managers.model.ts";
import { speakerOf } from "../src/web/lib/workspace.persona.ts";
import { botsOf, earlierCalls, taskText, workingFirst } from "../src/web/lib/workspace.team.ts";
import { activityOf, withAnchors } from "../src/web/lib/workspace.turn.ts";
import type { DivisionView } from "../src/server/divisions.types.ts";
import { MIN, T0, termSetup } from "./manager.terminal.fixture.ts";
import { useTempHome } from "./test.home.ts";

// Live team activity in a Workspace chat (PLAN/plan.workspace.live-team.md): presence attribution, worker cards, the live
// strip, the popover order, the sidebar label and the pause rule.

const regs: ManagerRegistry[] = [];
afterEach(async () => {
  await Promise.all(regs.splice(0).map((r) => r.stopAll()));
});
const home = useTempHome();

// test-only fixtures
const team = { id: "default", name: "Default", purpose: "", manager: "manager", agent: "manager", implicit: true, roster: ["coder", "tester", "reviewer"], rules: "", scope: "", labels: {}, template: null, icon: null, color: null, pack: null, scope_missing: false, warning: null, projects: [] } as DivisionView;
const worker = (over: Partial<WorkerView> = {}): WorkerView => ({
  taskId: "t1", agentId: "a1", type: "tester", description: "QA the landing page", status: "running", by: null, startedAt: new Date(Date.now() - 19_000).toISOString(),
  lastTool: null, unsafe: false, transcriptPath: null, toolUseId: "tu1", ...over,
});
const call = (status: ToolCall["status"] = "running", over: Record<string, unknown> = {}): ToolCall => ({ id: "tu1", name: "Agent", input: { subagent_type: "tester", description: "QA the landing page", name: "wkr-tester-landing-qa-01", ...over }, status });

describe("presence attribution: a worker running in a chat shows Working in that chat's team", () => {
  test("a terminal chat's SubagentStart reaches the page as a worker change, and the refetched list makes the bot Working", async () => {
    const s = termSetup(regs, home.home);
    const m = await s.terminal();
    s.ledger(m.id, { ev: "prompt" }, { ev: "subagent_start", agent_id: "ag1", agent_type: "tester" });
    const start = s.evs().find((e): e is Extract<UiEvent, { type: "task" }> => e.type === "task");
    // Root cause: the ledger tick updated the host's list silently, so the page (which refetches only on a worker event) kept "Idle".
    expect(start).toMatchObject({ type: "task", phase: "updated", taskId: "ag1" });
    expect(touchesWorkers(start!, {})).toBe(true);
    const list = s.reg.workerList(m.id);
    const bots = botsOf(team, [], list, {});
    expect(bots.find((b) => b.name === "tester")?.state).toBe("working");
    expect(workingFirst(bots).map((b) => b.name)).toEqual(["tester", "coder", "reviewer"]);
    s.ledger(m.id, { ev: "subagent_stop", agent_id: "ag1", agent_type: "tester" });
    expect(s.evs().filter((e) => e.type === "task")).toHaveLength(2);
    expect(botsOf(team, [], s.reg.workerList(m.id), {}).find((b) => b.name === "tester")?.state).toBe("done");
  });

  test("a chat worker's start (the Agent call) and its steps refresh the page; the step is kept live from its events", () => {
    expect(touchesWorkers({ type: "message", msgId: "m1", text: "", toolUses: [{ id: "tu1", name: "Agent", input: {} }] }, {})).toBe(true);
    let v = emptyView();
    v = reduceView(v, { type: "worker", parentToolUseId: "tu1", kind: "assistant", toolUses: [{ id: "w1", name: "Bash" }] } as UiEvent);
    expect(v.workers[0]).toMatchObject({ parentToolUseId: "tu1", count: 1, lastTool: "Bash" });
    v = reduceView(v, { type: "worker", parentToolUseId: "tu1", kind: "user" } as UiEvent);
    expect(v.workers[0]?.lastTool).toBe("Bash"); // a result line keeps the last call
  });

  test("the team popover lists working bots first with their task and time", () => {
    const html = renderToStaticMarkup(<TeamView team={team} bots={botsOf(team, [], [worker()], {})} managerId="m1" workers={[worker()]} readOnly hidePaths={false} />);
    expect(html).toContain(">Tess (tester)<");
    expect(html.indexOf(">Tess (tester)<")).toBeLessThan(html.indexOf(">Cody (coder)<"));
    expect(html).toContain("1 working now");
    expect(html).toContain("QA the landing page · ");
  });
});

describe("worker cards", () => {
  test("running: face, bot, worker name, task, live step and elapsed time", () => {
    const html = renderToStaticMarkup(<DelegatedCard call={call()} worker={worker()} steps={{ parentToolUseId: "tu1", count: 3, kinds: {}, lastTool: "Bash" }} ctx={{ hidePaths: false }} />);
    expect(html).toContain('data-bot="tester"');
    expect(html).toContain("wkr-tester-landing-qa-01");
    expect(html).toContain("QA the landing page");
    expect(html).toContain("Running commands…");
    expect(html).toMatch(/Working · <span class="tabular-nums">\d+s<\/span>/);
  });

  test("done collapses to one line with its duration; failed says so", () => {
    const startedAt = worker().startedAt; // one clock read: two `worker()` calls a millisecond apart made it 2m 04s
    const done = renderToStaticMarkup(<DelegatedCard call={call("done")} worker={worker({ status: "completed", startedAt, endedAt: new Date(Date.parse(startedAt) + 125_000).toISOString(), result: "All green" })} />);
    expect(done).toContain("Finished and reported back to");
    expect(done).toContain("2m 05s");
    expect(done).not.toContain("<details open");
    expect(done).toContain("All green");
    expect(renderToStaticMarkup(<DelegatedCard call={call("error")} />)).toContain("Failed");
  });

  test("privacy mode keeps only the last part of a path in the task", () => {
    expect(taskText("Fix /Users/me/proj/src/hero.tsx and src/a.ts", true)).toBe("Fix …/hero.tsx and src/a.ts");
    expect(taskText("Fix /Users/me/proj/src/hero.tsx", false)).toBe("Fix /Users/me/proj/src/hero.tsx");
    expect(taskText("See https://example.com/docs/a/b and /Users/me/x/y.md", true)).toBe("See https://example.com/docs/a/b and …/y.md"); // URLs stay whole
    expect(renderToStaticMarkup(<DelegatedCard call={call("running", { description: "Check ~/work/site/index.html" })} />)).toContain("Check …/index.html"); // hidden until known
  });

  test("a reloaded chat's earlier hand-off becomes a card, matched to the running worker of a terminal chat", () => {
    const entry = { type: "assistant", uuid: "e1", message: { model: "claude-x", content: [{ type: "text", text: "On it." }, { type: "tool_use", id: "tu9", name: "Agent", input: { subagent_type: "tester", description: "QA", prompt: "secret long prompt" } }, { type: "tool_use", id: "r1", name: "Read", input: {} }] } };
    const msg = toMessage(entry, 0, true)!;
    expect(msg.agents).toEqual([{ id: "tu9", input: { subagent_type: "tester", description: "QA" } }]); // never the prompt
    const term = worker({ toolUseId: undefined, taskId: "ag1" });
    expect(earlierCalls([msg], [term]).get("tu9")?.worker).toBe(term);
    expect(earlierCalls([msg], [worker({ toolUseId: undefined, status: "completed" })]).get("tu9")).toMatchObject({ call: { status: "done" } });
    expect(earlierCalls([msg], null).get("tu9")?.worker).toBeUndefined();
    const older = worker({ toolUseId: undefined, taskId: "old", startedAt: "2026-12-06T08:00:00.000Z" });
    const newer = worker({ toolUseId: undefined, taskId: "new", startedAt: "2026-12-06T09:00:00.000Z" });
    expect(earlierCalls([msg], [older, newer]).get("tu9")?.worker?.taskId).toBe("new"); // the newest running one
  });
});

describe("live team strip and sidebar", () => {
  const max = speakerOf(team);
  test("shows each working bot with its task while anything runs, and hides when nothing runs", () => {
    const a = activityOf(false, [worker(), worker({ taskId: "t2", type: "coder", description: "Landing redesign", toolUseId: "tu2" })], [], [], [{ parentToolUseId: "tu1", lastTool: "Read" }]);
    expect(a.bots.map((b) => [b.name, b.task, b.step])).toEqual([["tester", "QA the landing page", "Reading files"], ["coder", "Landing redesign", "Getting started"]]);
    const html = renderToStaticMarkup(<ActivityStrip speaker={max} live mood={a.mood} label={a.label} bots={a.bots} />);
    expect(html).toContain("Waiting on 2 bots");
    expect(html).toContain(">Landing redesign</span>");
    expect(renderToStaticMarkup(<ActivityStrip speaker={max} live={false} mood="done" label="Done" bots={[]} />)).toBe("");
  });

  test("the sidebar spinner names who works in each chat from that chat's own workers (P2-4)", () => {
    const row = (id: string, workers = 2) => ({ id, status: "working", workers }) as unknown as ManagerRow;
    const lists = { m1: [worker({ type: "coder" }), worker({ type: "tester" }), worker({ type: "reviewer", status: "completed" })], m2: [worker({ type: "coder" })] };
    expect(workingFor([row("m1"), row("m2")], lists, "m1")).toEqual(["coder", "tester"]);
    expect(workingFor([row("m1"), row("m2")], lists, "m2")).toEqual(["coder"]); // the same bot in a second chat is named there too
    expect(workingFor([row("m1", 0)], lists, "m1")).toEqual([]); // a cached list outlives its workers
    expect(workingLabel(["coder", "tester"])).toBe("coder, tester working");
    expect(workingLabel([])).toBe("Working");
  });

  test("needs you wins over the spinner; the names only label a working chat (P2-1)", () => {
    const line = (status: string) => ({ id: "m1", title: "t", status, at: null, unread: false, pinned: false }) as ChatLine;
    const needs = renderToStaticMarkup(<>{chatGlyph(line("needs_you"), ["coder"])}</>);
    expect(needs).toContain('aria-label="Needs you"');
    expect(needs).not.toContain("working");
    expect(renderToStaticMarkup(<>{chatGlyph(line("working"), ["coder", "tester"])}</>)).toContain('aria-label="coder, tester working"');
    expect(renderToStaticMarkup(<>{chatGlyph(line("waiting"), ["coder"])}</>)).not.toContain("working");
  });

  test("a terminal worker's strip chip jumps to its earlier card, and without one is plain text, not a disabled button (P2-3)", () => {
    const term = worker({ toolUseId: undefined, taskId: "ag1" });
    const a = activityOf(false, [term], []);
    const msg = { agents: [{ id: "tu9", input: { subagent_type: "tester", description: "QA" } }] };
    expect(withAnchors(a.bots, earlierCalls([msg], [term]))[0]?.toolUseId).toBe("tu9");
    const linked = renderToStaticMarkup(<ActivityStrip speaker={max} live mood={a.mood} label={a.label} bots={withAnchors(a.bots, earlierCalls([msg], [term]))} />);
    expect(linked).toContain("Show its card");
    const plain = renderToStaticMarkup(<ActivityStrip speaker={max} live mood={a.mood} label={a.label} bots={a.bots} />);
    expect(plain).not.toContain("<button");
    expect(plain).not.toContain("disabled");
    expect(plain).toContain('aria-label="Tess, QA the landing page, Getting started"');
  });
});

describe("live worker lists keep the chat page's own refetch (P2-2)", () => {
  test("a sidebar fetch of the same chat no longer drops the chat page's response", async () => {
    let release!: (v: { workers: WorkerView[] }) => void;
    const slow = (() => new Promise((r) => { release = r; })) as unknown as typeof listWorkers;
    const page: WorkerView[][] = [];
    const pending = fetchWorkers("m-live", (l) => page.push(l), slow);
    const side: string[] = [];
    await fetchLiveWorkers(["m-live"], (id) => side.push(id), (async () => ({ workers: [worker()] })) as unknown as typeof listWorkers);
    release({ workers: [worker({ status: "completed" })] });
    await pending;
    expect(side).toEqual(["m-live"]);
    expect(page).toHaveLength(1);
    expect(page[0]?.[0]?.status).toBe("completed");
  });
});

describe("pause rule: a chat with running workers is not paused", () => {
  test("a terminal worker past the busy window keeps the chat up while its hooks beat; a silent stale one does not", async () => {
    const s = termSetup(regs, home.home);
    const m = await s.terminal();
    s.ledger(m.id, { ev: "subagent_start", agent_id: "ag1", agent_type: "tester" });
    s.clock.t = T0 + workerBusyMaxMs(MANAGERS_DEFAULTS) + MIN;
    writeBeat(m.id, "ag1", hookBeat("tool", { agent_id: "ag1", agent_type: "tester", tool_name: "Read" } as never, {}, s.clock.t));
    expect(await s.reg.reapTick()).toEqual([]);
    s.clock.t += 10 * MIN; // the beat goes stale: the record is taken as a missed stop
    expect(await s.reg.reapTick()).toEqual([m.id]);
  });

  test("a terminal worker whose stop was missed no longer keeps a quiet chat Working forever", async () => {
    const s = termSetup(regs, home.home);
    const m = await s.terminal();
    s.ledger(m.id, { ev: "prompt" }, { ev: "subagent_start", agent_id: "ag1", agent_type: "tester" });
    s.clock.t = T0 + workerBusyMaxMs(MANAGERS_DEFAULTS) + MIN; // no stop line, no beat
    s.reg.ledgerTick();
    expect(s.rec(m.id).status).toBe("waiting");
  });
});
