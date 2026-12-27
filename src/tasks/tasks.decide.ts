import type { Database } from "bun:sqlite";
import { CliError } from "../cli.error.ts";
import type { DecisionAct, RequestDecision } from "./requests.types.ts";
import { heldSql } from "./tasks.held.ts";
import { cleanText } from "./tasks.owner.ts";
import { handToTeam, parkAgain } from "./tasks.parked.ts";
import { addHistory, applyStep, getTask, lastMove, requestOf, runsOf, subtasksOf, UNDONE, waitsOnOwner } from "./tasks.store.ts";
import type { TasksHost } from "./tasks.sync.ts";
import { REOPEN_WHY_MAX, TASK_STATUSES, WHY_MAX, isMaterial, isOpen, isOwnRequest, taskRef, type Task, type TaskStatus } from "./tasks.types.ts";
import type { TasksVerbs } from "./tasks.verbs.types.ts";

// The owner's (or the manager's) decision: put off, keep, continue, drop, not right yet, and undo
// (docs/plans/your-requests-build.md, stage 2). The owner decides about his requests; a manager about any task that counts as work
// (docs/plans/nothing-forgotten-t2061.md, D2). No new status: put off and kept are `backlog` plus a `task_holds` row, which
// counts only while the task stays there. Status, hold and the decision row are written in one transaction.

/** How far ahead a request may be put off: a year, leap day included. */
export const HOLD_MAX_MS = 366 * 86_400_000;
const ACTS: readonly DecisionAct[] = ["later", "keep", "continue", "drop", "reopen", "accept"];
const BY_RE = /^(?:owner|manager):[^\s]{1,80}$/;
/** Longest request title a note quotes. */
const NOTE_TITLE_MAX = 80;

export interface Hold { until: number | null; from_status: TaskStatus; by: string; why: string | null; at: number }

/** The hold that counts now, or null. */
export const holdOf = (db: Database, id: number): Hold | null =>
  db.query<Hold, [number]>(`SELECT h.until, h.from_status, h.by, h.why, h.at FROM task_holds h JOIN tasks t ON t.id = h.task_id WHERE t.id = ? AND ${heldSql("t")}`).get(id);

/** What a decision row's `ref` holds: what undo puts back, and the date the web words. */
interface Ref {
  from: TaskStatus;
  to: TaskStatus;
  until?: number;
  /** The task's own `why` and unverified flag before. */
  was?: string | null;
  unverified?: boolean;
  hold?: Hold | null;
  /** Of an "undo": the decision row it takes back, when that was the same person's. */
  row?: number;
}
interface Row { id: number; at: number; by: string; new: DecisionAct | "undo"; why: string | null; ref: string }

const rowsOf = (db: Database, id: number): Row[] =>
  db.query<Row, [number]>("SELECT id, at, by, new, why, ref FROM task_history WHERE task_id = ? AND kind = 'field' AND field = 'decision' ORDER BY id").all(id);

const whoOf = (by: string): RequestDecision["by"] => (by.startsWith("owner:") ? "owner" : by.startsWith("manager:") ? "manager" : "host");

const decisionOf = (act: DecisionAct, by: string, at: number, until: number | null | undefined, why: string | null): RequestDecision =>
  ({ act, by: whoOf(by), at, ...(until ? { until } : {}), ...(why ? { why } : {}) });

const rowDecision = (r: Row & { new: DecisionAct }): RequestDecision => decisionOf(r.new, r.by, r.at, (JSON.parse(r.ref) as Ref).until, r.why);

/** Every decision that was not taken back, oldest first. */
export function decisionsOf(db: Database, id: number): RequestDecision[] {
  const out: RequestDecision[] = [];
  for (const r of rowsOf(db, id)) {
    if (r.new === "undo") out.pop();
    else out.push(rowDecision(r as Row & { new: DecisionAct }));
  }
  return out;
}

/** The decision that explains where the request stands now: its hold, else the last one if it still applies. */
export function standingDecision(db: Database, task: Task, hold: Hold | null): RequestDecision | undefined {
  if (hold) return decisionOf(hold.until === null ? "keep" : "later", hold.by, hold.at, hold.until, hold.why);
  const last = rowsOf(db, task.id).at(-1);
  if (!last || last.new === "undo" || last.new === "later" || last.new === "keep") return undefined;
  if (last.new === "drop" && task.status !== "cancelled") return undefined;
  if (last.new === "accept" && task.status !== "done") return undefined;
  return rowDecision(last as Row & { new: DecisionAct });
}

