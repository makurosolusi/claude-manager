// The owner's decisions on "Your requests": the row changes at once, the server has the last word, and each has its Undo.
import type { DecisionAct, RequestRow } from "../../tasks/requests.types.ts";
import { REQUEST_TITLE_MAX, REQUEST_TITLE_MIN, type Task, type TaskStatus } from "../../tasks/tasks.types.ts";
import { ApiWriteError, sendJson } from "./api.write.ts";
import { patchRequests, readPageOne, requestsState } from "./requests.store.ts";
import { backTo, fetchTask, NoteLost, sendBack, setPriority, setStatus, TASKS_PATH } from "./tasks.client.ts";

export type Act = DecisionAct | "first";

export type Outcome =
  /** No `undo`: what was there before is something the server would not take back. */
  | { ok: true; finishing: number; undo?: () => Promise<Outcome>; /** It was done, but not all of it: what to say instead. */ lost?: string }
  /** `changed`: the request moved meanwhile (409). `refused`: the server's reason for a 400. */
  | { ok: false; changed: boolean; refused?: string }
  /** A second click while the first is still on its way. */
  | null;

/** The priority "Do first" gives: urgent (0 is on top). */
const TOP_PRIORITY = 0;
const PUT_OFF_HOUR = 9;

/** 09:00 local, `days` after today. */
export function atNine(days: number, now = Date.now()): number {
  const d = new Date(now);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days, PUT_OFF_HOUR).getTime();
}

/** 09:00 local on the `YYYY-MM-DD` a date input gives; null when it holds no date. */
export function atNineOn(date: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), PUT_OFF_HOUR).getTime() : null;
}

interface Decided { task: Task; finishing: number }

function putRow(project: string, row: RequestRow): void {
  const s = requestsState(project);
  const swap = (r: RequestRow) => (r.key === row.key ? row : r);
  patchRequests(project, { days: s.days.map((d) => ({ ...d, rows: d.rows.map(swap) })), openEarlier: s.openEarlier.map(swap) });
}

/** What the row will read once the server agrees. */
function after(row: RequestRow, act: DecisionAct, until: number | undefined, why: string | undefined, now = Date.now()): RequestRow {
  const decision = { act, by: "owner" as const, at: now, ...(until ? { until } : {}), ...(why ? { why } : {}) };
  const to = (status: TaskStatus, state: RequestRow["state"]): RequestRow => ({ ...row, status, state, decision });
  if (act === "later") return to("backlog", "later");
  if (act === "keep") return to("backlog", "kept");
  if (act === "drop") return to("cancelled", "cancelled");
  if (act === "accept") return to("done", "done");
  if (act === "continue" && (row.status === "in_progress" || row.status === "review")) return { ...row, decision };
  return to("todo", "next");
}

