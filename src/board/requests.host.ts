import type { Database } from "bun:sqlite";
import { withoutMarks } from "../attachments/picture.marks.ts";
import { CliError } from "../cli.error.ts";
import type { HostHandlers } from "../host/host.socket.ts";
import { stripPointing } from "../tasks/pointing.line.ts";
import type { RequestDay, RequestDetail, RequestRow, RequestsPage, TalkRow } from "../tasks/requests.types.ts";
import { decisionsOf, holdOf, standingDecision } from "../tasks/tasks.decide.ts";
import { getTask, listHistory } from "../tasks/tasks.store.ts";
import { isOpen, type Task, type TaskHistory } from "../tasks/tasks.types.ts";
import { buildJourney, fateOf, plain, viewOf } from "./journey.build.ts";
import { requestReader, type JourneyChat } from "./journey.host.ts";
import { ASKED_MAX, type Journey } from "./journey.types.ts";

// "Your requests" (docs/plans/your-requests-build.md): every request the owner gave in one project, all its chats, the removed
// ones too, in pages of whole days. Reads only.

/** A page takes whole days until it holds at least this many rows. */
export const PAGE_ROWS_MIN = 30;

/** What is read for one manager; `null` for a chat that is gone. */
export type ChatOf = (managerId: string) => JourneyChat | null;

const IDLE: JourneyChat = { view: { state: "idle", reason: "ready", since: null, workers: 0, asks: 0 }, turnOpen: false, approvals: [] };
/** Owner requests: filed from his own words or made by him; a step of another task is not one. */
const OWNER_REQUEST = "source = 'owner' AND parent_id IS NULL AND (kind = 'request' OR kind IS NULL)";

/** One thing that happened on a day: a task, an unfiled message or a question. */
interface Entry { kind: "task" | "open" | "question"; id: number; at: number }

/** His words as a one-line title or talk: no pointing line, no picture marks, capped. */
const words = (text: string): string => {
  const t = withoutMarks(stripPointing(text)).replace(/\s+/g, " ").trim();
  return t.length <= ASKED_MAX ? t : `${t.slice(0, ASKED_MAX - 1)}…`;
};

function dayIn(tz: unknown): (at: number) => string {
  if (typeof tz !== "string" || !tz) throw new CliError("tz must be a time zone such as Asia/Makassar");
  try {
    const f = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
    return (at) => f.format(at);
  } catch (err) {
    throw new CliError(`unknown time zone ${tz.slice(0, 60)}: ${(err as Error).message}`);
  }
}

/** Everything of the project older than `before`, newest first. A request is as old as his first message on it, not as its filing. */
function entries(db: Database, project: string, before: number): Entry[] {
  const first = new Map(db.query<{ id: number; at: number }, [string]>(
    "SELECT task_id AS id, MIN(at) AS at FROM task_inbox WHERE project = ? AND task_id IS NOT NULL AND state IN ('filed','merged') GROUP BY task_id",
  ).all(project).map((r) => [r.id, r.at]));
  const tasks = db.query<{ id: number; at: number }, [string]>(`SELECT id, created_at AS at FROM tasks WHERE project = ? AND ${OWNER_REQUEST}`)
    .all(project).map((r): Entry => ({ kind: "task", id: r.id, at: first.get(r.id) ?? r.at }));
  const inbox = db.query<Entry, [string]>("SELECT state AS kind, id, at FROM task_inbox WHERE project = ? AND state IN ('open','question')").all(project);
  return [...tasks, ...inbox].filter((e) => e.at < before).sort((a, b) => b.at - a.at || b.id - a.id);
}

/** `chatOf`, asked once per chat. */
function once(chatOf: ChatOf): ChatOf {
  const seen = new Map<string, JourneyChat | null>();
  return (id) => {
    if (!seen.has(id)) seen.set(id, chatOf(id));
    return seen.get(id)!;
  };
}

