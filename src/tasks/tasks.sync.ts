import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { OWNER_ASSIGNEE } from "../host/drive.rules.ts";
import type { ManagerRecord } from "../host/manager.record.ts";
import type { WorkerView } from "../host/workers.types.ts";
import { expectedMs } from "../supervise/watchdog.expect.ts";
import type { ChannelOrigin } from "../telegram/telegram.types.ts";
import { ridOf, type ReportRecord } from "../verify/verify.types.ts";
import { holdOf } from "./tasks.decide.ts";
import type { GitCheck } from "./tasks.git.ts";
import { finder, firstNamed, labelledRefs, linkLaunch } from "./tasks.link.ts";
import { delivered, parkAfterIdle } from "./tasks.parked.ts";
import { completeGuard, step, VERIFIED_HOW, type GuardRun, type TaskEvent } from "./tasks.machine.ts";
import { projectFiles, removedTreeInMain, treeOf } from "./tasks.proof.ts";
import { closeAgain, rememberDone } from "./tasks.reopen.ts";
import { addHistory, applyStep, endRun, getTask, listTasks, openRuns, refreshRun, runsOf, updateFields, upsertRun, upsertTask, type TaskPatch } from "./tasks.store.ts";
import { isOwnRequest, OPEN_STATUSES, STUCK_WHY, workerKeyOf, type RunEvidence, type RunOutcome, type Task, type TaskRun } from "./tasks.types.ts";

// The run side of the task ticker (plan §1, §7, §18): folds each manager's workerList and verify records into task runs and
// status moves, resolves lost runs and removed managers, and completes Review tasks whose guard passes. Every status change
// goes through the pure machine and a compare-and-set (`applyStep`).

/** What the ticker needs of the manager registry (`ManagerRegistry`); tests pass a fake. */
export interface TasksHost {
  list(): (Pick<ManagerRecord, "id" | "cwd" | "projectKey" | "brainKey" | "transcriptPath"> & Partial<Pick<ManagerRecord, "exit">>)[];
  /** Adds `note` to what the chat reads at the start of its next turn; a worker note (`workerControl`) starts one in an idle chat. */
  recordExit(id: string, patch: { exit: ManagerRecord["exit"]; note: string }): unknown;
  workerList(id: string): WorkerView[];
  workerControl(id: string): {
    workers: { brief(taskId: string): { prompt: string } | null | undefined; said?(taskId: string): string | null };
    note(text: string): Promise<void>;
  };
  send(id: string, text: string, uuid: string): Promise<void>;
  /** Whether a turn of the chat is open now. */
  workNow?(id: string): { working: boolean };
}

export interface SyncCtx {
  db: Database;
  host: TasksHost;
  git: GitCheck;
  log: (line: string) => void;
  now: () => number;
  /** The verify record of a run (`readRecord`); null when there is none. */
  record: (key: string, rid: string) => ReportRecord | null;
  /** Marks a brain task item done (the `brain.item` verb's write, by "tasks"). */
  brainDone: (key: string, id: string) => void;
  /** Workers that started before this and have already ended are history, not launches. */
  since: number;
  reviewChecked: Map<number, number>;
  /** What each held Review task stood on when git was last asked, and what it answered. */
  reviewSeen?: Map<number, { key: string; at: number; runs: GuardRun[] }>;
  /** The Telegram chat of a task the manager made at `at`; null unless made in a turn its owner's Telegram message started. */
  originOf?: (managerId: string, at: number) => ChannelOrigin | null;
}

/** A Review task is checked for completion at most this often. */
export const REVIEW_CHECK_MS = 60_000;
/** While the main branch stands still, git is asked about a held Review task only this often. */
export const REVIEW_RECHECK_MS = 24 * 3_600_000;
/** A Review task whose guard still fails this long after it last changed gets why = "Not closed: <reason>", so it does not sit silently. */
export const REVIEW_STUCK_MS = 2 * 60 * 60_000;
const MIN_MS = 60_000;
const LIVE = new Set(["running", "stopping", "paused"]);

export const evidenceOf = (r: ReportRecord): RunEvidence => ({
  label: r.label, status: r.status, need: r.need, ...(r.resolved ? { resolved: r.resolved } : {}), commits: r.commits, files: r.files,
});

/** A run's outcome from its evidence: PARTIAL → partial; nothing to verify or resolved by diff/check/review → verified; else unverified. */
export function outcomeOf(e: RunEvidence | null): RunOutcome {
  if (e?.status === "PARTIAL") return "partial";
  return e && (e.need === "none" || (e.resolved && VERIFIED_HOW.has(e.resolved.how))) ? "verified" : "unverified";
}

