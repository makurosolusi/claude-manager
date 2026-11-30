import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { WorkerView } from "../src/host/workers.types.ts";
import type { ManagerRow } from "../src/server/managers.types.ts";
import type { AuditRow } from "../src/server/policy.types.ts";
import { HOST_DOWN_NOTE, HomeView, type HomeProps } from "../src/web/components/home.view.tsx";
import { emptyDraft, NEW } from "../src/web/lib/home.draft.ts";
import { createThrottle } from "../src/web/lib/home.workers.ts";
import { ManagersApiError } from "../src/web/lib/managers.client.ts";
import { activityOf, firstLine, LAST_MAX } from "../src/web/lib/managers.live.ts";
import { applyEvent, emptyChat, type WireEvent } from "../src/web/lib/managers.model.ts";
import { activityTab, ActivityTabs } from "../src/web/pages/activity.page.tsx";
import { MemoryList } from "../src/web/pages/memory.page.tsx";
import { auditHref, AUDIT_SPEC } from "../src/web/lib/policy.audit.query.ts";
import { parseTableQuery } from "../src/web/lib/table.query.ts";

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
  draft: { ...emptyDraft(), target: "app" }, dispatch: noop, folders: [{ path: "/w/app", label: "~/app" }], feed: { data: { items: [] }, error: undefined }, usage: undefined,
  onStartHost: noop, onSend: noop, onAnswered: noop, ...over,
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

describe("composer", () => {
  test("the button names the target; typing disables the picker", () => {
    expect(view()).toMatch(/<button[^>]*disabled=""[^>]*><span[^>]*>Send to app</);
    const typed = view({ draft: { ...emptyDraft(), target: "app", text: "go" } });
    expect(typed).toMatch(/<select disabled=""/);
    expect(typed).toContain("The target is fixed while there is text");
    expect(typed).not.toMatch(/<button[^>]*disabled=""[^>]*><span[^>]*>Send to app</);
  });

  test("a failure shows with the text still in the box", () => {
    const html = view({ draft: { ...emptyDraft(), target: "app", text: "deploy it", error: "Couldn't send to app. Offline. Your text is kept. Try again." } });
    expect(html).toContain("Your text is kept");
    expect(html).toMatch(/<textarea[^>]*>deploy it</);
  });

  test("a terminal manager gets Open terminal and no Send", () => {
    const html = view({ live: liveOf([rec("app", { mode: "terminal" })]) });
    expect(html).toMatch(/href="#\/managers\/app"[^>]*>.*Open terminal/);
    expect(html).not.toContain("Send to");
    expect(html).not.toContain("<textarea");
  });

  test("a target that is gone asks to choose and cannot send", () => {
    const html = view({ draft: { ...emptyDraft(), target: "", text: "go" } });
    expect(html).toContain("Choose a manager");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*><span[^>]*>Send</);
    expect(html).not.toMatch(/<select disabled/);
  });
});

describe("states", () => {
  const first = { ...emptyDraft(), target: NEW, cwd: "/w/app" };
  test("first run: one button, Start a manager", () => {
    const html = view({ live: liveOf([]), draft: first });
    expect(html).toContain("No managers yet.");
    expect((html.match(/<button/g) ?? []).length).toBe((html.match(/Cancel<|Stop manager<|Forget manager<|Switch mode</g) ?? []).length + 1);
    expect(html).toContain(">Start a manager<");
    expect(view({ live: liveOf([], { data: undefined, error: down() }), firstRun: true, draft: first })).not.toContain("Start host");
  });

  test("host down: the panel and no box; stopped by the owner says so", () => {
    const html = view({ live: liveOf([], { data: undefined, error: down() }) });
    expect(html).toContain("The manager host is not running");
    expect(html).not.toContain("<textarea");
    expect(html).not.toContain("Nothing needs you");
    expect(view({ live: liveOf([], { data: undefined, error: down(true) }) })).toContain("Host stopped by you");
  });

  test("host goes down while typing: the text stays, nothing can be sent", () => {
    const html = view({ live: liveOf([rec("app")], { error: down(true) }), draft: { ...emptyDraft(), target: "app", text: "go" } });
    expect(html).toMatch(/<textarea[^>]*>go</);
    expect(html).toContain(HOST_DOWN_NOTE);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*><span[^>]*>Send to app</);
  });

  test("read-only hides the box and every button", () => {
    for (const live of [liveOf([rec("app"), rec("z", { status: "suspended" })]), liveOf([]), liveOf([], { data: undefined, error: down() })]) {
      const html = view({ live, canWrite: false, draft: { ...emptyDraft(), text: "x" } });
      expect(html).not.toContain("<button");
      expect(html).not.toContain("<textarea");
    }
    expect(view({ canWrite: false })).toContain('aria-label="Open app"');
  });

  test("an inbox that did not load never says nothing needs you", () => {
    expect(view()).toContain("Nothing needs you.");
    expect(view({ inboxKnown: false })).not.toContain("Nothing needs you.");
  });
});

