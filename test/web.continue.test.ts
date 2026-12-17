import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { OutsideSession } from "../src/managers/outside.sessions.ts";
import { answerFlow } from "../src/web/components/approval.parts.tsx";
import { historyRows } from "../src/web/components/needs.history.tsx";
import { emptyView, mergeSnapshot, systemRows } from "../src/web/components/manager.session.model.tsx";
import { failureOf, FailurePanel } from "../src/web/components/managers.failure.tsx";
import { OtherSessions } from "../src/web/components/managers.others.tsx";
import { ManagerSessionView } from "../src/web/components/manager.session.view.tsx";
import { alreadyAnswered } from "../src/web/lib/approval.summary.ts";
import { runContinue } from "../src/web/lib/continue.session.ts";
import { ManagersApiError } from "../src/web/lib/managers.client.ts";

// test-only fixtures
const outside = (over: Partial<OutsideSession> = {}): OutsideSession => ({
  sessionId: "s1", title: "Fix tests", cwd: "/Users/me/acme/web", source: "live", alive: false, status: "idle", agentId: null, lastTs: null, continueOptions: ["resume", "fork"], mainAgent: null, recorded: true, kind: "session", workers: 0, ...over,
});
const api409 = (msg: string) => new ManagersApiError("POST", "/api/managers/continue", 409, msg);
const noop = () => {};

describe("approval answer click", () => {
  test("a 409 already answered collapses the card with the device name and refreshes the inbox", async () => {
    let refreshed = 0;
    let collapsed = "";
    const err = await answerFlow(
      async () => { throw new ManagersApiError("POST", "/api/approvals/a1", 409, "already answered by dev1"); },
      noop,
      (e) => ((collapsed = alreadyAnswered(e.serverMessage, { dev1: "Phone" })), true),
      () => { refreshed++; },
    );
    expect(err).toBeNull();
    expect(collapsed).toBe("Already answered by Phone");
    expect(refreshed).toBe(1);
  });

  test("another failure stays on the card as text; success runs onOk then refreshes", async () => {
    const bad = await answerFlow(async () => { throw new ManagersApiError("POST", "/x", 500, "boom"); }, noop, () => true, noop);
    expect(bad).toBe("boom");
    let got = 0;
    expect(await answerFlow(async () => 7, (v) => { got = v; }, () => false, noop)).toBeNull();
    expect(got).toBe(7);
    expect(await answerFlow(async () => { throw new ManagersApiError("POST", "/x", 409, "other"); }, noop, () => false, noop)).toBe("other");
  });
});