/** Reads of one request: each chat's reader is built once per call. */
function reading(db: Database, chatOf: ChatOf, now: number) {
  const chats = new Map<string, { open: boolean; read: ReturnType<typeof requestReader> }>();
  const chat = (managerId: string) => {
    let hit = chats.get(managerId);
    if (!hit) {
      const live = managerId ? chatOf(managerId) : null;
      hit = { open: live !== null, read: requestReader(db, managerId, live ?? IDLE, now) };
      chats.set(managerId, hit);
    }
    return hit;
  };
  return (request: Task, forRow: boolean) => {
    const { open, read } = chat(request.managerId ?? "");
    const rows = read(request);
    const history = new Map<number, TaskHistory[]>([...rows.runs.keys()].map((id) => {
      const items = listHistory(db, id).items;
      // A row says what is stuck, not why: the reason is the team's words.
      return [id, forRow ? items.map((h) => (h.new === "blocked" ? { ...h, why: null } : h)) : items];
    }));
    const built = buildJourney({ ...rows, now, history, times: new Map() });
    // A cancelled request with no steps was never done, though its own single step reads so.
    const journey: Journey = request.status === "cancelled" && !rows.steps.some((s) => s.status !== "cancelled") ? { ...built, steps: [], done: 0, total: 0 } : built;
    const verified = [...rows.runs.values()].some((runs) => runs.some((r) => r.outcome === "verified"));
    const hold = holdOf(db, request.id);
    const state: RequestRow["state"] = hold ? (hold.until === null ? "kept" : "later") : (fateOf(request, viewOf(rows)) as RequestRow["state"]);
    const decision = standingDecision(db, request, hold);
    const next = nextOf({ open: isOpen(request.status), state, journey, hasSteps: rows.steps.some((s) => s.status !== "cancelled"), decision });
    return { journey, open, verified, state, decision, next };
  };
}

/** The order in which an open step names what the manager does next. */
const NEXT_STEPS = ["stuck", "checking", "next"] as const;

/** Whose turn an open request is, and for what; nothing while it is closed, held or being worked on. */
export function nextOf(r: {
  open: boolean;
  state: RequestRow["state"];
  journey: Pick<Journey, "waiting" | "steps">;
  /** Steps were filed under the request; without them its own title is the one step, never repeated. */
  hasSteps: boolean;
  decision?: RequestRow["decision"];
}): RequestRow["next"] {
  if (!r.open || r.state === "later" || r.state === "kept" || r.state === "working") return undefined;
  const { waiting, steps } = r.journey;
  const first = waiting[0];
  if (first !== undefined) {
    // A parked step's waiting text ends in its `why`, which a row never shows.
    const parked = steps.find((s) => s.state === "waiting" && s.why && `${s.title} (${s.why})` === first);
    return { who: "owner", what: parked?.title ?? first };
  }
  // What was not right is news only until a step moves after he said so; the decision itself stands much longer.
  const since = r.decision?.at ?? 0;
  const moved = steps.some((s) => (s.startedAt ?? 0) > since || (s.endedAt ?? 0) > since);
  const reopened = r.decision?.act === "reopen" && !moved ? plain(r.decision.why ?? null) : "";
  if (reopened) return { who: "manager", what: reopened };
  const step = r.hasSteps ? NEXT_STEPS.flatMap((state) => steps.find((s) => s.state === state) ?? [])[0] : undefined;
  return { who: "manager", what: step?.title ?? null };
}

/** What a closed request came to; one closed before results were kept reads as its code. */
const resultOf = (t: Task): { result?: string } => (isOpen(t.status) ? {} : { result: t.result ?? (t.status === "done" ? "finished" : "dropped") });

function rowsOf(db: Database, chatOf: ChatOf, now: number) {
  const read = reading(db, chatOf, now);
  return (e: Entry): RequestRow => {
    if (e.kind === "open") {
      const m = db.query<{ managerId: string; text: string }, [number]>("SELECT manager_id AS managerId, text FROM task_inbox WHERE id = ?").get(e.id)!;
      return {
        key: `M:${e.id}`, id: null, managerId: m.managerId, chatOpen: chatOf(m.managerId) !== null, title: words(m.text), label: null, state: "received", status: null,
        askedAt: e.at, updatedAt: e.at, closedAt: null, done: 0, total: 0, waiting: 0, unverified: false, checked: false, last: null,
      };
    }
    const task = getTask(db, e.id)!;
    const { journey, open, verified, state, decision, next } = read(task, true);
    const label = db.query<{ label: string | null }, [number]>("SELECT label FROM tasks WHERE id = ?").get(e.id)?.label ?? null;
    return {
      key: `T:${task.id}`, id: task.id, managerId: task.managerId, chatOpen: open, title: journey.title, label, state, status: task.status,
      askedAt: e.at, updatedAt: journey.updatedAt, closedAt: isOpen(task.status) ? null : task.doneAt ?? task.updatedAt,
      done: journey.done, total: journey.total, waiting: journey.waiting.length, unverified: task.unverified, checked: state === "done" && !task.unverified && verified, last: journey.events[0] ?? null, ...(decision ? { decision } : {}),
      ...resultOf(task), ...(next ? { next } : {}),
    };
  };
}