describe("manager cards and feed", () => {
  test("live workers with name and state, what it does, last message, today's estimate, Stop", () => {
    const html = view({
      live: liveOf([rec("app", { status: "working" })], { activity: { app: { doing: "Using Read", last: "Plan is ready" } } }),
      detail: { app: { workers: [worker(), worker({ taskId: "s", type: "reviewer", stalled: true, idleMin: 7 }), worker({ taskId: "d", type: "writer", status: "completed" })] } },
      budget: { perManager: { app: { level: "ok", spentTodayUsd: 1.5 } } },
    });
    for (const s of ["Using Read", "Plan is ready", "coder", "running", "stalled, idle 7 min", "est. $1.50", 'aria-label="Stop app"', 'data-avatar="coder"']) expect(html).toContain(s);
    expect(html).not.toContain(">writer<");
  });

  test("an unknown cost is a dash; a suspended manager offers Resume; what it was doing is not shown once idle", () => {
    const html = view({ live: liveOf([rec("app", { status: "suspended" })], { activity: { app: { doing: "Using Read", last: null } } }) });
    expect(html).toContain("— today");
    expect(html).toContain('aria-label="Resume app"');
    expect(html).not.toContain("Using Read");
  });

  test("five notices and See all", () => {
    const items = Array.from({ length: 7 }, (_, i) => ({ id: i, ts: "2026-11-28T10:00:00.000Z", role: "coder", cap: "push", decision: "notice", rule: "x" }) as unknown as AuditRow);
    const html = view({ feed: { data: { items }, error: undefined } });
    expect(html.match(/<li class="flex items-start justify-between/g)).toHaveLength(5);
    expect(html).toContain('href="#/activity"');
  });

  test("the usage line links to the same window on Usage, and is absent until known", () => {
    expect(view()).not.toContain("Last 24 hours");
    expect(view({ usage: { requests: 2, cost_usd: 0.5, sessions: 1 } as HomeProps["usage"] })).toContain('href="#/analytics?range=24h"');
  });
});

test("activity tabs live in the hash, unknown ones fall back to notices, and filters stay on Activity", () => {
  expect(["decisions", "answers", "x"].map((t) => activityTab(new URLSearchParams({ tab: t })))).toEqual(["decisions", "answers", "notices"]);
  const html = renderToStaticMarkup(createElement(ActivityTabs, { tab: "answers", range: "7d" }));
  expect(html).toContain('href="#/activity?tab=answers&amp;range=7d" aria-current="page"');
  expect(html.match(/min-h-11/g)).toHaveLength(3);
  expect(auditHref(parseTableQuery(new URLSearchParams(), AUDIT_SPEC), "30d", "/activity")).toBe("#/activity");
});

test("only Activity marks notices as seen", async () => {
  const src = new Bun.Glob("**/*.tsx").scan(`${import.meta.dir}/../src/web`);
  const users: string[] = [];
  for await (const f of src) if (/<WhatHappened[^>]*\sseen\b/.test(await Bun.file(`${import.meta.dir}/../src/web/${f}`).text())) users.push(f);
  expect(users).toEqual(["pages/activity.page.tsx"]);
});

test("memory lists Global first, then each project with its note count", () => {
  const row = { key: "-w-app", cwd: "/w/app", updatedAt: "2026-11-28T10:00:00.000Z", counts: { goals: 2, tasks: 1 } };
  const html = renderToStaticMarkup(createElement(MemoryList, { items: [row as never] }));
  expect(html.indexOf("#/memory/_global")).toBeLessThan(html.indexOf("#/memory/-w-app"));
  expect(html).toContain("3 notes");
  expect(renderToStaticMarkup(createElement(MemoryList, { items: [] }))).toContain("Global");
});