/** The run's verify record, or null (no agent id yet, or an unreadable record: logged). */
function recordOf(s: SyncCtx, managerId: string, rid: string | null): ReportRecord | null {
  if (!rid) return null;
  try {
    return s.record(managerId, rid);
  } catch (err) {
    s.log(`tasks: verify record ${rid} of ${managerId} unreadable: ${(err as Error).message}`);
    return null;
  }
}

/** The guard's view of a task's runs; git is asked only when the event can complete the task. */
export async function guardRuns(s: SyncCtx, t: Task, withGit: boolean): Promise<GuardRun[]> {
  const out: GuardRun[] = [];
  for (const r of runsOf(s.db, t.id)) {
    const e = r.evidence;
    let merged = false;
    let cleanInBase = false;
    if (withGit && e && r.endedAt !== null) {
      merged = true;
      for (const sha of e.commits) if (!(merged = await s.git.merged(t.cwd, sha))) break;
      // Squash or rebase merges rewrite the commits: the task's branch (merged, or gone with its head in the base) still shows the merge.
      if (!merged && t.branch) merged = await s.git.branchMerged(t.cwd, t.branch, e.commits.at(-1) ?? null);
      // The squash fallback only for a run with no commits of its own: a branch's own commits must be in the base (merged).
      if (!e.commits.length) cleanInBase = (await s.git.cleanInBase(t.cwd, e.files, r.endedAt)) || (await removedTreeInMain(s.git, t.cwd, e.files, r.startedAt));
    }
    out.push({ runKey: r.runKey, role: r.role, live: r.endedAt === null, evidence: e, merged, cleanInBase, failed: r.outcome === "failed" });
  }
  return out;
}

/** Fixes the outcomes of a task's runs as it closes: "unverified" is final only now (§7), a run still unresolved stays unverified. */
export function settleOutcomes(db: Database, taskId: number): void {
  for (const run of runsOf(db, taskId)) {
    if (run.outcome === "verified" || run.outcome === "unverified") {
      db.run("UPDATE task_runs SET outcome = ? WHERE manager_id = ? AND run_key = ?", [outcomeOf(run.evidence), run.managerId, run.runKey]);
    }
  }
}

/** The reason of the task's last "held" history row; null when it has none. */
const lastHeld = (db: Database, taskId: number): string | null =>
  db.query<{ why: string | null }, [number]>("SELECT why FROM task_history WHERE task_id = ? AND kind = 'held' ORDER BY id DESC LIMIT 1").get(taskId)?.why ?? null;

/**
 * Applies `ev` to task `taskId` (compare-and-set); on done, fixes the runs' outcomes and writes a brain item back. True when it moved.
 * `seen` gets the guard's view of the runs (the Review check flags a task that stays stuck).
 */
export async function fire(s: SyncCtx, taskId: number, ev: TaskEvent, by: string, seen?: (runs: GuardRun[]) => void): Promise<boolean> {
  const t = getTask(s.db, taskId);
  if (!t) return false;
  const runs = await guardRuns(s, t, ev.kind === "complete" || ev.kind === "completed");
  seen?.(runs);
  // An aside run moves nothing when it ends, so it must not hold back another run's move; a close still waits for it.
  const aside = ev.kind === "reported" || ev.kind === "failed" || ev.kind === "stopped" || ev.kind === "lost"
    ? new Set(runsOf(s.db, t.id).filter((x) => x.aside).map((x) => x.runKey)) : null;
  const r = step(t, ev, { runs: aside ? runs.filter((x) => !aside.has(x.runKey)) : runs });
  const at = s.now();
  // A hold that only repeats the last one (the manager says "completed" again) is not written again.
  if (r && r.status === t.status && r.why === t.why) {
    r.history = r.history.filter((h) => h.kind !== "held" || h.why !== lastHeld(s.db, t.id));
    if (!r.history.length) return false;
  }
  // A close by the Review check after a hold says so.
  const was = r && ev.kind === "complete" ? lastHeld(s.db, t.id) : null;
  if (r && was) r.history = r.history.map((h) => (h.kind === "status" ? { ...h, why: `closed by itself: was held as "${was}", the check passes now` } : h));
  if (!r || !applyStep(s.db, t, r, by, at)) return false;
  if (r.status !== "done" || t.status === "done") return r.status !== t.status;
  settleOutcomes(s.db, t.id);
  if (t.source === "brain" && t.extId) {
    try {
      s.brainDone(t.scope, t.extId);
    } catch (err) {
      s.log(`tasks: brain item ${t.extId} of ${t.scope} not marked done: ${(err as Error).message}`);
    }
  }
  return true;
}

