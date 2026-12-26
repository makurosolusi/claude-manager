import { describe, expect, test } from "bun:test";
import type { ExitReason, ManagerStatus } from "../src/host/host.types.ts";
import { actionsFor, stopNeedsConfirm } from "../src/web/lib/managers.actions.ts";
import { attentionItems, terminalManagers } from "../src/web/lib/managers.attention.ts";
import { reasonOf } from "../src/web/lib/managers.reason.ts";
import { managerStatus, workersLine } from "../src/web/lib/managers.status.ts";
import { terminalRowStatus } from "../src/web/lib/managers.unified.ts";
import { pausedResumable } from "../src/web/lib/workspace.model.ts";

// test-only fixtures: a fixed clock and minimal records.
const NOW = Date.parse("2026-11-30T12:00:00.000Z");
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
type Src = Parameters<typeof managerStatus>[0];
const src = (status: ManagerStatus, over: Partial<Src> = {}): Src => ({ status, exit: null, lastEventAt: ago(5), createdAt: ago(60), ...over });
const exit = (reason: ExitReason, over: { detail?: string; at?: string } = {}) => ({ code: 1, signal: null, at: ago(0), reason, ...over });
/** The local "10:42" the row prints (managers.status.ts `clockOf`). */
const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });

describe("status vocabulary", () => {
  test("starting and working are info with no reason", () => {
    expect(managerStatus(src("starting"), NOW)).toEqual({ key: "starting", label: "Starting", tone: "info" });
    expect(managerStatus(src("working"), NOW)).toEqual({ key: "working", label: "Working", tone: "info" });
  });
  test("needs you waits for an answer", () => {
    expect(managerStatus(src("needs_you"), NOW)).toEqual({ key: "needs_you", label: "Needs you", tone: "warning", reason: "Waiting for an answer" });
  });
  test("waiting reads as Idle and ready", () => {
    expect(managerStatus(src("waiting"), NOW)).toEqual({ key: "idle", label: "Idle", tone: "success", reason: "Ready for your next message" });
  });
  test("stuck says for how long", () => {
    expect(managerStatus(src("stuck", { lastEventAt: ago(12) }), NOW)).toMatchObject({ label: "Stuck", tone: "warning", reason: "No progress for 12 min" });
  });
  test("reaped is Sleeping and a message wakes it", () => {
    const s = managerStatus(src("suspended", { lastEventAt: ago(40), exit: exit("reaped", { at: ago(10) }) }), NOW);
    expect(s).toMatchObject({ key: "sleeping", label: "Sleeping", tone: "neutral", reason: `Stopped after 30 min idle. A message wakes it. · since ${clock(ago(10))}` });
  });
  test("since says the day when the stop was not today", () => {
    const at = ago(3 * 24 * 60);
    const reason = managerStatus(src("suspended", { exit: exit("owner", { at }) }), NOW).reason!;
    expect(reason).toContain("since Nov 27, ");
  });
  test("owner and host restart are Stopped with their reason and since when", () => {
    expect(managerStatus(src("suspended", { exit: exit("owner") }), NOW)).toMatchObject({ label: "Stopped", tone: "neutral", reason: `Stopped by you · since ${clock(ago(0))}` });
    expect(managerStatus(src("suspended", { exit: exit("host-restart") }), NOW)).toMatchObject({ label: "Stopped", reason: `Cut off by a restart · send a message to continue · since ${clock(ago(0))}` });
  });
  test("quiet when the engine went down: Asleep and calm, nobody stopped it, and no strip asks for Resume", () => {
    const m = src("suspended", { exit: exit("host-stop") });
    expect(managerStatus(m, NOW)).toEqual({ key: "sleeping", label: "Asleep", tone: "neutral", reason: "A message wakes it." });
    expect(pausedResumable(m as never, false)).toBe(false);
  });
  test("budget is Paused", () => {
    expect(managerStatus(src("suspended", { exit: exit("budget") }), NOW)).toMatchObject({ label: "Paused", tone: "warning", reason: `Daily budget reached · since ${clock(ago(0))}` });
  });
  test("suspended mid-work, not by the owner, is Interrupted with the rule, the resume countdown and since when", () => {
    const cut = { ...exit("budget", { at: ago(20) }), problem: "interrupted" as const };
    const lastError = { class: "interrupted" as const, message: "suspended mid-work by the budget guard (runaway); no person rejected it", at: ago(20) };
    const s = managerStatus(src("suspended", { exit: cut, lastError, lastTurnOk: false, resumeAt: new Date(NOW + 10_000).toISOString() }), NOW);
    expect(s).toMatchObject({ key: "stopped", label: "Interrupted", tone: "danger", reason: `${lastError.message} · resuming in 10s · since ${clock(ago(20))}` });
  });
  test("a crash shows its detail and the resume countdown", () => {
    const s = managerStatus(src("exited", { exit: exit("crash", { detail: "exit code 1" }), resumeAt: new Date(NOW + 45_000).toISOString() }), NOW);
    expect(s).toMatchObject({ key: "crashed", label: "Crashed", tone: "danger", reason: "exit code 1 · resuming in 45s" });
  });
  test("a crash loop is its own label", () => {
    expect(managerStatus(src("exited", { exit: exit("crash-loop", { detail: "3 crashes in 10 min" }) }), NOW)).toMatchObject({ key: "crash-loop", label: "Crash loop", tone: "danger", reason: "3 crashes in 10 min" });
  });
  test("a missing transcript is a crash that says so", () => {
    expect(managerStatus(src("exited", { exit: exit("missing-transcript") }), NOW)).toMatchObject({ label: "Crashed", reason: "Transcript missing" });
  });
  test("any other exit is Ended with its reason", () => {
    expect(managerStatus(src("exited", { exit: exit("owner") }), NOW)).toMatchObject({ key: "ended", label: "Ended", tone: "neutral", reason: "Stopped by you" });
    expect(managerStatus(src("exited"), NOW)).toEqual({ key: "ended", label: "Ended", tone: "neutral" });
  });
  test("a missing folder wins over every state", () => {
    expect(managerStatus(src("working", { cwdMissing: true }), NOW)).toEqual({ key: "folder-missing", label: "Folder missing", tone: "danger", reason: "Its folder no longer exists. Forget it." });
  });
});