/** The board's handlers of both reads; 404 while the task system is off. */
export function requestHandlers(db: Database | null, chatOf: ChatOf, now: () => number): HostHandlers {
  const open = (): Database => {
    if (!db) throw new CliError("the task system is off", 1, "not_found");
    return db;
  };
  return {
    "tasks.requests": async (a) => requestsPage(open(), chatOf, a ?? {}, now()),
    "tasks.request": async (a) => requestDetail(open(), chatOf, a?.id, now()),
  };
}

/** `tasks.requests`: whole days of `tz`, newest first; `before` is the `next` of the previous page. The first page also names what is still open from before it. */
export function requestsPage(db: Database, chatOf: ChatOf, a: { project?: unknown; tz?: unknown; before?: unknown }, now: number): RequestsPage {
  if (typeof a.project !== "string" || !a.project) throw new CliError("project must be set");
  const day = dayIn(a.tz);
  if (a.before !== undefined && !(typeof a.before === "string" && /^\d{1,16}$/.test(a.before))) throw new CliError("before must be the next value of the previous page");
  const all = entries(db, a.project, a.before === undefined ? Number.MAX_SAFE_INTEGER : Number(a.before));
  const row = rowsOf(db, once(chatOf), now);
  const days: RequestDay[] = [];
  let count = 0;
  let taken = 0;
  for (; taken < all.length; taken++) {
    const e = all[taken]!;
    const d = day(e.at);
    let last = days.at(-1);
    if (last?.day !== d) {
      if (count >= PAGE_ROWS_MIN) break;
      days.push((last = { day: d, rows: [], talks: [] }));
    }
    if (e.kind === "question") {
      const t = db.query<Omit<TalkRow, "at">, [number]>("SELECT id, manager_id AS managerId, text FROM task_inbox WHERE id = ?").get(e.id)!;
      last.talks.push({ ...t, at: e.at, text: words(t.text) });
    } else {
      last.rows.push(row(e));
      count++;
    }
  }
  const next = taken < all.length ? String(all[taken - 1]!.at) : null;
  if (a.before !== undefined) return { days, next };
  const statuses = db.query<{ id: number; status: Task["status"] }, [string]>(`SELECT id, status FROM tasks WHERE project = ? AND ${OWNER_REQUEST}`).all(a.project);
  const openIds = new Set(statuses.filter((t) => isOpen(t.status)).map((t) => t.id));
  const openEarlier = all.slice(taken).filter((e) => e.kind === "open" || (e.kind === "task" && openIds.has(e.id))).map(row);
  const closed = { done: statuses.filter((t) => t.status === "done").length, cancelled: statuses.filter((t) => t.status === "cancelled").length };
  return { days, next, closed, ...(openEarlier.length ? { openEarlier } : {}) };
}

/** `tasks.request`: one request's journey and his messages on it, oldest first. */
export function requestDetail(db: Database, chatOf: ChatOf, id: unknown, now: number): RequestDetail {
  const found = Number.isSafeInteger(id) ? db.query<{ id: number }, [number]>(`SELECT id FROM tasks WHERE id = ? AND ${OWNER_REQUEST}`).get(id as number) : null;
  if (!found) throw new CliError(`no request ${Number.isSafeInteger(id) ? `T-${id}` : "?"}`, 1, "not_found");
  const task = getTask(db, found.id)!;
  const { journey } = reading(db, chatOf, now)(task, false);
  const messages = db.query<{ managerId: string; at: number; text: string }, [number]>(
    "SELECT manager_id AS managerId, at, text FROM task_inbox WHERE task_id = ? AND state IN ('filed','merged') ORDER BY at, id",
  ).all(found.id).map((m) => ({ ...m, text: stripPointing(m.text) }));
  const decisions = decisionsOf(db, found.id);
  return { journey, messages, ...(decisions.length ? { decisions } : {}), ...resultOf(task) };
}
