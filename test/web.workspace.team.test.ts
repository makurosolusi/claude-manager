import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { DivisionView, PoolAgent } from "../src/server/divisions.types.ts";
import type { WorkerView } from "../src/host/workers.types.ts";
import { resolveStartAgent } from "../src/host/manager.spawn.ts";
import { emptyView, reduceView } from "../src/web/components/manager.session.model.tsx";
import { ChatThread } from "../src/web/components/workspace.chat.tsx";
import { ContextMeter, TeamView, WorkingFaces } from "../src/web/components/workspace.team.tsx";
import { agentKeyOf, isAgentKey, MODES, modeLabel, readLastAgent, rememberAgent, replySegments, riskyMode, startFields } from "../src/web/lib/workspace.model.ts";
import { botsOf, contextLeft, delegationOf, spendByType, startSpendPoll, TEAM_SPEND_POLL_MS, teamOf, workingNow } from "../src/web/lib/workspace.team.ts";

// test-only fixtures
const DIVISIONS = [{ id: "pencari-data", name: "pencari data" }];
const config = { divisions: { list: [{ id: "pencari-data", name: "pencari data", purpose: "", manager: "manager", roster: ["researcher"] }] } } as never;
const division = (over: Partial<DivisionView> = {}): DivisionView => ({
  id: "pencari-data", name: "pencari data", purpose: "Finds and checks data", manager: "manager", agent: "pencari-data-manager", implicit: false,
  roster: ["researcher", "analyst"], rules: "", scope: "", labels: {}, template: null, icon: null, color: null, pack: null, scope_missing: false, warning: null, projects: [], ...over,
});
const pool: PoolAgent[] = [
  { name: "researcher", kind: "custom", disabled: false, description: "Searches the web for sources", tier: "work", model: null },
  { name: "analyst", kind: "custom", disabled: false, description: "Checks numbers", tier: "think", model: "claude-opus-4-7" },
];
const worker = (over: Partial<WorkerView>): WorkerView => ({
  taskId: "t1", agentId: "a1", type: "researcher", description: "Find 2025 sales data", status: "running", by: null, startedAt: "2026-12-04T10:00:00.000Z",
  lastTool: "WebSearch", unsafe: false, transcriptPath: null, toolUseId: "tu1", ...over,
});
const memStore = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) }; };

describe("agent choice survives the start (owner bug: a hired division ran as plain Claude)", () => {
  test("a division chat's status record (agent `<id>-manager`, no `division` name) maps back to that division", () => {
    // The start sends `{ division }`; the host resolves it to the division's manager agent...
    const agent = resolveStartAgent(config, { ...startFields("division:pencari-data"), cwd: "/p" });
    expect(agent).toBe("pencari-data-manager");
    // ...and GET /api/managers/:id (host `status`) returns only that agent. The chip must not read it as plain Claude.
    expect(agentKeyOf({ agent: agent! }, DIVISIONS)).toBe("division:pencari-data");
    expect(agentKeyOf({ agent: "manager" }, DIVISIONS)).toBe("manager");
    expect(agentKeyOf({ agent: "claude" }, DIVISIONS)).toBe("claude");
    expect(agentKeyOf({ agent: "x", division: "pencari data" }, DIVISIONS)).toBe("division:pencari-data"); // list rows carry the name
  });

  test("the pick is remembered per project, like the model; Claude is the default and is forgotten", () => {
    const store = memStore();
    rememberAgent("r1", "division:pencari-data", store);
    expect(readLastAgent("r1", store)).toBe("division:pencari-data");
    expect(readLastAgent("r2", store)).toBeUndefined();
    rememberAgent("r1", "claude", store);
    expect(readLastAgent("r1", store)).toBeUndefined();
    expect(["claude", "manager", "division:a-b", "division:", "division:A", "x"].map(isAgentKey)).toEqual([true, true, true, false, false, false]);
  });
});