describe("reason line", () => {
  const warn = { code: "x", severity: "warn" as const, message: "Transcript will be deleted soon", primaryAction: { label: "Restore", verb: "recover", args: { how: "vault" } } };
  const idle = managerStatus(src("waiting"), NOW);
  test("a health warning replaces a calm reason and brings its action", () => {
    expect(reasonOf(idle, warn)).toMatchObject({ text: "Transcript will be deleted soon", tone: "warning", action: { label: "Restore", verb: "recover" } });
    expect(reasonOf(idle, { ...warn, severity: "error" })?.tone).toBe("danger");
  });
  test("a failed state keeps speaking first", () => {
    expect(reasonOf(managerStatus(src("exited", { exit: exit("crash", { detail: "boom" }) }), NOW), warn)).toMatchObject({ text: "boom", tone: "danger" });
  });
  test("an info note's button (Move to Connections) is not offered as the fix for a failure", () => {
    const note = { code: "connection-host-env-ignored", severity: "info" as const, message: "The host's environment sets X", primaryAction: { label: "Move to Connections", verb: "connections.importHostEnv", args: {} } };
    const failed = managerStatus(src("exited", { exit: exit("crash", { detail: "boom" }) }), NOW);
    expect(reasonOf(failed, note)).toEqual({ text: "boom", tone: "danger" });
    expect(reasonOf(idle, note)?.action?.label).toBe("Move to Connections");
  });
  test("doing the work itself is an amber reason with its tooltip", () => {
    const r = reasonOf(idle, undefined, { edit: 20, shell: 5, read: 3, other: 0, dispatch: 1 });
    expect(r).toMatchObject({ text: "Doing the work itself", tone: "warning" });
    expect(r?.tip).toContain("delegate");
    expect(reasonOf(idle, undefined, { edit: 20, shell: 5, read: 3, other: 0, dispatch: 9 })?.text).toBe("Ready for your next message");
  });
  test("a sleeping row shows its reason in muted text", () => {
    expect(reasonOf(managerStatus(src("suspended", { exit: exit("owner") }), NOW))?.tone).toBe("muted");
  });
});