/** Reads the list again; a row page one no longer carries takes its status from the task itself. */
async function reload(project: string, row: RequestRow, changed: boolean): Promise<void> {
  try {
    const page = await readPageOne(project);
    const seen = [...page.days.flatMap((d) => d.rows), ...(page.openEarlier ?? [])].some((r) => r.key === row.key);
    if (seen || !changed) return;
    const { task } = await fetchTask(row.id!);
    const closed = task.status === "done" || task.status === "cancelled";
    putRow(project, { ...row, status: task.status, updatedAt: task.updatedAt, decision: undefined, state: closed ? (task.status as "done" | "cancelled") : "next" });
  } catch (err) {
    console.warn(`requests: reading request ${row.id} again failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** One write per row at a time: shows `shown`, sends, and puts `row` back when the server refuses. */
async function write(project: string, row: RequestRow, name: string, shown: RequestRow, send: () => Promise<Outcome>): Promise<Outcome> {
  if (requestsState(project).acting.includes(row.key)) return null;
  patchRequests(project, { acting: [...requestsState(project).acting, row.key] });
  putRow(project, shown);
  let changed = false;
  try {
    const out = await send();
    void reload(project, shown, false);
    return out;
  } catch (err) {
    changed = err instanceof ApiWriteError && err.status === 409;
    console.warn(`requests: ${name} on request ${row.id} failed: ${err instanceof Error ? err.message : String(err)}`);
    putRow(project, row);
    if (changed) await reload(project, row, true);
    return { ok: false, changed, ...(err instanceof ApiWriteError && err.status === 400 ? { refused: err.serverMessage } : {}) };
  } finally {
    patchRequests(project, { acting: requestsState(project).acting.filter((k) => k !== row.key) });
  }
}

const post = (id: number, body: Record<string, unknown>) => sendJson<Decided>("POST", `${TASKS_PATH}/${id}/decide`, body, "*");

export function decide(project: string, row: RequestRow, act: DecisionAct, until?: number, why?: string): Promise<Outcome> {
  const shown = after(row, act, until, why);
  return write(project, row, act, shown, async () => {
    const res = await post(row.id!, { act, from: row.status, ...(until ? { until } : {}), ...(why ? { why } : {}) });
    const done: RequestRow = { ...shown, status: res.task.status };
    putRow(project, done);
    const undo = () => write(project, done, "undo", row, async () => {
      await post(row.id!, { act: "undo", from: done.status });
      return { ok: true, finishing: 0, undo: () => decide(project, row, act, until, why) };
    });
    return { ok: true, finishing: res.finishing, undo };
  });
}

/** The request lists shown on this page: an act on a step elsewhere reads them again. */
const lists = new Set<string>();
export const seeStepList = (project: string): void => void lists.add(project);
/** For tests: forgets the lists shown, as on a fresh page. */
export const forgetStepLists = (): void => lists.clear();
export const readStepLists = (): Promise<unknown> =>
  Promise.all([...lists].map((project) => readPageOne(project).catch((err: unknown) => console.warn(`requests: reading the list again after a step failed: ${err instanceof Error ? err.message : String(err)}`))));

/** The step of his that a request waits on moves from `step.status` to `to`; the row stops waiting at once. */
function actOnStep(project: string, row: RequestRow, to: TaskStatus, send: () => Promise<unknown>): Promise<Outcome> {
  const step = row.step!;
  const shown: RequestRow = { ...row, step: undefined, next: undefined, waiting: 0, state: "next" };
  return write(project, row, "step", shown, async () => {
    let lost: string | undefined;
    try {
      await send();
    } catch (err) {
      if (!(err instanceof NoteLost)) throw err;
      lost = err.message;
    }
    const undo = () => write(project, shown, "undo step", row, async () => {
      await setStatus(step.id, step.status, to, true);
      return { ok: true, finishing: 0 };
    });
    return { ok: true, finishing: 0, undo, ...(lost ? { lost } : {}) };
  });
}

export const stepDone = (project: string, row: RequestRow): Promise<Outcome> =>
  actOnStep(project, row, "done", () => setStatus(row.step!.id, "done", row.step!.status));
export const stepNotYet = (project: string, row: RequestRow, note: string): Promise<Outcome> =>
  actOnStep(project, row, backTo(row.step!.status), () => sendBack(row.step!.id, note, row.step!.status));

/** Whether the server would take `title` again, as far as the page can tell. */
const takes = (title: string): boolean => title.length >= REQUEST_TITLE_MIN && title.length <= REQUEST_TITLE_MAX && title.split(" ").length >= 3;

/** A new title. The short name goes with it, else the old one would stay on the row. */
export function rename(project: string, row: RequestRow, title: string): Promise<Outcome> {
  return write(project, row, "rename", { ...row, title, label: title }, async () => {
    const { task } = await sendJson<{ task: Task }>("POST", `${TASKS_PATH}/${row.id}/rename`, { title, label: title }, "*");
    const done: RequestRow = { ...row, title: task.title, label: task.title };
    putRow(project, done);
    const undo = () => write(project, done, "undo rename", row, async () => {
      await sendJson("POST", `${TASKS_PATH}/${row.id}/rename`, { title: row.title, label: row.label ?? row.title }, "*");
      return { ok: true, finishing: 0 };
    });
    return { ok: true, finishing: 0, ...(takes(row.title) ? { undo } : {}) };
  });
}

/** "Do first" is the task's priority; its Undo puts the old one back. */
export function doFirst(project: string, row: RequestRow): Promise<Outcome> {
  return write(project, row, "do first", row, async () => {
    const { task } = await fetchTask(row.id!);
    await setPriority(row.id!, TOP_PRIORITY);
    const undo = () => write(project, row, "undo", row, async () => {
      await setPriority(row.id!, task.priority);
      return { ok: true, finishing: 0, undo: () => doFirst(project, row) };
    });
    return { ok: true, finishing: 0, undo };
  });
}