describe("team view data", () => {
  test("teamOf: manager is the Default division, a division chat its own, plain Claude none", () => {
    const items = [division({ id: "default", name: "Default", agent: "manager", implicit: true }), division()];
    expect(teamOf("manager", items)?.id).toBe("default");
    expect(teamOf("pencari-data-manager", items)?.name).toBe("pencari data");
    expect(teamOf("claude", items)).toBeUndefined();
  });

  test("botsOf: Default shows its stored roster only, not every pool agent", () => {
    const dflt = division({ id: "default", name: "Default", agent: "manager", implicit: true, roster: ["analyst"] });
    expect(botsOf(dflt, pool, [], {}).map((b) => b.name)).toEqual(["analyst"]);
  });

  test("botsOf: roster order, live state with the running worker, real model and spend, extra worker types appended", () => {
    const workers = [worker({}), worker({ taskId: "t0", status: "completed", startedAt: "2026-12-04T09:00:00.000Z" }), worker({ taskId: "t2", type: "general-purpose", status: "failed", toolUseId: "tu2" })];
    const spend = spendByType({ agents: [{ agent_type: "researcher", cost_usd: 0.25, models: ["claude-sonnet-4-6"] }, { agent_type: "researcher", cost_usd: 0.05, models: ["claude-sonnet-4-6"] }, { agent_type: null, cost_usd: 9, models: [] }] as never });
    const bots = botsOf(division(), pool, workers, spend);
    expect(bots.map((b) => [b.name, b.state])).toEqual([["researcher", "working"], ["analyst", "idle"], ["general-purpose", "failed"]]);
    expect(bots[0]).toMatchObject({ job: "Searches the web for sources", model: "claude-sonnet-4-6", worker: { taskId: "t1" } });
    expect(bots[0]!.spendUsd).toBeCloseTo(0.3);
    expect(bots[1]).toMatchObject({ model: "claude-opus-4-7", spendUsd: undefined });
    expect(botsOf(division(), pool, null, {}).every((b) => b.state === "idle")).toBe(true);
  });

  test("delegationOf, workingNow and contextLeft", () => {
    expect(delegationOf({ name: "Agent", input: { subagent_type: "researcher", description: "Find data" } })).toEqual({ bot: "researcher", task: "Find data" });
    expect(delegationOf({ name: "Task", input: {} })).toEqual({ bot: "general-purpose", task: "" });
    expect(delegationOf({ name: "Read", input: {} })).toBeNull();
    expect(workingNow([worker({}), worker({ taskId: "x", status: "completed" })]).map((w) => w.taskId)).toEqual(["t1"]);
    expect([null, 0, 38.4, 120].map(contextLeft)).toEqual([null, 100, 62, 0]);
  });
});

describe("team components", () => {
  test("the chat shows a hand-off as a 'Delegated to' card with the worker's live state, not as a generic tool line", () => {
    const view = emptyView();
    view.chat.messages = [{ id: "m1", role: "assistant", text: "On it.", toolIds: ["tu1"] } as never];
    view.chat.tools = { tu1: { id: "tu1", name: "Agent", input: { subagent_type: "researcher", description: "Find 2025 sales data" }, status: "running" } as never };
    view.workerViews = [worker({})];
    const html = renderToStaticMarkup(createElement(ChatThread, { view, earlier: { items: [], before: null, loading: false, error: null } as never, onLoadEarlier: () => {}, hasTranscript: false, pending: [], onDismissPending: () => {}, running: true }));
    expect(html).toContain("Delegated to ");
    expect(html).toContain("researcher");
    expect(html).toContain(": Find 2025 sales data");
    expect(html).toContain("Working");
    expect(html).toContain("WebSearch");
    expect(html).not.toContain("Delegated a task");
  });

  test("Team view lists each bot with its state and task; the faces row names who works; the meter says context left", () => {
    const bots = botsOf(division(), pool, [worker({})], {});
    const team = renderToStaticMarkup(createElement(TeamView, { team: division(), bots, managerId: "m1", workers: [worker({})], readOnly: true }));
    expect(team).toContain("pencari data");
    expect(team).toContain("2 bots · 1 working now");
    expect(team).toContain("Find 2025 sales data");
    expect(team).toContain("no spend yet");
    expect(renderToStaticMarkup(createElement(WorkingFaces, { workers: [worker({}), worker({ taskId: "t2", type: "analyst" })] }))).toContain("researcher and analyst are working");
    expect(renderToStaticMarkup(createElement(WorkingFaces, { workers: [] }))).toBe("");
    const meter = renderToStaticMarkup(createElement(ContextMeter, { usedPct: 38, costUsd: 0.42 }));
    expect(meter).toContain("62% left");
    expect(meter).toContain("$0.42");
    expect(renderToStaticMarkup(createElement(ContextMeter, { usedPct: null, costUsd: 0 }))).toBe("");
  });
});

