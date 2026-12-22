import { describe, expect, test } from "bun:test";
import { completeGuard, step, type GuardRun, type TaskEvent } from "../src/tasks/tasks.machine.ts";
import { BOUNCE_WHY, type RunEvidence, type Task, type TaskStatus } from "../src/tasks/tasks.types.ts";

const task = (status: TaskStatus, o: Partial<Task> = {}): Task => ({
  id: 1, parentId: null, project: "p", cwd: "/p", managerId: "m", scope: "m:0", title: "t", body: "", status, why: null, priority: 2,
  source: "auto", extId: null, assigneeName: null, assigneeRole: null, assigneeModel: null, estMin: null, estTokens: null, branch: null,
  unverified: false, createdAt: 0, updatedAt: 0, startedAt: null, doneAt: null, ...o,
});
const ev = (o: Partial<RunEvidence> = {}): RunEvidence => ({ label: "ok", status: "DONE", need: "none", commits: ["c1"], files: ["a.ts"], ...o });
const run = (o: Partial<GuardRun> = {}): GuardRun => ({ runKey: "k1", role: "coder", live: false, evidence: ev(), merged: true, cleanInBase: false, ...o });

const ALL: TaskStatus[] = ["backlog", "todo", "in_progress", "review", "done", "blocked", "cancelled"];
/** For each event, the status it moves each state to (absent = no change), with only the event's own run present and ended. */
const TABLE: [TaskEvent, Partial<Record<TaskStatus, TaskStatus>>][] = [
  [{ kind: "launch", runKey: "k1", role: "coder" }, { backlog: "in_progress", todo: "in_progress", review: "in_progress", done: "in_progress", blocked: "in_progress" }],
  [{ kind: "reported", runKey: "k1" }, { in_progress: "review", blocked: "review" }],
  [{ kind: "failed", runKey: "k1" }, { in_progress: "blocked", review: "blocked" }],
  [{ kind: "stalled", runKey: "k1", why: "hang 12m" }, { in_progress: "blocked" }],
  [{ kind: "stopped", runKey: "k1", by: "owner" }, { in_progress: "todo" }],
  [{ kind: "lost", runKey: "k1" }, { in_progress: "blocked", review: "blocked" }],
  [{ kind: "complete" }, { review: "done" }],
  [{ kind: "completed" }, { backlog: "done", todo: "done", in_progress: "done", review: "done" }],
  [{ kind: "mirror", status: "todo" }, { backlog: "todo", in_progress: "todo", review: "todo", done: "todo", blocked: "todo", cancelled: "todo" }],
  [{ kind: "mirror", status: "in_progress" }, { backlog: "in_progress", todo: "in_progress", done: "in_progress", blocked: "in_progress", cancelled: "in_progress" }],
  [{ kind: "deleted" }, { backlog: "cancelled", todo: "cancelled", in_progress: "cancelled", review: "cancelled", blocked: "cancelled" }],
  [{ kind: "removed" }, { backlog: "blocked", todo: "blocked", in_progress: "blocked", review: "blocked" }],
];

describe("step: events × states", () => {
  for (const [e, to] of TABLE) {
    test(`${e.kind}${"status" in e ? `:${e.status}` : ""}`, () => {
      for (const s of ALL) expect([s, step(task(s), e, { runs: [run()] })?.status ?? null]).toEqual([s, to[s] ?? null]);
    });
  }
});

describe("done needs evidence", () => {
  test("a run without a verify record keeps the task in Review; the manager's completed overrides it, flagged unverified", () => {
    expect(step(task("review"), { kind: "complete" }, { runs: [run({ evidence: null })] })).toBeNull();
    // A task with no runs (the owner moved it to Review) has nothing to verify: the ticker's check leaves it there.
    expect(step(task("review"), { kind: "complete" }, { runs: [] })).toBeNull();
    const r = step(task("review"), { kind: "completed" }, { runs: [run({ evidence: null })] })!;
    expect(r).toMatchObject({ status: "done", unverified: true });
    expect(r.history[0]).toMatchObject({ kind: "held", why: "no evidence" });
  });
});

describe("guards and reasons", () => {
  test("reported, failed and stopped wait while another linked run is live", () => {
    const runs = [run(), run({ runKey: "k2", live: true })];
    expect(step(task("in_progress"), { kind: "reported", runKey: "k1" }, { runs })).toBeNull();
    expect(step(task("in_progress"), { kind: "failed", runKey: "k1" }, { runs })).toBeNull();
    expect(step(task("in_progress"), { kind: "stopped", runKey: "k1", by: "owner" }, { runs })).toBeNull();
    expect(step(task("in_progress"), { kind: "lost", runKey: "k1" }, { runs })).toBeNull();
  });

  test("why: partial, the failure label cut to 120, the default, stopped-by, lost, removed", () => {
    const r = { runs: [run()] };
    expect(step(task("in_progress"), { kind: "reported", runKey: "k1", partial: true }, r)).toMatchObject({ status: "review", why: "partial" });
    expect(step(task("in_progress"), { kind: "failed", runKey: "k1", why: "x".repeat(200) }, r)!.why).toHaveLength(120);
    expect(step(task("in_progress"), { kind: "failed", runKey: "k1" }, r)!.why).toBe("worker failed");
    expect(step(task("in_progress"), { kind: "stopped", runKey: "k1", by: "owner" }, r)!.why).toBe("stopped by owner");
    expect(step(task("in_progress"), { kind: "lost", runKey: "k1" }, r)!.why).toBe("worker lost (host restart)");
    expect(step(task("todo"), { kind: "removed" }, r)!.why).toBe("manager removed");
    expect(step(task("blocked", { why: "x" }), { kind: "reported", runKey: "k1" }, r)!.why).toBeNull();
  });

  test("history: one status row with old, new and the run key", () => {
    expect(step(task("todo"), { kind: "launch", runKey: "k1", role: "coder" }, { runs: [run({ live: true })] })!.history).toEqual([
      { kind: "status", field: "status", old: "todo", new: "in_progress", why: null, ref: "k1" },
    ]);
  });
});