describe("actions per state", () => {
  const m = (over: Partial<Parameters<typeof actionsFor>[0]> = {}) => ({ pinned: false, exit: null, ...over });
  const st = (status: ManagerStatus, e: Src["exit"] = null, over: Partial<Src> = {}) => managerStatus(src(status, { exit: e, ...over }), NOW);
  test("working, needs you and stuck: Open, then Stop, Rename, Make default, Model, Forget apart", () => {
    for (const s of ["working", "needs_you", "stuck"] as const) {
      expect(actionsFor(m(), st(s))).toEqual({ primary: "open", others: ["stop", "rename", "default", "model"], danger: ["forget"] });
    }
  });
  test("idle adds Switch mode", () => {
    expect(actionsFor(m(), st("waiting"))).toEqual({ primary: "open", others: ["stop", "rename", "default", "model", "mode"], danger: ["forget"] });
  });
  test("a pinned manager offers Remove default instead", () => {
    expect(actionsFor(m({ pinned: true }), st("waiting")).others).toContain("undefault");
  });
  test("sleeping, stopped and paused: Resume leads", () => {
    for (const e of [exit("reaped"), exit("owner"), exit("budget")]) {
      expect(actionsFor(m(), st("suspended", e))).toEqual({ primary: "resume", others: ["open", "rename", "default", "model", "mode"], danger: ["forget"] });
    }
  });
  test("stopped on an error, before and after a restart: Resume and everything a stopped one has, plus Start fresh", () => {
    for (const status of ["exited", "suspended"] as const) {
      expect(actionsFor(m(), st(status, exit("crash")))).toEqual({ primary: "resume", others: ["open", "rename", "default", "model", "mode", "fresh"], danger: ["forget"] });
      expect(actionsFor(m({ pinned: true }), st(status, exit("startup-failed"))).others).toContain("undefault");
    }
  });
  test("a lost transcript follows the health action: Restore only with a vault copy, else Start fresh", () => {
    const gone = exit("missing-transcript");
    const lost = (how: string) => ({ primaryAction: { label: "", verb: "recover", args: { how } } });
    for (const status of ["exited", "suspended"] as const) {
      const row = st(status, gone);
      expect(actionsFor(m({ exit: gone }), row, lost("vault"))).toMatchObject({ primary: "restore" });
      for (const warn of [lost("brain"), undefined]) {
        const a = actionsFor(m({ exit: gone }), row, warn);
        expect(a.primary).toBe("fresh");
        expect(a.others).not.toContain("fresh");
      }
    }
    expect(actionsFor(m(), st("suspended", exit("owner")), lost("brain")).primary).toBe("fresh");
  });
  test("a manager that stopped on an error says so after a restart too, with and without a health warning", () => {
    const warn = { code: "x", severity: "error" as const, message: "Startup failed.", primaryAction: { label: "Retry", verb: "recover", args: { how: "resume" } } };
    for (const reason of ["crash", "crash-unsafe", "startup-failed", "crash-loop", "missing-transcript"] as const) {
      const after = st("suspended", exit(reason));
      const before = st("exited", exit(reason));
      expect([after.key, after.label, after.tone]).toEqual([before.key, before.label, "danger"]);
      expect(reasonOf(after)?.text).toBe(`${before.reason} · since ${clock(ago(0))}`);
      expect(reasonOf(after, warn)).toMatchObject({ text: "Startup failed.", tone: "danger", action: { verb: "recover" } });
    }
    expect(st("suspended", exit("crash-loop")).label).toBe("Crash loop");
  });
  test("ended: Resume, Open, Forget", () => {
    expect(actionsFor(m(), st("exited", exit("owner")))).toEqual({ primary: "resume", others: ["open"], danger: ["forget"] });
  });
  test("folder missing: only Forget", () => {
    expect(actionsFor(m(), st("working", null, { cwdMissing: true }))).toEqual({ primary: "forget", others: [], danger: [] });
  });
  test("stop asks only mid-turn or with running workers", () => {
    expect(stopNeedsConfirm({ status: "working" }, 0)).toBe(true);
    expect(stopNeedsConfirm({ status: "waiting" }, 2)).toBe(true);
    expect(stopNeedsConfirm({ status: "waiting" }, 0)).toBe(false);
  });
});

