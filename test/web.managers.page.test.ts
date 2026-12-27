import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ManagerRecord } from "../src/host/host.types.ts";
import type { OutsideSession } from "../src/managers/outside.sessions.ts";
import type { ManagersList } from "../src/server/managers.types.ts";
import { RowDialogs, RowNoticeBar } from "../src/web/components/managers.dialogs.tsx";
import { failureOf, FailurePanel } from "../src/web/components/managers.failure.tsx";
import { OtherSessions } from "../src/web/components/managers.others.tsx";
import { HostDownPanel } from "../src/web/components/managers.states.tsx";
import { ManagersView, type ManagersViewState } from "../src/web/components/managers.view.tsx";
import { ManagersApiError } from "../src/web/lib/managers.client.ts";
import { continueOf, homeCards, homeFromCwds, outsideWhere, parseCap, sortManagers, withManager } from "../src/web/lib/managers.list.ts";
import { summaryOf, worstOf } from "../src/web/lib/managers.live.ts";
import { applyEvent, emptyChat } from "../src/web/lib/managers.model.ts";
import { modelChange, pinChange, renameChange } from "../src/web/lib/managers.row.use.ts";

const rec = (id: string, over: Partial<ManagerRecord> = {}): ManagerRecord => ({
  id, cwd: `/Users/dev/code/${id}`, projectKey: id, brainKey: id, agent: "manager", mode: "chat", pinned: false, status: "waiting", transcriptPath: null,
  createdAt: "2026-11-28T10:00:00.000Z", lastEventAt: "2026-11-28T10:05:00.000Z", pid: null, exit: null, restarts: [], ...over,
});
const outside = (over: Partial<OutsideSession> = {}): OutsideSession => ({
  sessionId: "s1", title: "Refactor", cwd: "/Users/dev/code/zed", source: "both", alive: true, status: "busy", agentId: "ab12", lastTs: null, continueOptions: ["fork"], mainAgent: null, kind: "session", workers: 0, ...over,
});
const list = (managers: ManagerRecord[], others: OutsideSession[] = []): ManagersList => ({ managers, others, max: 3 });

const noop = () => {};
const view = (over: Partial<ManagersViewState> = {}, data: ManagersList | undefined = list([])) =>
  renderToStaticMarkup(createElement(ManagersView, {
    live: { data, error: undefined, loading: false, connected: true, summaries: {}, health: {}, reload: noop },
    canWrite: true, readOnly: false, hostBusy: false, busyId: null, otherFail: null,
    onStartHost: noop, onNew: noop, onContinue: noop, ...over,
  }));