export interface DecideDeps {
  db: Database;
  host: TasksHost;
  log: (line: string) => void;
  now: () => number;
  budgetPaused: (managerId: string) => boolean;
}

type Args = TasksVerbs["tasks.decide"]["args"];
type Result = TasksVerbs["tasks.decide"]["result"];

const conflict = (message: string) => new CliError(message, 1, "conflict");

const writeHold = (db: Database, id: number, h: Hold | null): void => {
  if (!h) return void db.run("DELETE FROM task_holds WHERE task_id = ?", [id]);
  db.run("INSERT OR REPLACE INTO task_holds (task_id, until, from_status, by, why, at) VALUES (?,?,?,?,?,?)", [id, h.until, h.from_status, h.by, h.why, h.at]);
};

/** Status rows and the decision row, after the compare-and-set on the status. */
function write(db: Database, t: Task, act: DecisionAct | "undo", ref: Ref, why: string | null, taskWhy: string | null, by: string, at: number, unverified?: boolean, takes?: number): void {
  const statusRef = takes === undefined ? `decide:${act}` : `decide:${UNDONE}${takes}`;
  const history = t.status === ref.to ? [] : [{ kind: "status" as const, field: "status", old: t.status, new: ref.to, why: null, ref: statusRef }];
  if (!applyStep(db, t, { status: ref.to, why: taskWhy, undo: act === "undo", history, ...(unverified === undefined ? {} : { unverified }) }, by, at)) {
    throw conflict(`task ${taskRef(t.id)} changed meanwhile; reload and try again`);
  }
  addHistory(db, t.id, { kind: "field", field: "decision", new: act, why, ref: JSON.stringify(ref) }, by, at);
}

/** Where `act` takes a request in status `from`; 409 when it cannot be done there. */
function target(t: Task, act: DecisionAct): TaskStatus {
  const ref = taskRef(t.id);
  if (act === "reopen") {
    if (t.status !== "done" && t.status !== "review") throw conflict(`${ref} is ${t.status}: only finished or to-check work can be marked not right yet`);
    return "todo";
  }
  if (act === "accept") {
    if (t.status !== "review") throw conflict(`${ref} is ${t.status}: only work that is waiting to be checked can be accepted`);
    return "done";
  }
  if (act === "continue") {
    if (t.status === "done") throw conflict(`${ref} is done; use "not right yet" to open it again`);
    return t.status === "in_progress" || t.status === "review" ? t.status : "todo";
  }
  if (!isOpen(t.status)) throw conflict(`${ref} is closed (${t.status}); there is nothing to ${act === "drop" ? "drop" : "put off"}`);
  return act === "drop" ? "cancelled" : "backlog";
}

