import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { WorkerView } from "../src/host/workers.types.ts";
import type { ManagerRow } from "../src/server/managers.types.ts";
import type { AuditRow } from "../src/server/policy.types.ts";
import { openHref } from "../src/web/components/home.card.tsx";
import { HomeView, type HomeProps } from "../src/web/components/home.view.tsx";
import { createThrottle } from "../src/web/lib/home.workers.ts";
import { ManagersApiError } from "../src/web/lib/managers.client.ts";
import { activityOf, firstLine, LAST_MAX } from "../src/web/lib/managers.live.ts";
import { applyEvent, emptyChat, type WireEvent } from "../src/web/lib/managers.model.ts";
import { MemoryProjectList } from "../src/web/components/memory.list.tsx";

// test-only fixtures
const noop = () => {};
const rec = (id: string, over: Partial<ManagerRow> = {}): ManagerRow => ({
  id, cwd: `/w/${id}`, projectKey: id, brainKey: id, agent: "manager", mode: "chat", pinned: false, status: "waiting", transcriptPath: null,
  createdAt: "2026-11-28T10:00:00.000Z", lastEventAt: null, pid: null, exit: null, restarts: [], ...over,
});
const worker = (over: Partial<WorkerView> = {}): WorkerView => ({ taskId: "t", agentId: null, type: "coder", description: "wkr-api", status: "running", by: null, startedAt: "2026-11-28T10:00:00.000Z", lastTool: null, unsafe: false, transcriptPath: null, ...over });
const liveOf = (managers: ManagerRow[], over: Partial<HomeProps["live"]> = {}): HomeProps["live"] => ({ data: { managers, others: [], max: 3 }, error: undefined, loading: false, connected: true, activity: {}, health: {}, reload: noop, ...over });
const view = (over: Partial<HomeProps> = {}) => renderToStaticMarkup(createElement(HomeView, {
  live: liveOf([rec("app")]), detail: {}, approvals: [], requests: [], inboxKnown: true, deviceNames: {}, firstRun: false, canWrite: true, hostBusy: false, startError: null,
  feed: { data: { items: [] }, error: undefined }, usage: undefined, onStartHost: noop, onAnswered: noop, ...over,
}));
const down = (byOwner = false) => new ManagersApiError("GET", "/api/managers", 503, "host is down", true, byOwner);
const chat = (...evs: object[]) => evs.reduce<ReturnType<typeof emptyChat>>((s, e) => applyEvent(s, e as WireEvent), emptyChat());
const msg = (text: string, toolUses: object[] = [], msgId = "m1") => ({ type: "message", msgId, text, toolUses });
const END = { type: "turn_end", subtype: "success", isError: false, costUsd: 1, durationMs: 1, terminalReason: null, userMessageUuid: null };

describe("activity of a manager, from its events", () => {
  test("the open tool call, then the reply being written, then nothing", () => {
    const tool = chat(msg("Reading it", [{ id: "t1", name: "Read", input: {} }]));
    expect(activityOf(tool)).toEqual({ doing: "Using Read", last: "Reading it" });
    const thinking = chat({ type: "delta", msgId: "m2", kind: "thinking", text: "hm" });
    expect(activityOf(thinking).doing).toBe("Thinking");
    expect(activityOf(chat({ type: "delta", msgId: "m2", kind: "text", text: "So" })).doing).toBe("Writing a reply");
    expect(activityOf(chat(msg("All done"), END))).toEqual({ doing: null, last: "All done" });
  });

  test("a running worker is not the manager's own tool, and an unknown state says nothing", () => {
    expect(activityOf(chat(msg("", [{ id: "t1", name: "Agent", input: {} }])))).toEqual({ doing: null, last: null });
    expect(activityOf(emptyChat())).toEqual({ doing: null, last: null });
  });

  test("the last message is its first line, cut to fit", () => {
    expect([firstLine("\n  Done \nmore"), firstLine(""), firstLine(undefined)]).toEqual(["Done", null, null]);
    expect(firstLine("x".repeat(LAST_MAX + 1))).toBe(`${"x".repeat(LAST_MAX)}…`);
  });
});

test("worker refetches of one manager are at least the gap apart, and a cancelled one never runs", async () => {
  const at: number[] = [];
  const t = createThrottle(() => void at.push(Date.now()), 60);
  for (let i = 0; i < 10; i++) { t.poke(); await Bun.sleep(10); }
  await Bun.sleep(80);
  expect(at.length).toBeGreaterThan(1);
  for (let i = 1; i < at.length; i++) expect(at[i]! - at[i - 1]!).toBeGreaterThanOrEqual(58);
  const n = at.length;
  t.poke();
  t.cancel();
  await Bun.sleep(80);
  expect(at.length).toBe(n);
});

describe("no quick-send box", () => {
  test("no Manager select, no text box, no Send; New chat opens Workspace", () => {
    const html = view();
    for (const gone of ["<select", "<textarea", "Tell the manager", "Send to"]) expect(html).not.toContain(gone);
    expect(html).toMatch(/<a href="#\/workspace"[^>]*>.*New chat<\/a>/);
  });

  test("a card's Open goes to that manager's chat in Workspace; a terminal manager keeps its own page", () => {
    expect(openHref(rec("app"))).toBe("#/workspace?root=%2Fw%2Fapp&chat=app");
    expect(view()).toContain('href="#/workspace?root=%2Fw%2Fapp&amp;chat=app" aria-label="Open Max (app)"');
    expect(openHref(rec("app", { mode: "terminal" }))).toBe("#/managers/app");
  });
});