describe("managers list model", () => {
  test("pinned rows come first, then newest created; activity never moves a row", () => {
    const rows = sortManagers([rec("old", { createdAt: "2026-11-28T09:00:00.000Z" }), rec("new"), rec("pin", { pinned: true, createdAt: "2026-11-01T00:00:00.000Z" })]);
    expect(rows.map((m) => m.id)).toEqual(["pin", "new", "old"]);
    const busy = sortManagers([rec("old", { createdAt: "2026-11-28T09:00:00.000Z", lastEventAt: "2026-12-01T00:00:00.000Z", status: "working" }), rec("new")]);
    expect(busy.map((m) => m.id)).toEqual(["new", "old"]);
  });

  test("Home's cards: picked by need (needs you, busy, open, stopped), shown in the stable order; a state change moves nothing", () => {
    const at = (h: number) => `2026-11-28T${String(h).padStart(2, "0")}:00:00.000Z`;
    const rows = [
      rec("n1", { createdAt: at(1), status: "needs_you" }), rec("w2", { createdAt: at(2), status: "working" }), rec("s3", { createdAt: at(3), status: "suspended" }),
      rec("i4", { createdAt: at(4) }), rec("i5", { createdAt: at(5) }), rec("s6", { createdAt: at(6), status: "exited" }), rec("i7", { createdAt: at(7) }), { ...rec("b8", { createdAt: at(8) }), workers: 2 },
    ];
    const ids = (r: typeof rows) => homeCards(r, 6).map((m) => m.id);
    expect(ids(rows)).toEqual(["b8", "i7", "i5", "i4", "w2", "n1"]); // the old busy ones stay in; the stopped ones give way
    expect(ids(rows.map((m) => (m.id === "i5" ? { ...m, status: "working" as const } : m)))).toEqual(["b8", "i7", "i5", "i4", "w2", "n1"]);
    expect(homeCards(rows.slice(0, 3), 6).map((m) => m.id)).toEqual(["s3", "w2", "n1"]);
  });

  test("a status frame replaces the row, an unknown manager is appended", () => {
    const l = withManager(list([rec("a")]), rec("a", { status: "working" }));
    expect(l.managers[0]?.status).toBe("working");
    expect(withManager(l, rec("b")).managers.map((m) => m.id)).toEqual(["a", "b"]);
  });

  test("a status frame keeps the row's missing-folder flag", () => {
    const l = withManager({ ...list([]), managers: [{ ...rec("a"), cwdMissing: true }] }, rec("a", { status: "working" }));
    expect(l.managers[0]?.cwdMissing).toBe(true);
  });

  test("home is guessed from a user directory", () => {
    expect(homeFromCwds(["/srv/app", "/Users/dev/code/x"])).toBe("/Users/dev");
    expect(homeFromCwds(["/srv/app"])).toBeNull();
  });

  test("summary counts running workers and keeps the turn cost", () => {
    let c = applyEvent(emptyChat(), { type: "message", msgId: "m", text: "", toolUses: [{ id: "t1", name: "Agent", input: {} }, { id: "t2", name: "Bash", input: {} }] });
    c = applyEvent(c, { type: "turn_end", subtype: "success", isError: false, costUsd: 0.42, durationMs: 1, terminalReason: null, userMessageUuid: null });
    expect(summaryOf(c)).toEqual({ costUsd: 0.42, workers: 1 });
    expect(worstOf([{ severity: "info" }, { severity: "error" }, { severity: "warn" }])?.severity).toBe("error");
  });
});

describe("continue options", () => {
  test("resume is offered only when the host allows it, otherwise fork", () => {
    expect(continueOf({ continueOptions: ["resume", "fork"] })).toMatchObject({ how: "resume", label: "Continue in dashboard" });
    expect(continueOf({ continueOptions: ["fork"] })).toMatchObject({ how: "fork", label: "Copy to a new manager" });
  });

  test("where a session runs", () => {
    expect(outsideWhere({ alive: true, agentId: "ab12" })).toBe("In terminal (ab12)");
    expect(outsideWhere({ alive: false, agentId: null })).toBe("Background");
  });

  test("other sessions render the right action, and none when read-only", () => {
    const props = { others: [outside(), outside({ sessionId: "s2", alive: false, agentId: null, continueOptions: ["resume", "fork"] })], busyId: null, fail: null, onContinue: noop };
    const html = renderToStaticMarkup(createElement(OtherSessions, { ...props, canWrite: true }));
    expect(html).toContain("Copy to a new manager");
    expect(html).toContain("Continue in dashboard");
    expect(html).toContain("Background");
    expect(renderToStaticMarkup(createElement(OtherSessions, { ...props, canWrite: false }))).not.toContain("<button");
  });
});

