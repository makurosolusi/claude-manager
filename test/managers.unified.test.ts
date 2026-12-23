import { describe, expect, test } from "bun:test";
import type { ManagerRecord } from "../src/host/host.types.ts";
import type { ManagerRow } from "../src/server/managers.types.ts";
import { attentionItems, type OtherRow } from "../src/web/lib/managers.attention.ts";
import { costToday, filterRows, NO_FILTERS, optionsOf, resumeCommand, unifiedRows } from "../src/web/lib/managers.unified.ts";

const NOW = Date.parse("2026-12-02T17:00:00Z");
const rec = (id: string, over: Partial<ManagerRow> = {}): ManagerRow => ({
  id, cwd: `/Users/dev/spawn/${id}`, projectKey: id, brainKey: id, agent: "manager", mode: "chat", pinned: false, status: "waiting", transcriptPath: null,
  createdAt: "2026-12-02T10:00:00.000Z", lastEventAt: "2026-12-02T16:00:00.000Z", pid: 1, exit: null, restarts: [], ...over,
});
const term = (id: string, over: Partial<OtherRow> = {}): OtherRow => ({
  sessionId: id, title: `title-${id}`, cwd: `/Users/dev/projects/${id}`, source: "agents", alive: true, status: "idle", agentId: null,
  lastTs: "2026-12-02T16:59:00.000Z", continueOptions: ["fork"], mainAgent: "manager", kind: "manager", workers: 0, ...over,
});
const sleeping = (id: string) => rec(id, { status: "suspended", pid: null, exit: { code: 0, signal: null, at: "2026-12-02T04:18:36.477Z", reason: "reaped" } as ManagerRecord["exit"] });

describe("unifiedRows: one list of what runs, and what is only saved", () => {
  const x = unifiedRows({
    managers: [sleeping("zoomin"), rec("smart", { status: "working" })],
    others: [term("pm", { status: "busy", workers: 3, todayUsd: 1.25, mainAgent: "web-manager", division: "Web" }), term("panel"), term("plain", { kind: "session" }), term("gone", { alive: false })],
    now: NOW, home: "/Users/dev", spent: { smart: { level: "ok", spentTodayUsd: 0.75 } },
  });

  test("host-owned and terminal managers that run are in Running now (host rows first, then terminals by project); dead and plain sessions are not", () => {
    expect(x.running.map((r) => [r.key, r.source])).toEqual([["smart", "dashboard"], ["panel", "terminal"], ["pm", "terminal"]]);
  });

  test("a sleeping host manager is Saved, with its Sleeping status, never Running", () => {
    expect(x.saved.map((r) => [r.key, r.status.label, r.running])).toEqual([["zoomin", "Sleeping", false]]);
  });

  test("rows name the project (not the session title), the division and the agent", () => {
    const pm = x.running.find((r) => r.key === "pm")!;
    expect(pm).toMatchObject({ name: "pm", path: "~/projects/pm", division: "Web", agent: "web-manager", workers: 3, workersText: "3 running", costUsd: 1.25, href: "/sessions/pm" });
    expect(x.running.find((r) => r.key === "panel")).toMatchObject({ division: "Default", status: { label: "Idle" }, group: "idle" });
    expect(x.running.find((r) => r.key === "smart")).toMatchObject({ costUsd: 0.75, href: "/managers/smart", group: "working" });
  });

  test("cost today sums the running rows", () => {
    expect(costToday(x.running)).toBe(2);
  });

  test("filters: status, source, division, project and search, each narrowing", () => {
    const f = (over: Partial<typeof NO_FILTERS>) => filterRows(x.running, { ...NO_FILTERS, ...over }).map((r) => r.key);
    expect(f({})).toEqual(["smart", "panel", "pm"]);
    expect(f({ status: ["working"] })).toEqual(["smart", "pm"]);
    expect(f({ source: ["terminal"] })).toEqual(["panel", "pm"]);
    expect(f({ division: ["Default"] })).toEqual(["smart", "panel"]);
    expect(f({ project: ["panel"] })).toEqual(["panel"]);
    expect(f({ q: "WEB-man" })).toEqual(["pm"]);
    expect(f({ q: "nothing" })).toEqual([]);
    expect(optionsOf(x.running, (r) => r.division)).toEqual(["Default", "Web"]);
  });
});

test("a host manager waiting on workers or needing an answer groups right", () => {
  const { running } = unifiedRows({ managers: [rec("a", { status: "needs_you" }), rec("b", { workers: 2 })], others: [term("t", { status: "waiting" })], now: NOW, home: null });
  expect(running.map((r) => [r.key, r.group, r.status.label])).toEqual([["a", "attention", "Needs you"], ["b", "idle", "Waiting for 2 workers"], ["t", "attention", "Needs you"]]);
});

test("a terminal manager waiting for an answer counts as needing attention, linked to its session", () => {
  const items = attentionItems({ view: null, count: 0, error: null, fresh: true, allClear: true }, [], [term("t", { status: "waiting" }), term("u")]);
  expect(items).toEqual([{ key: "terminal", text: "1 waiting in a terminal", href: "#/sessions/t" }]);
});

test("the resume command cds into the project first", () => {
  expect(resumeCommand("abc", "/w/my proj")).toBe('cd "/w/my proj" && claude --resume abc');
  expect(resumeCommand("abc", null)).toBe("claude --resume abc");
});