/** A helper's run rows (one per task it worked on), the latest first. */
const helperRuns = (db: Database, managerId: string, key: string) =>
  db.query<{ runKey: string; taskId: number; endedAt: number | null }, [string, string]>(`SELECT run_key AS runKey, task_id AS taskId, ended_at AS endedAt FROM task_runs
    WHERE manager_id = ?1 AND (run_key = ?2 OR substr(run_key, 1, length(?2) + 3) = ?2 || '@T-') ORDER BY COALESCE(resumed_at, started_at) DESC, ended_at DESC`).all(managerId, key);

/** The record, unless it was written before the run's last resume: then it says nothing about the follow-up. */
const sinceResume = (rec: ReportRecord | null, run: TaskRun): ReportRecord | null =>
  rec && (run.resumedAt == null || Date.parse(rec.at) > run.resumedAt) ? rec : null;

/** Whether the helper ran again after this run, for another task: its verify record now speaks of that one. */
const ranLater = (db: Database, run: TaskRun): boolean =>
  !!db.query("SELECT 1 FROM task_runs WHERE manager_id = ? AND rid = ? AND run_key <> ? AND COALESCE(resumed_at, started_at) > ?")
    .get(run.managerId, run.rid, run.runKey, run.resumedAt ?? run.startedAt);

/** A run's move of its task; an `aside` run makes none. */
async function moveBy(s: SyncCtx, run: TaskRun, ev: TaskEvent): Promise<void> {
  if (!run.aside) await fire(s, run.taskId, ev, "host");
}

/**
 * A person or the manager put the task in progress and no run since has changed anything: the work has not happened, so a report
 * does not move it. A spell a helper opened (its status row names the run) moves as before: the task may be that helper's whole job.
 */
function workNotDone(db: Database, run: TaskRun): boolean {
  if (getTask(db, run.taskId)?.status !== "in_progress") return false;
  const opened = db.query<{ at: number; ref: string | null }, [number]>(
    "SELECT at, ref FROM task_history WHERE task_id = ? AND kind = 'status' AND new = 'in_progress' ORDER BY id DESC LIMIT 1").get(run.taskId);
  if (!opened) return false;
  const runs = runsOf(db, run.taskId);
  if (runs.some((r) => r.runKey === opened.ref)) return false;
  return !runs.some((r) => (r.runKey === run.runKey || (r.endedAt !== null && r.endedAt >= opened.at)) && delivered(r.evidence));
}

/** The assignee patch of a launch or resume; one that takes the task off the owner marks the row, so `parkAfterIdle` can give it back. */
function assignRun(db: Database, id: number, patch: TaskPatch, runKey: string, at: number): void {
  const owners = getTask(db, id)?.assigneeName === OWNER_ASSIGNEE;
  updateFields(db, id, patch, "host", at, undefined, owners ? runKey : undefined);
}

/** Open tasks of this manager or project: the link candidates. */
function candidates(db: Database, m: Pick<ManagerRecord, "id" | "projectKey">): Task[] {
  const seen = new Map<number, Task>();
  for (const f of [{ managerId: m.id }, { project: m.projectKey }]) for (const t of listTasks(db, { ...f, status: [...OPEN_STATUSES], limit: 200 }).items) seen.set(t.id, t);
  return [...seen.values()];
}