describe("managers page", () => {
  const live = (data: ManagersList | undefined, over: Partial<ManagersViewState["live"]> = {}) => ({ data, error: undefined, loading: false, connected: true, summaries: {}, health: {}, reload: noop, ...over });

  test("renders the table and the phone cards from fixtures, pinned first", () => {
    const html = view({ live: live(list([rec("alpha"), rec("beta", { pinned: true, status: "working" })]), { summaries: { beta: { costUsd: 0, workers: 2 } } }), spent: { beta: { level: "ok", spentTodayUsd: 0.42 } } });
    expect(html).toContain("2 running");
    expect(html).toContain("est. $0.42 today ·");
    expect(html).toContain("Managers plan work and hand it to helpers. Your main Claude session is one too.");
    expect(html).toContain("Running managers");
    expect(html.indexOf('href="#/managers/beta"')).toBeLessThan(html.indexOf('href="#/managers/alpha"')); // working before idle
    expect(html).toContain("<table");
    expect(html).toContain("overflow-x-auto");
    expect(html).toContain("~/code/beta");
    expect(html).toContain("Default");
    expect(html).toContain("Working");
    expect(html).toContain("<time");
    expect(html).toContain("Dashboard chat");
    expect(html).toContain("size-11");
    expect(html).toContain("New manager");
    expect(html).toContain("#/managers/beta");
  });

  test("the header has only New manager: no Devices button, no host chip, no own-work section", () => {
    const html = view({}, list([rec("alpha")]));
    expect(html).not.toContain("Devices");
    expect(html).not.toContain("Host running");
    expect(html).not.toContain("Own work");
    expect(html).toContain("Running");
  });

  test("an owner name replaces the project name", () => {
    expect(view({}, list([rec("alpha", { name: "Planner" })]))).toContain("Planner");
  });

  test("the summary never says Nothing needs you before the list was read, and lists the silent workers", () => {
    const html = view({}, list([rec("alpha")], [{ ...outside({ kind: "manager" }), stalledWorkers: 2 } as OutsideSession]));
    expect(html).not.toContain("Nothing needs you");
    expect(html).toContain("Checking what waits on you…");
    expect(html).toContain("2 stalled helpers");
  });

  test("each session appears once, and plain sessions stay off the Managers tab", () => {
    const html = view({}, list([rec("alpha")], [outside({ sessionId: "p1", cwd: "/Users/dev/code/plainproj" }), outside({ sessionId: "t1", kind: "manager", cwd: "/Users/dev/code/termproj", agentId: "ab12" })]));
    expect(html).not.toContain("plainproj");
    expect(html.split("Manager · termproj").length - 1).toBe(2); // once in the table (md+), once in the card list (phone)
    expect(html).toContain("Terminal");
    expect(html).toContain("Continue in dashboard");
    expect(html).toContain("so we start a new manager with a copy of its conversation"); // still open in a terminal: a copy, never two writers
    expect(html).toContain("Copy attach command");
    expect(html).toContain("#/sessions/t1");
  });

  test("a sleeping host manager sits in Saved managers (not running), never in Running managers", () => {
    const asleep = rec("zoomin", { status: "suspended", exit: { code: 0, signal: null, at: "2026-11-28T10:30:00.000Z", reason: "reaped" } });
    const html = view({}, list([asleep, rec("alpha", { status: "working" })]));
    expect(html).toContain("Saved managers (not running)");
    expect(html).toContain("Not running — send a message or Resume to start.");
    expect(html.indexOf('href="#/managers/zoomin"')).toBeGreaterThan(html.indexOf("Saved managers (not running)"));
    expect(html.indexOf('href="#/managers/alpha"')).toBeLessThan(html.indexOf("Saved managers (not running)"));
    expect(html).toMatch(/Running managers<span[^>]*>1</);
  });

  test("nothing running: the Running managers empty state, saved ones still listed", () => {
    const asleep = rec("zoomin", { status: "suspended", exit: { code: 0, signal: null, at: "2026-11-28T10:30:00.000Z", reason: "reaped" } });
    const html = view({}, list([asleep]));
    expect(html).toContain("No managers are running.");
    expect(html).toContain("Saved managers (not running)");
    expect(html).not.toContain("claude --agent");
    const empty = /aria-label="Nothing running".*?<\/button>/.exec(html)![0];
    expect(empty).toContain("New manager");
    expect(view({ canWrite: false, readOnly: true }, list([asleep]))).not.toMatch(/>New manager<\/button>/);
  });

  test("the row menu follows the state", () => {
    const menu = (r: ManagerRecord) => view({}, list([r]));
    const idle = menu(rec("a"));
    for (const t of ["Open", "Stop", "Rename", "Make default", "Model", "Return to terminal", "Forget"]) expect(idle).toContain(t);
    expect(idle).not.toContain("Resume");
    const asleep = menu(rec("a", { status: "suspended", exit: { code: null, signal: null, at: "2026-11-28T10:30:00.000Z", reason: "reaped" } }));
    expect(asleep).toContain("Sleeping");
    expect(asleep).toContain("Resume");
    expect(asleep).not.toContain(">Stop<");
    const gone = menu(rec("a", { status: "exited", exit: { code: 1, signal: null, at: "2026-11-28T10:30:00.000Z", reason: "missing-transcript" } }));
    expect(gone).not.toContain("Restore from backup"); // no vault copy known: the host would refuse it
    expect(gone).toContain("Start fresh with project memory");
    const lost = rec("a", { status: "exited", exit: { code: 1, signal: null, at: "2026-11-28T10:30:00.000Z", reason: "missing-transcript" } });
    const health = { a: { code: "session-missing", severity: "error" as const, message: "Transcript missing.", primaryAction: { label: "Restore", verb: "recover", args: { how: "vault" } } } };
    expect(view({ live: { data: list([lost]), error: undefined, loading: false, connected: true, summaries: {}, health, reload: noop } })).toContain("Restore from backup");
    const missing = view({}, { ...list([]), managers: [{ ...rec("a"), cwdMissing: true }] });
    expect(missing).toContain("Folder missing");
    expect(missing).toContain("Its folder no longer exists. Forget it.");
    expect(missing).not.toContain("Rename");
  });

  test("forget and stop-while-working confirms say what happens", () => {
    const m = rec("a");
    const props = { ctl: {} as never, onClose: noop };
    const forget = renderToStaticMarkup(createElement(RowDialogs, { ...props, asking: { kind: "forget", m, workers: 0 } }));
    expect(forget).toContain("Forget this manager?");
    expect(forget).toContain("Stops it if running and removes it from this list, along with its default-for-project setting and any temporary permissions it gave. Its conversation stays in Sessions, and its decisions and project memory are kept.");
    expect(forget).toContain("Forget manager");
    const stop = renderToStaticMarkup(createElement(RowDialogs, { ...props, asking: { kind: "stop", m, workers: 3 } }));
    expect(stop).toContain("Stop this manager?");
    expect(stop).toContain("The current turn ends and its 3 running helpers stop. You can resume it later.");
    expect(stop).toContain("Stop manager");
  });

  test("Make default, Rename and Model undo to the exact previous value", async () => {
    const calls: string[] = [];
    const api = {
      pin: async (id: string, on: boolean) => { calls.push(`pin ${id} ${on}`); return {}; },
      prevDefault: async () => undefined,
      rename: async (id: string, n: string | null) => { calls.push(`rename ${id} ${n}`); return {} as never; },
      model: async (id: string, mo: string | null) => { calls.push(`model ${id} ${mo}`); return {} as never; },
    };
    const m = rec("a", { name: "Old", model: "sonnet" });
    for (const c of [pinChange(m, true, api), renameChange(m, "New", api), modelChange(m, null, api)]) { await c.doIt(); await c.back(); }
    expect(calls).toEqual(["pin a true", "pin a false", "rename a New", "rename a Old", "model a null", "model a sonnet"]);
    await renameChange(rec("b"), "X", api).back();
    expect(calls.at(-1)).toBe("rename b null");
  });

  test("Undo of Make default re-pins the previous default", async () => {
    const calls: string[] = [];
    const api = {
      pin: async (id: string, on: boolean) => { calls.push(`pin ${id} ${on}`); return {}; },
      prevDefault: async () => "old",
      rename: async () => ({}) as never,
      model: async () => ({}) as never,
    };
    const c = pinChange(rec("new"), true, api);
    await c.doIt();
    await c.back();
    expect(calls).toEqual(["pin new true", "pin old true"]);
  });

  test("a notice shows Done with Undo", () => {
    const html = renderToStaticMarkup(createElement(RowNoticeBar, { notice: { tone: "success", text: "Done", action: { label: "Undo", run: noop } }, onClose: noop }));
    expect(html).toContain("Done");
    expect(html).toContain("Undo");
  });

  test("read-only shows the CLI hint and no buttons", () => {
    const html = view({ canWrite: false, readOnly: true }, list([rec("alpha")], [outside({ kind: "manager", agentId: "ab12" })]));
    expect(html).toContain("claude-manager run");
    expect(html).not.toMatch(/<button[^>]*>(Stop|Resume|Open|Continue)/);
    expect(html).not.toContain("New manager");
    expect(html).not.toContain("More actions");
  });

  test("empty state offers New manager", () => {
    const html = view();
    expect(html).toContain("No managers yet");
    expect(html).toContain("Start one to plan work and hand it to helpers.");
    expect(html).toContain("New manager");
  });

  test("loading shows a skeleton and nothing else", () => {
    const html = view({ live: { data: undefined, error: undefined, loading: true, connected: true, summaries: {}, health: {}, reload: noop } });
    expect(html).toContain("Loading managers…");
    expect(html).toContain('role="status"');
    expect(html).not.toContain("<table");
  });

  test("an error says what failed and offers Try again", () => {
    const html = view({ live: { data: undefined, error: new Error("network is down"), loading: false, connected: true, summaries: {}, health: {}, reload: noop } });
    expect(html).toContain("Couldn&#x27;t load managers. network is down.");
    expect(html).toContain("Try again");
  });

  test("a socket that just dropped shows nothing yet; the banner after 1.5 s is in web.line.pages.test.tsx", () => {
    const html = view({ live: { data: list([rec("a")]), error: undefined, loading: false, connected: false, summaries: {}, health: {}, reload: noop } });
    expect(html).toContain("Live · every");
    expect(html).not.toMatch(/Reconnecting|paused/);
  });

  test("host down shows the cause and Start host, read-only shows the hint instead", () => {
    const err = new ManagersApiError("GET", "/api/managers", 503, "host did not start: port busy", true);
    const live = { data: undefined, error: err, loading: false, connected: true, summaries: {}, health: {}, reload: noop };
    const html = view({ live });
    expect(html).toContain("host did not start: port busy");
    expect(html).toContain("Start host");
    expect(html).not.toContain(">Stopped<"); // the host state lives in the sidebar, not in the summary
    expect(html).toContain("Working now"); // its cell now says who works
    expect(html).toContain("No bots working");
    const ro = renderToStaticMarkup(createElement(HostDownPanel, { cause: "x", canWrite: false, busy: false, onStart: noop }));
    expect(ro).not.toContain("Start host");
    expect(ro).toContain("claude-manager run");
  });
});