describe("bounces (§18.4)", () => {
  const launch = (role: string): TaskEvent => ({ kind: "launch", runKey: "k2", role });
  const bounceWhy = (s: TaskStatus, runs: GuardRun[], role = "coder") => step(task(s), launch(role), { runs: [...runs, run({ runKey: "k2", role, live: true })] })!.history[0]!.why;

  test("a re-entry by a role that already ran is a bounce", () => {
    expect(bounceWhy("review", [run()])).toBe(BOUNCE_WHY);
    expect(bounceWhy("done", [run()])).toBe(BOUNCE_WHY);
  });
  test("a re-entry after a FAILED or BLOCKED report is a bounce, whatever the role", () => {
    expect(bounceWhy("blocked", [run({ evidence: ev({ status: "FAILED" }) })], "reviewer")).toBe(BOUNCE_WHY);
    expect(bounceWhy("blocked", [run({ evidence: ev({ status: "BLOCKED" }) })], "reviewer")).toBe(BOUNCE_WHY);
  });
  test("a first launch, or another role after a good report, is not", () => {
    expect(bounceWhy("todo", [])).toBeNull();
    expect(bounceWhy("review", [run()], "reviewer")).toBeNull();
  });
});

describe("completeGuard", () => {
  test("passes when every run ended, is verified, committed and merged", () => {
    expect(completeGuard([run(), run({ runKey: "k2", evidence: ev({ need: "verify", resolved: { how: "check", at: "x", ref: "y" } }) })])).toEqual({ ok: true, unverified: false });
    expect(completeGuard([run({ evidence: null })])).toEqual({ ok: false, reason: "no evidence", unverified: false });
  });
  test("fails on a live run, an unresolved record, files without commits, or an unmerged commit", () => {
    expect(completeGuard([run({ live: true })])).toMatchObject({ ok: false, reason: "running" });
    expect(completeGuard([run({ evidence: ev({ need: "verify" }) })])).toMatchObject({ ok: false, reason: "unverified" });
    expect(completeGuard([run({ evidence: ev({ commits: [] }) })])).toMatchObject({ ok: false, reason: "uncommitted" });
    expect(completeGuard([run({ merged: false })])).toMatchObject({ ok: false, reason: "merge not detected" });
  });
  test("labelled-unverified passes with the flag; clean-and-in-base covers uncommitted and unmerged (§18.2)", () => {
    expect(completeGuard([run({ evidence: ev({ need: "verify", resolved: { how: "labelled-unverified", at: "x", ref: "y" } }) })])).toEqual({ ok: true, unverified: true });
    expect(completeGuard([run({ evidence: ev({ commits: [] }), cleanInBase: true })]).ok).toBe(true);
    expect(completeGuard([run({ merged: false, cleanInBase: true })]).ok).toBe(true);
  });
  test("the manager's own `verify ok` (manager-ok) counts as verified; owner-notified does not (T-920)", () => {
    const by = (how: "manager-ok" | "owner-notified") => run({ evidence: ev({ need: "verify", resolved: { how, at: "x", ref: "y" } }) });
    expect(completeGuard([by("manager-ok")])).toEqual({ ok: true, unverified: false });
    expect(completeGuard([by("owner-notified")])).toMatchObject({ ok: false, reason: "unverified" });
    expect(completeGuard([by("manager-ok"), run({ runKey: "k2", merged: false })])).toMatchObject({ ok: false, reason: "merge not detected" });
  });
  test("a failed run without a record is skipped only when another run has a record (T-920)", () => {
    expect(completeGuard([run({ runKey: "f", evidence: null, merged: false, failed: true }), run()])).toEqual({ ok: true, unverified: false });
    expect(completeGuard([run({ evidence: null, merged: false, failed: true })])).toMatchObject({ ok: false, reason: "no evidence" });
    expect(completeGuard([run({ runKey: "s", evidence: null, merged: false }), run()])).toMatchObject({ ok: false, reason: "no evidence" });
  });
});

describe("E5 complete and E7 completed", () => {
  test("E5: review → done with the unverified flag; a failing guard keeps it in review", () => {
    const lab = run({ evidence: ev({ need: "verify", resolved: { how: "labelled-unverified", at: "x", ref: "y" } }) });
    expect(step(task("review"), { kind: "complete" }, { runs: [lab] })).toMatchObject({ status: "done", unverified: true });
    expect(step(task("review"), { kind: "complete" }, { runs: [run({ merged: false })] })).toBeNull();
  });
  test("E7: no runs → done; merge not detected → held then done", () => {
    expect(step(task("todo"), { kind: "completed" }, { runs: [] })).toMatchObject({ status: "done" });
    const r = step(task("review"), { kind: "completed" }, { runs: [run({ merged: false })] })!;
    expect(r.status).toBe("done");
    expect(r.history.map((h) => [h.kind, h.why])).toEqual([["held", "merge not detected"], ["status", null]]);
  });
  test("E7: files without commits stay, with a held row and the reason", () => {
    const r = step(task("review", { why: "partial" }), { kind: "completed" }, { runs: [run({ evidence: ev({ commits: [] }) })] })!;
    expect(r).toEqual({ status: "review", why: "partial", history: [{ kind: "held", why: "uncommitted" }] });
  });
});