/** The `tasks.decide` verb and the return of put-off requests whose date has come. */
export function decisions(d: DecideDeps) {
  const { db } = d;
  const managerOf = (id: string | null) => (id ? d.host.list().find((m) => m.id === id) : undefined);

  /** Tells the request's chat; only `wake` starts a turn, and never while its budget is paused. Failures are logged. */
  const tell = (t: Task, text: string, wake: boolean): void => {
    const m = managerOf(t.managerId);
    if (!m) return;
    const failed = (err: unknown) => d.log(`tasks: note on ${taskRef(t.id)} to manager ${m.id} failed: ${(err as Error).message}`);
    try {
      const sent = wake && !d.budgetPaused(m.id) ? d.host.send(m.id, text, crypto.randomUUID()) : d.host.workerControl(m.id).note(text);
      void sent.catch(failed);
    } catch (err) {
      failed(err);
    }
  };
  const named = (t: Task) => `${taskRef(t.id)} "${t.title.length > NOTE_TITLE_MAX ? `${t.title.slice(0, NOTE_TITLE_MAX - 1)}…` : t.title}"`;

  /** Helpers still running on the request or a step of it. */
  const running = (id: number): number =>
    [id, ...subtasksOf(db, id).map((s) => s.id)].flatMap((x) => runsOf(db, x)).filter((r) => r.endedAt === null).length;

  const WORDS: Record<DecisionAct | "undo", string> = {
    later: "put off", keep: "kept for later (no date; do not work on it)", continue: "told you to continue", drop: "dropped",
    reopen: "said it is not right yet:", accept: "accepted the result of", undo: "took back the last decision on",
  };
  const noteOf = (t: Task, act: DecisionAct | "undo", until: number | undefined, why: string | null, finishing: number): string =>
    `[claude-manager] Owner ${WORDS[act]} ${named(t)} (now ${t.status}).${until ? ` It comes back ${new Date(until).toISOString()}.` : ""}${why ? ` Why: ${why}` : ""}` +
    (finishing ? ` ${finishing} helper${finishing === 1 ? " is" : "s are"} still running on it; nothing was stopped.` : "");

  function taskFor(a: Args): Task {
    if (typeof a.id !== "number" || !Number.isSafeInteger(a.id) || a.id < 1) throw new CliError("id must be a task number");
    const t = getTask(db, a.id);
    if (!t) throw new CliError(`no task ${taskRef(a.id)}`, 1, "not_found");
    if (isMaterial(t)) throw new CliError(`${taskRef(t.id)} is a document or note, not counted as work: there is nothing to decide.`);
    return t;
  }

  /** The owner put off, kept or dropped it, and that still counts. */
  const setAsideByOwner = (t: Task, at: number): boolean => {
    const hold = holdOf(db, t.id);
    if (hold) return hold.by.startsWith("owner:") && !(hold.until !== null && hold.until <= at);
    return t.status === "cancelled" && /^(?:owner|telegram):/.test(lastMove(db, t.id)?.by ?? "");
  };

  /**
   * A manager decides only in its own project, says why, and never over the owner unless the date he set has come.
   * It neither continues nor drops work under a request he set aside, or a step he is asked about.
   */
  function checkManager(t: Task, act: DecisionAct | "undo", by: string, why: string | null, at: number): void {
    if (!by.startsWith("manager:")) return;
    const m = managerOf(by.slice("manager:".length));
    if (!m || m.projectKey !== t.project) throw new CliError(`${taskRef(t.id)} is not a task of your project`, 1, "not_found");
    if (!why) throw new CliError("why is required: the owner reads who decided and why");
    const until = holdOf(db, t.id)?.until;
    if (rowsOf(db, t.id).at(-1)?.by.startsWith("owner:") && !(until && until <= at)) {
      throw conflict(`the owner decided about ${taskRef(t.id)} himself; only he can change that. Ask him if it should be different`);
    }
    if ((act !== "continue" && act !== "drop") || isOwnRequest(t)) return;
    const above = requestOf(db, t.id);
    if (above && setAsideByOwner(above, at)) {
      throw conflict(`the owner decided about ${taskRef(above.id)}, the request above ${taskRef(t.id)}; only he can change that. Ask him if it should be different`);
    }
    if (waitsOnOwner(db, t)) throw conflict(`the owner is being asked about ${taskRef(t.id)}; wait for his answer, or use later or keep`);
  }

  function apply(t: Task, act: DecisionAct, until: number | undefined, why: string | null, by: string, at: number): RequestDecision {
    const hold = holdOf(db, t.id);
    const to = target(t, act);
    const ref: Ref = { from: t.status, to, was: t.why, unverified: t.unverified, hold, ...(until ? { until } : {}) };
    write(db, t, act, ref, why, null, by, at);
    writeHold(db, t.id, to === "backlog" ? { until: until ?? null, from_status: hold?.from_status ?? t.status, by, why, at } : null);
    if (act === "continue" || act === "reopen") handToTeam(db, t.id, `decide:${t.id}`, by, at);
    return decisionOf(act, by, at, until, why);
  }

  function undo(t: Task, why: string | null, by: string, at: number): void {
    const last = rowsOf(db, t.id).at(-1);
    if (!last || last.new === "undo") throw conflict(`nothing to undo on ${taskRef(t.id)}`);
    if (whoOf(last.by) === "host") throw conflict(`${taskRef(t.id)} came back by itself on its date; put it off again instead`);
    const ref = JSON.parse(last.ref) as Ref;
    const moved = db.query<{ n: number }, [number, number]>("SELECT 1 AS n FROM task_history WHERE task_id = ? AND kind = 'status' AND id > ? LIMIT 1").get(t.id, last.id);
    if (moved || t.status !== ref.to) throw conflict(`${taskRef(t.id)} moved since that decision, so it cannot be undone`);
    // His own decision: it and this undo are no move, so the request is as old as it was before.
    const mine = last.by === by;
    const takes = mine ? db.query<{ id: number }, [number, string, number, number]>("SELECT id FROM task_history WHERE task_id = ? AND kind = 'status' AND ref = ? AND at = ? AND id < ? ORDER BY id DESC LIMIT 1").get(t.id, `decide:${last.new}`, last.at, last.id)?.id : undefined;
    write(db, t, "undo", { from: t.status, to: ref.from, ...(mine ? { row: last.id } : {}) }, why, ref.was ?? null, by, at, ref.unverified, takes);
    writeHold(db, t.id, ref.hold ?? null);
    if (last.new === "continue" || last.new === "reopen") parkAgain(db, t.id, `decide:${t.id}`, by, at);
  }

  function decide(a: Args): Result {
    if (typeof a?.by !== "string" || !BY_RE.test(a.by)) throw new CliError('by must be "owner:<device id|loopback>" or "manager:<id>"');
    const { act, by } = a;
    if (act !== "undo" && !ACTS.includes(act)) throw new CliError(`act must be one of: ${ACTS.join(", ")}, undo`);
    if (act === "accept" && !by.startsWith("owner:")) throw new CliError("only the owner can accept a result; tell him it is ready to check");
    if (!TASK_STATUSES.includes(a.from)) throw new CliError(`from must be one of: ${TASK_STATUSES.join(", ")}`);
    const at = d.now();
    if (act === "later") {
      if (!Number.isSafeInteger(a.until) || a.until! <= at || a.until! > at + HOLD_MAX_MS) throw new CliError("until must be a time in the future, at most one year ahead (epoch milliseconds)");
    } else if (a.until !== undefined) throw new CliError("until only goes with later");
    const why = a.why === undefined || a.why === "" ? null : cleanText(a.why, "why", act === "reopen" ? REOPEN_WHY_MAX : WHY_MAX, true);
    const decision = db.transaction((): RequestDecision | null => {
      const t = taskFor(a);
      if (t.status !== a.from) throw conflict(`task ${taskRef(t.id)} is ${t.status} now, not ${a.from}; reload and try again`);
      checkManager(t, act, by, why, at);
      if ((act === "accept" || act === "reopen") && !isOwnRequest(t)) {
        throw new CliError(`${act} is only for the owner's own requests and ${taskRef(t.id)} is not one: use continue to have it worked on, or tasks_close to close it`);
      }
      // The owner's own route stays on his requests.
      if (by.startsWith("owner:") && !isOwnRequest(t)) throw new CliError(`${taskRef(t.id)} is not a request of the owner`);
      if (act !== "undo") return apply(t, act, a.until, why, by, at);
      undo(t, why, by, at);
      return null;
    }).immediate();
    const task = getTask(db, a.id)!;
    const finishing = running(task.id);
    if (by.startsWith("owner:")) tell(task, noteOf(task, act, a.until, why, finishing), act === "continue");
    return { task, decision, finishing };
  }

  /**
   * Puts back every task whose date has come, also one that passed while the host was down. The hold is deleted in the same
   * transaction, so each returns once.
   */
  function returnDue(): void {
    const at = d.now();
    for (const { id } of db.query<{ id: number }, [number]>("SELECT task_id AS id FROM task_holds WHERE until IS NOT NULL AND until <= ?").all(at)) {
      const back = db.transaction((): Task | null => {
        const t = getTask(db, id);
        const hold = holdOf(db, id);
        if (t && hold) write(db, t, "continue", { from: t.status, to: "todo", was: t.why, unverified: t.unverified, hold }, null, null, "host", at);
        writeHold(db, id, null);
        return t && hold ? getTask(db, id) : null;
      }).immediate();
      if (back) tell(back, `[claude-manager] The ${isOwnRequest(back) ? "request" : "task"} ${named(back)} was put off until now: it is back in todo. Continue it.`, true);
    }
  }

  return { decide, returnDue };
}