/** Links a new launch to a task (or makes one), records the run, and moves a linked task to in_progress. */
async function launch(s: SyncCtx, m: Pick<ManagerRecord, "id" | "cwd" | "projectKey">, scope: string, w: WorkerView, runKey: string): Promise<void> {
  const now = s.now();
  const brief = s.host.workerControl(m.id).workers.brief(w.taskId)?.prompt ?? "";
  const res = linkLaunch({ managerId: m.id, project: m.projectKey, scope, description: w.description, brief, name: w.name ?? null, now },
    { byId: (id) => getTask(s.db, id), byExt: (sc, ext) => mirrored(s.db, sc, ext), open: candidates(s.db, m),
      hasLiveRun: (id) => runsOf(s.db, id).some((r) => r.endedAt === null) });
  const assignee = { assigneeName: w.name ?? null, assigneeRole: w.type };
  const estMin = Math.round(expectedMs(w.type, brief) / MIN_MS);
  const taskId = "create" in res
    ? upsertTask(s.db, { project: m.projectKey, cwd: m.cwd, managerId: m.id, scope, title: res.create.title, source: "auto", status: "in_progress", ...assignee, estMin }, "host", now).task.id
    : res.taskId;
  if (!("create" in res)) {
    // The minutes of his request are the manager's plan of the whole; one helper's share must not stand in for them.
    const own = isOwnRequest(getTask(s.db, taskId)!);
    assignRun(s.db, taskId, own ? assignee : { ...assignee, estMin }, runKey, now);
  }
  upsertRun(s.db, { managerId: m.id, runKey, taskId, agentId: w.agentId, name: w.name ?? null, role: w.type, model: null, wstatus: w.status, link: res.link,
    rid: w.agentId ? ridOf(w.agentId) : null, startedAt: Date.parse(w.startedAt) || now });
  addHistory(s.db, taskId, { kind: "run", new: runKey, why: res.link, ref: w.name ?? w.type }, "host", now);
  if (!("create" in res)) await fire(s, taskId, { kind: "launch", runKey, role: w.type }, "host");
}

/** A mirrored row (manager TaskCreate, or an auto row that took its number, §18.11) by scope and number. */
export const mirrored = (db: Database, scope: string, extId: string): Task | null => {
  const r = db.query<{ id: number }, [string, string]>("SELECT id FROM tasks WHERE source IN ('manager','auto') AND scope = ? AND ext_id = ? ORDER BY source DESC").get(scope, extId);
  return r ? getTask(db, r.id) : null;
};

/** Ends a run with its outcome, queues its token sum (the transcript column, kept across restarts) and records the worker's branch. */
async function finish(s: SyncCtx, run: TaskRun, outcome: RunOutcome, endedAt: number, w: WorkerView | null, rec: ReportRecord | null): Promise<void> {
  if (!endRun(s.db, run.managerId, run.runKey, { outcome, endedAt, tokens: null })) return;
  if (w?.transcriptPath) s.db.run("UPDATE task_runs SET transcript = ? WHERE manager_id = ? AND run_key = ?", [w.transcriptPath, run.managerId, run.runKey]);
  const branch = rec ? await s.git.branch(rec.cwd) : null;
  if (branch) updateFields(s.db, run.taskId, { branch }, "host", s.now());
}

/** The end of a run from its verify record: BLOCKED/FAILED → failed; DONE/PARTIAL (or a completed worker) → reported; else lost. */
async function endFromRecord(s: SyncCtx, run: TaskRun, rec: ReportRecord | null, completed: boolean, endedAt: number, w: WorkerView | null): Promise<void> {
  const ev = rec ? evidenceOf(rec) : null;
  if (rec?.status === "BLOCKED" || rec?.status === "FAILED") {
    await finish(s, run, "failed", endedAt, w, rec);
    await moveBy(s, run, { kind: "failed", runKey: run.runKey, why: rec.label });
  } else if (completed || rec?.status === "DONE" || rec?.status === "PARTIAL") {
    // A run lost to a restart may not have its record on the row yet; both checks below read it there.
    refreshRun(s.db, run.managerId, run.runKey, w?.status ?? run.wstatus, ev);
    await finish(s, run, outcomeOf(ev), endedAt, w, rec);
    // Before the move: a task back on the owner is never closed by the Review check.
    parkAfterIdle(s.db, run, s.now());
    if (!workNotDone(s.db, run)) await moveBy(s, run, { kind: "reported", runKey: run.runKey, partial: rec?.status === "PARTIAL" });
    if (!run.aside) await closeAgain(s, run.taskId);
  } else {
    await finish(s, run, "stopped", endedAt, w, rec);
    await moveBy(s, run, { kind: "lost", runKey: run.runKey });
  }
}