describe("workers, terminal and attention", () => {
  test("workers line", () => {
    expect(workersLine(3, 1)).toBe("3 running · 1 stalled");
    expect(workersLine(0)).toBe("None running");
    expect(workersLine(undefined)).toBe("—");
    expect(workersLine(0, 2)).toBe("2 stalled");
  });
  test("terminal status vocabulary", () => {
    expect(["busy", "waiting", "idle", "unknown"].map((s) => terminalRowStatus({ status: s as never, workers: 0 }).label)).toEqual(["Working", "Needs you", "Idle", "Idle"]);
    expect(terminalRowStatus({ status: "idle", workers: 2 }).label).toBe("Waiting for 2 helpers");
  });

  const other = (id: string, kind: "manager" | "session", stalledWorkers = 0) => ({ sessionId: id, title: null, cwd: "/x/p", source: "live", alive: true, status: "busy", agentId: null, lastTs: null, continueOptions: ["fork"], mainAgent: null, kind, workers: 0, stalledWorkers }) as never;
  const rec = (id: string, status: ManagerStatus, e: Src["exit"] = null) => ({ id, cwd: `/x/${id}`, status, exit: e, lastEventAt: ago(1), createdAt: ago(9), pinned: false }) as never;
  test("only manager sessions count as terminal managers, once", () => {
    const rows = terminalManagers([other("a", "manager"), other("b", "session"), other("c", "manager")], [rec("c", "working")]);
    expect(rows.map((o) => o.sessionId)).toEqual(["a"]);
  });
  const clear = { view: null, count: 0, error: null, fresh: true, allClear: true };
  test("nothing pending is an empty list; a list nobody could read is not", () => {
    expect(attentionItems(clear, [rec("a", "waiting")], [])).toEqual([]);
    expect(attentionItems({ ...clear, allClear: false, error: new Error("x") }, [], []).map((i) => i.text)).toEqual(["Couldn't check what waits on you."]);
  });
  test("what waits on the owner is the one number of the Needs you list, crashes included", () => {
    expect(attentionItems({ ...clear, count: 3, allClear: false }, [rec("a", "exited", exit("crash"))], [])).toEqual([{ key: "needs", text: "3 need you", href: "#/managers/needs-you" }]);
  });
  test("a host manager's stalled workers join the count and link to that manager", () => {
    const items = attentionItems(clear, [{ ...(rec("h", "working") as object), stalledWorkers: 2 } as never], [other("t", "manager", 1), other("p", "session", 5)]);
    expect(items.map((i) => i.text)).toEqual(["3 stalled helpers"]);
    expect(items[0]!.href).toBe("#/sessions/t");
    expect(attentionItems(clear, [{ ...(rec("h", "working") as object), stalledWorkers: 2 } as never], [])[0]!.href).toBe("#/managers/h");
  });
});