describe("states", () => {
  test("no managers, or the first run: a note that points at New chat, and no host failure", () => {
    expect(view({ live: liveOf([]) })).toContain("No managers yet");
    expect(view({ live: liveOf([]) })).toMatch(/<a href="#\/workspace"[^>]*>New chat<\/a>/);
    const first = view({ live: liveOf([], { data: undefined, error: down() }), firstRun: true });
    expect(first).toContain("No managers yet");
    expect(first).not.toContain("Start host");
  });

  test("host down: the panel and no box; stopped by the owner says so", () => {
    const html = view({ live: liveOf([], { data: undefined, error: down() }) });
    expect(html).toContain("The manager host is not running");
    expect(html).not.toContain("<textarea");
    expect(html).not.toContain("Nothing needs you");
    expect(view({ live: liveOf([], { data: undefined, error: down(true) }) })).toContain("Host stopped by you");
  });

  test("read-only hides New chat and every button", () => {
    for (const live of [liveOf([rec("app"), rec("z", { status: "suspended" })]), liveOf([]), liveOf([], { data: undefined, error: down() })]) {
      const html = view({ live, canWrite: false });
      expect(html).not.toContain("<button");
      expect(html).not.toContain("New chat");
    }
    expect(view({ canWrite: false })).toContain('aria-label="Open Max (app)"');
  });

  test("an inbox that did not load never says nothing needs you", () => {
    expect(view()).toContain("Nothing needs you");
    expect(view({ inboxKnown: false })).not.toContain("Nothing needs you");
  });
});

describe("manager cards and feed", () => {
  test("live workers with name and state, what it does, last message, today's estimate, Stop", () => {
    const html = view({
      live: liveOf([rec("app", { status: "working" })], { activity: { app: { doing: "Using Read", last: "Plan is ready" } } }),
      detail: { app: { workers: [worker(), worker({ taskId: "s", type: "reviewer", stalled: true, idleMin: 7 }), worker({ taskId: "d", type: "writer", status: "completed" })] } },
      budget: { perManager: { app: { level: "ok", spentTodayUsd: 1.5 } } },
    });
    for (const s of ["Using Read", "Plan is ready", "coder", "running", "stalled, idle 7 min", "est. $1.50", 'aria-label="Stop Max (app)"', 'data-avatar="coder"']) expect(html).toContain(s);
    expect(html).not.toContain(">writer<");
  });

  test("cards keep a stable order (pinned, then newest created): a running manager does not jump above a newer stopped one", () => {
    const managers = [rec("older", { status: "working", createdAt: "2026-11-28T09:00:00.000Z" }), rec("newer", { status: "suspended" })];
    const html = view({ live: liveOf(managers) });
    expect(html.indexOf("(newer)")).toBeGreaterThan(-1);
    expect(html.indexOf("(newer)")).toBeLessThan(html.indexOf("(older)"));
  });

  test("an unknown cost is a dash; a suspended manager offers Resume; what it was doing is not shown once idle", () => {
    const html = view({ live: liveOf([rec("app", { status: "suspended" })], { activity: { app: { doing: "Using Read", last: null } } }) });
    expect(html).not.toContain("today"); // no estimate shown until it is known
    expect(html).toContain("<time"); // the last activity still shows
    expect(view({ budget: { perManager: { app: { level: "ok", spentTodayUsd: 0.25 } } } })).toContain("est. $0.25 today ·");
    expect(html).toContain('aria-label="Resume Max (app)"');
    expect(html).not.toContain("Using Read");
  });

  test("five notices and See all", () => {
    const roles = ["coder", "tester", "writer", "reviewer", "architect", "debugger", "researcher"];
    const items = roles.map((role, i) => ({ id: i, ts: "2026-11-28T10:00:00.000Z", role, cap: "push", decision: "notice", rule: "x" }) as unknown as AuditRow);
    const html = view({ feed: { data: { items }, error: undefined } });
    expect(html.match(/<li class="flex items-center gap-3 py-2/g)).toHaveLength(5);
    expect(html).toContain('href="#/logs"');
  });

  test("the usage line links to the same window on Usage, and is absent until known", () => {
    expect(view()).not.toContain("Last 24 hours");
    expect(view({ usage: { requests: 2, cost_usd: 0.5, sessions: 1 } as HomeProps["usage"] })).toContain('href="#/analytics?range=24h"');
  });
});

test("only Logs marks notices as seen", async () => {
  const src = new Bun.Glob("**/*.tsx").scan(`${import.meta.dir}/../src/web`);
  const users: string[] = [];
  for await (const f of src) if (/<WhatHappened[^>]*\sseen\b/.test(await Bun.file(`${import.meta.dir}/../src/web/${f}`).text())) users.push(f.replaceAll("\\", "/")); // Bun.Glob yields `\` on Windows
  expect(users).toEqual(["pages/logs.page.tsx"]);
});

test("memory lists Global first, then each project with its note count", () => {
  const row = { key: "-w-app", name: "w/app", path: "/w/app", updatedAt: "2026-11-28T10:00:00.000Z", counts: { goal: 2, tasks: 1 } };
  const html = renderToStaticMarkup(createElement(MemoryProjectList, { rows: [row as never], selected: null, globalCount: 4 }));
  expect(html.indexOf("#/memory/_global")).toBeLessThan(html.indexOf("#/memory/-w-app"));
  expect(html).toContain("3 notes");
  expect(html).toContain("4 notes");
  expect(renderToStaticMarkup(createElement(MemoryProjectList, { rows: [], selected: null, globalCount: undefined }))).toContain("Global");
});