describe("continue here", () => {
  test("resume when allowed, fork otherwise, with the cwd", async () => {
    const calls: unknown[][] = [];
    const deps = { continueSession: async (...a: unknown[]) => (calls.push(a), { id: "new1" }), stop: async () => ({}) } as never;
    expect(await runContinue(outside(), {}, deps)).toEqual({ ok: true, id: "new1" });
    await runContinue(outside({ continueOptions: ["fork"] }), {}, deps);
    expect(calls).toEqual([["s1", "resume", "/Users/me/acme/web", "claude"], ["s1", "fork", "/Users/me/acme/web", "claude"]]);
    expect(renderToStaticMarkup(createElement(OtherSessions, { others: [outside(), outside({ sessionId: "s2", continueOptions: ["fork"] })], canWrite: true, busyId: null, fail: null, onContinue: noop }))).toContain("Copy to a new manager");
  });

  test("an outside session continues as its recorded agent: plain stays plain, a manager stays a manager, an unindexed one is the host's call", async () => {
    const agents: unknown[] = [];
    const deps = { continueSession: async (_s: string, _h: string, _c: string, agent: unknown) => (agents.push(agent), { id: "n" }), stop: async () => ({}) } as never;
    await runContinue(outside({ mainAgent: null }), {}, deps);
    await runContinue(outside({ mainAgent: "manager" }), {}, deps);
    await runContinue(outside({ mainAgent: "web-manager" }), { forceFork: true }, deps);
    await runContinue({ sessionId: "s1", cwd: null, continueOptions: ["resume"] }, {}, deps); // nothing known about it: the host decides
    await runContinue({ ...outside({ mainAgent: "manager" }), agent: "claude" }, {}, deps); // an explicit agent wins
    await runContinue(outside({ source: "agents", recorded: undefined }), {}, deps); // running but not in the db yet: agent unknown, not plain
    await runContinue(outside({ source: "agents", recorded: undefined, mainAgent: "manager" }), {}, deps); // the process scan knows it
    expect(agents).toEqual(["claude", "manager", "web-manager", undefined, "claude", undefined, "manager"]);
  });

  test("a 409 use Fork shows the message next to Fork here, which forks", async () => {
    const calls: string[] = [];
    const deps = { continueSession: async (_s: string, how: string) => { calls.push(how); if (how === "resume") throw api409("running in the background; use Fork"); return { id: "n" }; }, stop: async () => ({}) } as never;
    const r = await runContinue(outside(), {}, deps);
    if (r.ok) throw new Error("expected a failure");
    expect(r.fail.fork).toBe(true);
    const html = renderToStaticMarkup(createElement(FailurePanel, { fail: r.fail, busy: false, onSuspend: noop, onFork: noop }));
    expect(html).toContain("use Fork");
    expect(html).toContain("Copy to a new manager");
    expect(await runContinue(outside(), { forceFork: true }, deps)).toEqual({ ok: true, id: "n" });
    expect(calls).toEqual(["resume", "fork"]);
    expect(failureOf(api409("alive")).fork).toBe(false);
  });

  test("a cap 409 offers suspend, and suspending stops that manager before continuing", async () => {
    const order: string[] = [];
    const idle = "0a1b2c3d-0000-4000-8000-000000000001";
    const deps = { continueSession: async () => (order.push("continue"), { id: "n" }), stop: async (id: string) => (order.push(`stop:${id}`), {}) } as never;
    await runContinue(outside(), { suspend: idle }, deps);
    expect(order).toEqual([`stop:${idle}`, "continue"]);
    const f = failureOf(api409(`manager cap reached (3). Stop or suspend one: ${idle}`));
    expect(renderToStaticMarkup(createElement(FailurePanel, { fail: f, busy: false, onSuspend: noop, onFork: noop }))).toContain("Suspend the oldest idle one and continue");
  });
});

describe("system rows", () => {
  const now = Date.parse("2026-12-17T10:00:00Z");
  const rec = { restarts: ["2026-12-17T09:00:00Z", "2026-12-17T09:30:00Z"], exit: null };
  test("crashMax adds N/M on the one merged row; a system event in the chat replaces the record rows", () => {
    expect(systemRows(rec, 3, [], now).map((r) => r.text)).toEqual(["Restarted after crash · 2/3"]);
    expect(systemRows(rec, 3, ["restarted"], now)).toEqual([]);
  });

  test("a system event reduces to a notice row and renders as a slim notice card", () => {
    const view = mergeSnapshot(emptyView(), [{ type: "system", kind: "restored", text: "Restored from the vault" }]);
    expect(view.chat.messages[0]).toMatchObject({ role: "notice", system: "restored", text: "Restored from the vault" });
    const html = renderToStaticMarkup(createElement(ManagerSessionView, {
      manager: { id: "m", cwd: "/a/b", projectKey: "k", brainKey: "k", agent: "manager", mode: "chat", pinned: false, status: "waiting", transcriptPath: null, createdAt: "t", lastEventAt: null, pid: 1, exit: null, restarts: [] },
      view, health: [], approvals: [], requests: [], deviceNames: {}, readOnly: false, reconnecting: false, pending: [],
      earlier: { items: [], before: undefined, loading: false, error: null }, busy: null, error: null,
      actions: { send: noop, dismissPending: noop, interrupt: noop, stop: noop, pin: noop, rename: noop, forget: noop, recover: noop, continueFrom: noop, loadEarlier: noop, checkpoint: noop, mode: noop },
    }));
    expect(html).toContain("Restored from the vault");
    expect(html).toContain("Notice from claude-manager");
  });
});

describe("needs history", () => {
  test("resolved approvals merge with policy history, newest first", () => {
    const appr = { id: "a1", managerId: "m", requestId: "p", tool: "Bash", kind: "tool", input: {}, createdAt: "t", expiresAt: null, status: "allowed", by: "loopback", answeredAt: "2026-11-28T10:00:00Z" } as never;
    const req = { id: "r1", status: "approved", changes: [{ row: "dev", capability: "shell", decision: "allow" }], answeredAt: "2026-11-28T11:00:00Z" } as never;
    const rows = historyRows([appr], [req], {});
    expect(rows.map((r) => r.id)).toEqual(["r1", "a1"]);
    expect(rows[1]!.text).toBe("Bash allowed by this computer");
  });
});