describe("cap error", () => {
  const msg = "manager cap reached (3). Stop or suspend one: 0a1b2c3d-0000-4000-8000-000000000001";
  test("parses the cap and the oldest idle id", () => {
    expect(parseCap(msg)).toEqual({ max: 3, idleId: "0a1b2c3d-0000-4000-8000-000000000001" });
    expect(parseCap("manager cap reached (3). Stop or suspend one: none is idle")).toEqual({ max: 3, idleId: null });
    expect(parseCap("boom")).toBeNull();
  });

  test("the panel shows the text and the suspend button for a 409 cap", () => {
    const f = failureOf(new ManagersApiError("POST", "/api/managers", 409, msg));
    const html = renderToStaticMarkup(createElement(FailurePanel, { fail: f, busy: false, onSuspend: noop }));
    expect(html).toContain("manager cap reached (3)");
    expect(html).toContain("Suspend the oldest idle one and continue");
  });

  test("no suspend button when nothing is idle or the error is not a cap", () => {
    const none = renderToStaticMarkup(createElement(FailurePanel, { fail: failureOf(new ManagersApiError("POST", "/api/managers", 409, "manager cap reached (3). Stop or suspend one: none is idle")), busy: false, onSuspend: noop }));
    expect(none).not.toContain("Suspend");
    expect(renderToStaticMarkup(createElement(FailurePanel, { fail: failureOf(new Error("bad cwd")), busy: false, onSuspend: noop }))).not.toContain("<button");
  });
});