/** One open run against what workerList says of its worker now. */
async function track(s: SyncCtx, run: TaskRun, w: WorkerView): Promise<void> {
  const rec = sinceResume(recordOf(s, run.managerId, run.rid), run);
  refreshRun(s.db, run.managerId, run.runKey, w.status, rec ? evidenceOf(rec) : null);
  if (rec?.model) s.db.run("UPDATE task_runs SET model = COALESCE(model, ?) WHERE manager_id = ? AND run_key = ?", [rec.model, run.managerId, run.runKey]);
  const endedAt = (w.endedAt && Date.parse(w.endedAt)) || s.now();
  if (LIVE.has(w.status)) {
    if (w.escalated) await moveBy(s, run, { kind: "stalled", runKey: run.runKey, why: w.alert ?? "watchdog escalated" });
  } else if (w.status === "completed") {
    await endFromRecord(s, run, rec, true, endedAt, w);
  } else if (w.status === "failed") {
    await finish(s, run, "failed", endedAt, w, rec);
    await moveBy(s, run, { kind: "failed", runKey: run.runKey, why: rec?.label ?? "worker failed" });
  } else if (w.by === "host") {
    await finish(s, run, "stalled", endedAt, w, rec);
    await moveBy(s, run, { kind: "stalled", runKey: run.runKey, why: "stopped by the watchdog" });
  } else {
    await finish(s, run, "stopped", endedAt, w, rec);
    await moveBy(s, run, { kind: "stopped", runKey: run.runKey, by: w.by ?? "manager" });
  }
}

/**
 * A resume (SendMessage) of an ended helper (§18.12, R9). The task is the one a `task:` line of the message names, if it exists
 * and is not cancelled; else the helper's former task while that is open and not in review; else the run is recorded on the former task
 * `aside`. One run row per helper and task: the first keeps the helper's key, another task's gets `<key>@T-<id>`.
 */
async function resume(s: SyncCtx, m: Pick<ManagerRecord, "id" | "projectKey">, scope: string, w: WorkerView, key: string, runs: ReturnType<typeof helperRuns>): Promise<void> {
  const said = s.host.workerControl(m.id).workers.said?.(w.taskId) ?? "";
  const named = firstNamed(labelledRefs(said), finder(m.projectKey, (id) => getTask(s.db, id), (ext) => mirrored(s.db, scope, ext)));
  const former = runs[0]!.taskId;
  const old = getTask(s.db, former);
  const aside = !named && !(old && old.status !== "review" && OPEN_STATUSES.includes(old.status));
  const taskId = named?.id ?? former;
  const known = runs.find((r) => r.taskId === taskId);
  const runKey = known?.runKey ?? `${key}@T-${taskId}`;
  const now = s.now();
  upsertRun(s.db, { managerId: m.id, runKey, taskId, agentId: w.agentId, name: w.name ?? null, role: w.type, model: null, wstatus: w.status,
    link: "explicit", rid: w.agentId ? ridOf(w.agentId) : null, startedAt: now, resumedAt: now, aside });
  if (!known) {
    assignRun(s.db, taskId, { assigneeName: w.name ?? null, assigneeRole: w.type }, runKey, now);
    addHistory(s.db, taskId, { kind: "run", new: runKey, why: "explicit", ref: w.name ?? w.type }, "host", now);
  }
  if (!aside) await rememberDone(s, taskId, () => fire(s, taskId, { kind: "launch", runKey, role: w.type }, "host"));
}

/** Folds one manager's workers: new launches, resumes, status changes, and open runs its list no longer has (host restart, §18.5). */
export async function syncRuns(s: SyncCtx, m: Pick<ManagerRecord, "id" | "cwd" | "projectKey">, scope: string): Promise<void> {
  const open = new Map(openRuns(s.db, m.id).map((r) => [workerKeyOf(r.runKey), r]));
  for (const w of s.host.workerList(m.id)) {
    if (w.parentToolUseId) continue; // a nested worker is not a task (§2)
    const key = w.toolUseId ?? w.taskId;
    const run = open.get(key);
    open.delete(key);
    if (!run) {
      const known = helperRuns(s.db, m.id, key);
      if (known.length) {
        if (known[0]!.endedAt !== null && LIVE.has(w.status)) await resume(s, m, scope, w, key, known);
      } else if (LIVE.has(w.status) || Date.parse(w.startedAt) >= s.since) {
        await launch(s, m, scope, w, key);
      }
      const fresh = openRuns(s.db, m.id).find((r) => workerKeyOf(r.runKey) === key);
      if (fresh && !LIVE.has(w.status)) await track(s, fresh, w);
      continue;
    }
    await track(s, run, w);
  }
  for (const run of open.values()) await endFromRecord(s, run, sinceResume(recordOf(s, m.id, run.rid), run), false, s.now(), null);
}