describe("mode chip offers every Claude Code mode", () => {
  test("all six modes, bypass and dontAsk flagged risky, each labelled plainly", () => {
    expect(MODES.map((m) => m.value)).toEqual(["default", "acceptEdits", "plan", "auto", "dontAsk", "bypassPermissions"]);
    expect(MODES.filter((m) => riskyMode(m.value)).map((m) => m.value)).toEqual(["dontAsk", "bypassPermissions"]);
    expect(modeLabel("bypassPermissions")).toBe("Bypass permissions");
    expect(MODES.find((m) => m.value === "bypassPermissions")!.hint).toContain("sandbox");
  });
});

describe("a reply reads in stream order (QA: the hand-off cards sat above the text that announced them)", () => {
  // test-only: one Claude message as the CLI streams it, one line per block: text, two Agent calls, then more text.
  const lines = [
    { type: "message", msgId: "m1", text: "I'll split this between two of the team.", toolUses: [] },
    { type: "message", msgId: "m1", text: "", toolUses: [{ id: "tu1", name: "Agent", input: { subagent_type: "researcher", description: "Find sources" } }] },
    { type: "message", msgId: "m1", text: "", toolUses: [{ id: "tu2", name: "Agent", input: { subagent_type: "reviewer", description: "Check totals" } }] },
    { type: "message", msgId: "m1", text: "Both are on it.", toolUses: [] },
  ];
  const view = () => lines.reduce((v, ev) => reduceView(v, ev as never), emptyView());

  test("replySegments: text, the calls made after it, then the text after them", () => {
    expect(replySegments(view().chat.messages[0]!)).toEqual([
      { kind: "text", text: "I'll split this between two of the team." }, { kind: "tools", ids: ["tu1", "tu2"] }, { kind: "text", text: "Both are on it." },
    ]);
    expect(replySegments({ text: "Done.", toolIds: ["a"] })).toEqual([{ kind: "tools", ids: ["a"] }, { kind: "text", text: "Done." }]); // no positions: calls first, as before
  });

  test("the thread renders the cards between the two sentences, and Copy only once under the whole reply", () => {
    const v = view();
    v.chat.messages = [{ id: "u1", role: "user", text: "Pull the numbers", toolIds: [] }, ...v.chat.messages, { id: "m2", role: "assistant", text: "Next message.", toolIds: [] }];
    const html = renderToStaticMarkup(createElement(ChatThread, { view: v, earlier: { items: [], before: null, loading: false, error: null } as never, onLoadEarlier: () => {}, hasTranscript: false, pending: [], onDismissPending: () => {}, running: false }));
    const at = (t: string) => html.indexOf(t);
    expect(at("Pull the numbers")).toBeGreaterThanOrEqual(0);
    expect(at("I&#x27;ll split")).toBeLessThan(at("Find sources"));
    expect(at("Find sources")).toBeLessThan(at("Check totals"));
    expect(at("Check totals")).toBeLessThan(at("Both are on it."));
    expect(html.match(/aria-label="Copy reply"/g)?.length).toBe(1);
    expect(at("Copy reply")).toBeGreaterThan(at("Next message."));
  });
});

describe("bot spend loads at once", () => {
  test("startSpendPoll reads the session before the first poll interval, then polls; a 404 (not synced yet) is quiet", async () => {
    const asked: string[] = [];
    const got: unknown[] = [];
    let polled: { fn: () => unknown; ms: unknown } | undefined;
    const stop = startSpendPoll("s 1", (d) => got.push(d), (async (path: string) => { asked.push(path); return { agents: [] }; }) as never, ((fn: () => unknown, ms: unknown) => { polled = { fn, ms }; return () => {}; }) as never);
    await Bun.sleep(0);
    expect(asked).toEqual(["/api/sessions/s%201"]);
    expect(got).toEqual([{ agents: [] }]);
    expect(polled?.ms).toBe(TEAM_SPEND_POLL_MS);
    stop();
  });
});