/** Open runs of managers the registry no longer has: stopped, and their tasks blocked with "manager removed" (§18.7). */
export async function syncRemoved(s: SyncCtx, known: ReadonlySet<string>): Promise<void> {
  const gone = s.db.query<{ managerId: string }, []>("SELECT DISTINCT manager_id AS managerId FROM task_runs WHERE ended_at IS NULL").all()
    .map((r) => r.managerId).filter((id) => !known.has(id));
  for (const id of gone) {
    for (const run of openRuns(s.db, id)) {
      endRun(s.db, id, run.runKey, { outcome: "stopped", endedAt: s.now(), tokens: null });
      // A move would void the hold and lose a put-off or kept request for good.
      if (!holdOf(s.db, run.taskId)) await moveBy(s, run, { kind: "removed" });
    }
  }
}

/** A request of the owner: only tasks.finish.ts closes it by itself, never the Review check (its steps, questions and Undo count too). */
export const isOwnerRequest = (t: Task): boolean => t.kind === "request" && t.source === "owner";

/** Review tasks: refresh their ended runs' evidence (a manager verifies after the report) and complete them when the guard passes. */
export async function syncReview(s: SyncCtx): Promise<void> {
  const now = s.now();
  const review = listTasks(s.db, { status: ["review"], limit: 200 }).items;
  const ids = new Set(review.map((t) => t.id));
  for (const id of s.reviewChecked.keys()) if (!ids.has(id)) s.reviewChecked.delete(id); // bounded by the open Review tasks
  for (const id of s.reviewSeen?.keys() ?? []) if (!ids.has(id)) s.reviewSeen!.delete(id);
  for (const t of review) {
    if (now - (s.reviewChecked.get(t.id) ?? 0) < REVIEW_CHECK_MS) continue;
    s.reviewChecked.set(t.id, now);
    for (const run of runsOf(s.db, t.id)) {
      const rec = run.endedAt === null || ranLater(s.db, run) ? null : sinceResume(recordOf(s, run.managerId, run.rid), run);
      if (rec) s.db.run("UPDATE task_runs SET evidence = ?, commits = ? WHERE manager_id = ? AND run_key = ?",
        [JSON.stringify(evidenceOf(rec)), JSON.stringify(rec.commits), run.managerId, run.runKey]);
    }
    const key = await reviewKey(s, t);
    const last = s.reviewSeen?.get(t.id);
    // Nothing the guard reads has moved: git is not asked again for a day.
    if (key !== null && last?.key === key && now - last.at < REVIEW_RECHECK_MS) {
      flagStuck(s, t, last.runs, now);
      continue;
    }
    let runs: GuardRun[] = [];
    // A step parked on the owner is his to close.
    if (isOwnerRequest(t) || t.assigneeName === "owner") runs = await guardRuns(s, t, true);
    else if (await fire(s, t.id, { kind: "complete" }, "host", (r) => (runs = r))) continue;
    if (key !== null) (s.reviewSeen ??= new Map()).set(t.id, { key, at: now, runs });
    flagStuck(s, t, runs, now);
  }
}

/** What the guard reads of a Review task: the main branch, its runs and whether their worktrees stand. Null: check anyway. */
async function reviewKey(s: SyncCtx, t: Task): Promise<string | null> {
  const tip = await s.git.tip(t.cwd);
  if (tip === null) return null;
  const runs = runsOf(s.db, t.id).map((r) => [r.runKey, r.endedAt, r.outcome, r.evidence,
    projectFiles(t.cwd, r.evidence?.files ?? []).map((f) => treeOf(t.cwd, f)).map((d) => d && existsSync(d))]);
  return JSON.stringify([tip, t.branch, t.assigneeName, runs]);
}

/** A Review task that did not close REVIEW_STUCK_MS after it last changed says why on its card ("Not closed: merge not detected"). */
function flagStuck(s: SyncCtx, t: Task, runs: GuardRun[], now: number): void {
  if (!runs.length) return;
  const g = completeGuard(runs);
  // The reason is gone but the card stays (an owner request waits for tasks.finish.ts): it no longer says it is stuck.
  if (g.ok) {
    if (t.why?.startsWith(STUCK_WHY)) applyStep(s.db, t, { status: t.status, why: null, history: [] }, "host", now);
    return;
  }
  if (now - t.updatedAt < REVIEW_STUCK_MS) return;
  const why = `${STUCK_WHY}: ${g.reason}`;
  if (why !== t.why) applyStep(s.db, t, { status: t.status, why, history: g.reason === lastHeld(s.db, t.id) ? [] : [{ kind: "held", why: g.reason }] }, "host", now);
}
