import type { Database } from "bun:sqlite";
import { storedImages } from "../attachments/attachments.resolve.ts";
import { withoutMarks } from "../attachments/picture.marks.ts";
import { CliError } from "../cli.error.ts";
import { loadConfigSync } from "../config/config.store.ts";
import { OWNER_ASSIGNEE } from "../host/drive.rules.ts";
import type { HostHandlers } from "../host/host.socket.ts";
import { detailProofs } from "../proofs/proofs.store.ts";
import { viewOf as rethinkOf } from "../rethink/rethink.store.ts";
import { stripPointing } from "../tasks/pointing.line.ts";
import { matchesSearch, searchWords } from "../tasks/search.match.ts";
import { NEWEST_ROWS, ROW_PICTURES, type ParkedStep, type RequestDay, type ProjectPlace, type RequestDetail, type RequestRow, type RequestsPage, type TalkRow } from "../tasks/requests.types.ts";
import { decisionsOf, holdOf, standingDecision } from "../tasks/tasks.decide.ts";
import { allHanging, type HangRow } from "../tasks/tasks.hanging.ts";
import { byWork, type Ranked } from "../tasks/tasks.size.ts";
import { getTask, listHistory, movedTimes, subtasksOf } from "../tasks/tasks.store.ts";
import { isOpen, OPEN_STATUSES, type Task, type TaskHistory, type TaskStatus } from "../tasks/tasks.types.ts";
import { wishesOf } from "../tasks/tasks.wishes.ts";
import { buildJourney, fateOf, plain, viewOf } from "./journey.build.ts";
import { requestReader, type JourneyChat } from "./journey.host.ts";
import { ASKED_MAX, type Journey } from "./journey.types.ts";
import { projectScopes } from "./project.scope.ts";

// "Your requests" (docs/plans/your-requests-build.md): every request the owner gave in one project or all of them, all chats, the
// removed ones too, in pages of whole days. Reads only.

/** A page takes whole days until it holds at least this many rows. */
export const PAGE_ROWS_MIN = 30;

/** What is read for one manager; `null` for a chat that is gone. */
export type ChatOf = (managerId: string) => JourneyChat | null;

const IDLE: JourneyChat = { view: { state: "idle", reason: "ready", since: null, workers: 0, asks: 0 }, turnOpen: false, approvals: [] };
/** Owner requests: filed from his own words or made by him; a step of another task is not one. */
export const OWNER_REQUEST = "source = 'owner' AND parent_id IS NULL AND (kind = 'request' OR kind IS NULL)";

/** One thing that happened on a day: a task, an unfiled message or a question. */
interface Entry { kind: "task" | "open" | "question"; id: number; at: number; project: string; said?: number }

/** When he last wrote about it. */
const saidIn = (e: Entry): number => Math.max(e.at, e.said ?? 0);

/** Matches the stored project keys, bound as one JSON array. */
const IN_PROJECTS = "project IN (SELECT value FROM json_each(?))";

/** A message as one line: no pointing line, no picture marks. */
const oneLine = (text: string): string => withoutMarks(stripPointing(text)).replace(/\s+/g, " ").trim();

/** His words as a one-line title or talk, capped. */
const words = (text: string): string => {
  const t = oneLine(text);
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

/** Everything of the projects older than `before`, newest first. A request is as old as his first message on it, not as its filing. */
function entries(db: Database, projects: string, before: number): Entry[] {
  const said = new Map(db.query<{ id: number; first: number; last: number }, [string]>(
    `SELECT task_id AS id, MIN(at) AS first, MAX(at) AS last FROM task_inbox WHERE ${IN_PROJECTS} AND task_id IS NOT NULL AND state IN ('filed','merged') GROUP BY task_id`,
  ).all(projects).map((r) => [r.id, r]));
  const tasks = db.query<{ id: number; at: number; project: string }, [string]>(`SELECT id, created_at AS at, project FROM tasks WHERE ${IN_PROJECTS} AND ${OWNER_REQUEST}`)
    .all(projects).map((r): Entry => ({ kind: "task", id: r.id, at: said.get(r.id)?.first ?? r.at, said: said.get(r.id)?.last, project: r.project }));
  const inbox = db.query<Entry, [string]>(`SELECT state AS kind, id, at, project FROM task_inbox WHERE ${IN_PROJECTS} AND state IN ('open','question')`).all(projects);
  return [...tasks, ...inbox].filter((e) => e.at < before).sort((a, b) => b.at - a.at || b.id - a.id);
}

/** What a search reads of each request, by its number: title, short name and his messages on it. */
export function requestTexts(db: Database, projects: string): Map<number, string[]> {
  const texts = new Map<number, string[]>(db.query<{ id: number; title: string; label: string | null }, [string]>(
    `SELECT id, title, label FROM tasks WHERE ${IN_PROJECTS} AND ${OWNER_REQUEST}`,
  ).all(projects).map((t) => [t.id, [t.title, t.label ?? ""]]));
  for (const m of db.query<{ id: number; text: string }, [string]>(
    `SELECT task_id AS id, text FROM task_inbox WHERE ${IN_PROJECTS} AND task_id IS NOT NULL AND state IN ('filed','merged')`,
  ).all(projects)) texts.get(m.id)?.push(stripPointing(m.text));
  return texts;
}

/** The entries a search keeps: a request by its number and `requestTexts`; a message by its own text; with `places`, the project's name too. */
function matching(db: Database, projects: string, list: Entry[], find: readonly string[], places?: ReadonlyMap<string, ProjectPlace>): Entry[] {
  const texts = requestTexts(db, projects);
  const unfiled = new Map(db.query<{ id: number; text: string }, [string]>(
    `SELECT id, text FROM task_inbox WHERE ${IN_PROJECTS} AND state IN ('open','question')`,
  ).all(projects).map((m) => [m.id, stripPointing(m.text)]));
  const name = (e: Entry) => places?.get(e.project)!.name;
  return list.filter((e) => (e.kind === "task" ? matchesSearch(find, e.id, ...texts.get(e.id)!, name(e)) : matchesSearch(find, null, unfiled.get(e.id), name(e))));
}

/** `chatOf`, asked once per chat. */
function once(chatOf: ChatOf): ChatOf {
  const seen = new Map<string, JourneyChat | null>();
  return (id) => {
    if (!seen.has(id)) seen.set(id, chatOf(id));
    return seen.get(id)!;
  };
}

/** A finished request in review that nothing moved for this long is his to check, whatever its chat does. */
export const YOUR_CHECK_MS = 24 * 3_600_000;

/** When anything of a request last happened; `said` carries his first and latest message where the caller has read them. */
function movedAtOf(db: Database, request: Task, said?: Pick<Entry, "at" | "said">): number {
  const own = said ?? db.query<{ at: number | null; said: number | null }, [number]>(
    "SELECT MIN(at) AS at, MAX(at) AS said FROM task_inbox WHERE task_id = ? AND state IN ('filed','merged')",
  ).get(request.id)!;
  const family = db.query<{ id: number }, [number]>("SELECT id FROM tasks WHERE id = ?1 OR parent_id = ?1").all(request.id).map((r) => r.id);
  return Math.max(own.at ?? request.createdAt, own.said ?? 0, ...movedTimes(db, family).values());
}

/** Who dropped a cancelled request and why: the standing decision, else the newest status row that cancelled it (newest first). */
function stoppedOf(decision: RequestRow["decision"], history: readonly TaskHistory[]): RequestRow["stopped"] {
  const drop = decision?.act === "drop" ? decision : undefined;
  const move = drop ? undefined : history.find((h) => h.kind === "status" && h.new === "cancelled");
  const by = drop?.by ?? (move && (move.by.startsWith("owner:") ? "owner" : move.by.startsWith("manager:") ? "manager" : "host"));
  const why = words((drop ? drop.why : move?.why?.replace(/ \(evidence: [\s\S]*\)$/, "")) ?? "");
  return by && { by, ...(why ? { why } : {}) };
}

/** Reads of one request: each chat's reader is built once per call. */
export function reading(db: Database, chatOf: ChatOf, now: number) {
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
  return (request: Task, forRow: boolean, said?: Pick<Entry, "at" | "said">) => {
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
    let moved: number | undefined;
    const movedAt = (): number => (moved ??= movedAtOf(db, request, said));
    // Nobody else can check it (its chat is gone), or nobody did for a day.
    const yourCheck = request.status === "review" && state === "checking" && (!open || now - movedAt() >= YOUR_CHECK_MS);
    const next = nextOf({ open: isOpen(request.status), state, journey, hasSteps: rows.steps.some((s) => s.status !== "cancelled"), decision, yourCheck });
    const stopped = request.status === "cancelled" ? stoppedOf(decision, history.get(request.id) ?? []) : undefined;
    return { journey, open, verified, state, decision, next, yourCheck, movedAt, stopped };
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
  /** Finished, and his to check (`reading`). */
  yourCheck?: boolean;
}): RequestRow["next"] {
  if (!r.open || r.state === "later" || r.state === "kept" || r.state === "working") return undefined;
  const { waiting, steps } = r.journey;
  const first = waiting[0];
  if (first !== undefined) {
    // A parked step's waiting text ends in its `why`, which a row never shows.
    const parked = steps.find((s) => s.state === "waiting" && s.why && `${s.title} (${s.why})` === first);
    return { who: "owner", what: parked?.title ?? first };
  }
  if (r.yourCheck) return { who: "owner", what: null };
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

/** The step of a request (else the request itself) that "Needs you" offers him "It's done" and "Not yet" on; one in review has its own buttons. */
function parkedStep(db: Database, id: number): ParkedStep | undefined {
  return db.query<ParkedStep, [number, string]>("SELECT id, status FROM tasks WHERE (id = ?1 OR parent_id = ?1) AND assignee_name = ?2 ORDER BY parent_id IS NULL, id")
    .all(id, OWNER_ASSIGNEE).find((t) => isOpen(t.status) && t.status !== "review");
}

/**
 * Open request number to how many of its wishes are answered by being done; none for a single wish. One query for all of them;
 * which answers count again as open is the rule of `wishesOf` (SENT_BACK_AT there), and a test holds the two together.
 */
function wishCounts(db: Database): Map<number, NonNullable<RequestRow["wishes"]>> {
  const rows = db.query<{ id: number; done: number; total: number }, []>(
    `WITH sent AS (SELECT h.task_id AS id, MAX(h.at) AS at FROM task_history h WHERE h.task_id IN (SELECT task_id FROM task_wishes) AND (
       (h.kind = 'field' AND h.field = 'decision' AND h.new IN ('reopen','continue'))
       OR (h.kind = 'status' AND h.old IN ('done','cancelled') AND h.new NOT IN ('done','cancelled') AND NOT (h.old = 'done' AND (
         (COALESCE(h.ref, '') = 'decide:reopen' AND NOT EXISTS (SELECT 1 FROM task_history d WHERE d.task_id = h.task_id AND d.at = h.at AND d.field = 'decision' AND d.new = 'reopen'))
         OR (h.by = 'host' AND COALESCE(h.ref, '') IN (SELECT run_key FROM task_runs WHERE task_id = h.task_id AND resumed_at IS NOT NULL)))))) GROUP BY h.task_id),
     wishes AS (SELECT w.task_id AS id, CASE WHEN w.state IN ('done','dropped') AND w.at < sent.at THEN 'open' ELSE w.state END AS state
       FROM task_wishes w JOIN tasks t ON t.id = w.task_id LEFT JOIN sent ON sent.id = w.task_id WHERE t.status NOT IN ('done','cancelled'))
     SELECT id, SUM(state = 'done') AS done, SUM(state NOT IN ('dropped','moved')) AS total FROM wishes GROUP BY id HAVING COUNT(*) > 1 AND total > 0`,
  ).all();
  return new Map(rows.map(({ id, ...n }) => [id, n]));
}

/** A request in one of these waits its turn; review and blocked do not. */
const QUEUED: readonly TaskStatus[] = ["backlog", "todo", "in_progress"];

/** Request number to its place among the ones of its chat that are the manager's turn, in the order of the work. */
function queuesOf(db: Database, now: number): Map<number, NonNullable<RequestRow["queue"]>> {
  const waiting = allHanging(db, now).rows.filter((r) => r.kind === "request" && r.turn === "manager" && r.managerId !== null && QUEUED.includes(r.status));
  const asked = new Map(db.query<{ id: number; at: number }, [string]>(
    `SELECT t.id, COALESCE(m.at, t.created_at) AS at FROM tasks t
     LEFT JOIN (SELECT task_id, MIN(at) AS at FROM task_inbox WHERE task_id IN (SELECT value FROM json_each(?1)) AND state IN ('filed','merged') GROUP BY task_id) m ON m.task_id = t.id
     WHERE t.id IN (SELECT value FROM json_each(?1))`,
  ).all(JSON.stringify(waiting.map((r) => r.id))).map((r) => [r.id, r.at]));
  const ranked = (r: HangRow): Ranked => ({ id: r.id, material: false, urgent: r.priority === 0, size: r.size, going: r.status === "in_progress", priority: r.priority, at: asked.get(r.id)! });
  waiting.sort((a, b) => byWork(ranked(a), ranked(b)));
  const chats = new Map<string, number[]>();
  for (const r of waiting) {
    const ids = chats.get(r.managerId!);
    if (ids) ids.push(r.id);
    else chats.set(r.managerId!, [r.id]);
  }
  return new Map([...chats.values()].filter((ids) => ids.length > 1).flatMap((ids) => ids.map((id, i) => [id, { pos: i + 1, of: ids.length }] as const)));
}

export function rowsOf(db: Database, chatOf: ChatOf, now: number) {
  const read = reading(db, chatOf, now);
  let queues: ReturnType<typeof queuesOf> | undefined;
  let counts: ReturnType<typeof wishCounts> | undefined;
  return (e: Entry): RequestRow => {
    if (e.kind === "open") {
      const m = db.query<{ managerId: string; text: string }, [number]>("SELECT manager_id AS managerId, text FROM task_inbox WHERE id = ?").get(e.id)!;
      return {
        key: `M:${e.id}`, id: null, managerId: m.managerId, chatOpen: chatOf(m.managerId) !== null, title: words(m.text), label: null, state: "received", status: null,
        askedAt: e.at, saidAt: e.at, movedAt: e.at, updatedAt: e.at, closedAt: null, done: 0, total: 0, waiting: 0, unverified: false, checked: false, last: null,
      };
    }
    const task = getTask(db, e.id)!;
    const { journey, open, verified, state, decision, next, yourCheck, movedAt, stopped } = read(task, true, e);
    const label = db.query<{ label: string | null }, [number]>("SELECT label FROM tasks WHERE id = ?").get(e.id)?.label ?? null;
    const step = journey.work?.reason === "parked" ? parkedStep(db, task.id) : undefined;
    const wishes = isOpen(task.status) ? (counts ??= wishCounts(db)).get(task.id) : undefined;
    const queue = isOpen(task.status) ? (queues ??= queuesOf(db, now)).get(task.id) : undefined;
    return {
      ...(step ? { step } : {}), ...(wishes ? { wishes } : {}), ...(queue ? { queue } : {}),
      key: `T:${task.id}`, id: task.id, project: task.project, managerId: task.managerId, chatOpen: open, title: journey.title, label, state, status: task.status,
      priority: task.priority, movedAt: movedAt(), askedAt: e.at, saidAt: saidIn(e), updatedAt: journey.updatedAt, closedAt: isOpen(task.status) ? null : task.doneAt ?? task.updatedAt,
      done: journey.done, total: journey.total, waiting: journey.waiting.length, unverified: task.unverified, checked: state === "done" && !task.unverified && verified, last: journey.events[0] ?? null, ...(decision ? { decision } : {}),
      ...resultOf(task), ...(stopped ? { stopped } : {}), ...(next ? { next } : {}), ...(yourCheck ? { yourCheck: true as const } : {}),
    };
  };
}

/** `rows` with the pictures of his messages on each, read once for all of them. */
function withPictures(db: Database, rows: readonly RequestRow[]): void {
  const filed = new Map(rows.flatMap((r) => (r.id === null ? [] : [[r.id, r] as const])));
  const unfiled = new Map(rows.flatMap((r) => (r.id === null ? [[Number(r.key.slice(2)), r] as const] : [])));
  const said = db.query<{ id: number; task: number | null; uuid: string }, [string, string]>(
    `SELECT id, task_id AS task, msg_uuid AS uuid FROM task_inbox
     WHERE (task_id IN (SELECT value FROM json_each(?1)) AND state IN ('filed','merged')) OR id IN (SELECT value FROM json_each(?2)) ORDER BY at, id`,
  ).all(JSON.stringify([...filed.keys()]), JSON.stringify([...unfiled.keys()]));
  const stored = storedImages(said.map((m) => m.uuid));
  for (const m of said) {
    const row = unfiled.get(m.id) ?? filed.get(m.task!);
    const found = (stored.get(m.uuid) ?? []).flatMap((ref) => (ref.key && !ref.deleted && !ref.missing ? [{ ...ref, uuid: m.uuid, idx: ref.idx! }] : []));
    if (!row || !found.length) continue;
    const had = row.pictures ?? { items: [], total: 0 };
    row.pictures = { items: [...had.items, ...found].slice(0, ROW_PICTURES), total: had.total + found.length };
  }
}

/** `isMaterial` in SQL. */
const MATERIAL = "(COALESCE(kind, '') IN ('research','plan') OR source = 'brain')";

/** The open work of the projects outside his requests; nothing when there is none. */
function besideOf(db: Database, projects: string): RequestsPage["beside"] {
  const n = db.query<{ tasks: number; material: number }, [string, string]>(
    `SELECT COALESCE(SUM(parent_id IS NULL AND NOT ${MATERIAL} AND NOT (${OWNER_REQUEST})), 0) AS tasks, COALESCE(SUM(${MATERIAL}), 0) AS material
     FROM tasks WHERE ${IN_PROJECTS} AND status IN (SELECT value FROM json_each(?))`,
  ).get(projects, JSON.stringify(OPEN_STATUSES))!;
  return n.tasks || n.material ? n : undefined;
}

/** The board's handlers of both reads; 404 while the task system is off. */
export function requestHandlers(db: Database | null, chatOf: ChatOf, now: () => number, hidden: () => readonly string[] = () => loadConfigSync().hiddenProjects ?? []): HostHandlers {
  const open = (): Database => {
    if (!db) throw new CliError("the task system is off", 1, "not_found");
    return db;
  };
  return {
    "tasks.requests": async (a) => requestsPage(open(), chatOf, a ?? {}, now(), a?.all ? hidden() : []),
    "tasks.request": async (a) => requestDetail(open(), chatOf, a?.id, now()),
  };
}

/**
 * `tasks.requests`: whole days of `tz`, newest first; `before` is the `next` of the previous page. The first page also names what
 * is still open from before it. Every project is read only when `all` is said and no project is named; its rows carry `place`.
 * With `q` the pages, `openEarlier` and `closed` are of the matches only.
 */
export function requestsPage(db: Database, chatOf: ChatOf, a: { project?: unknown; all?: unknown; tz?: unknown; before?: unknown; q?: unknown }, now: number, hidden: readonly string[] = []): RequestsPage {
  const every = a.project === undefined && a.all === true;
  if (!every && (typeof a.project !== "string" || !a.project)) throw new CliError("project must be set");
  const day = dayIn(a.tz);
  if (a.before !== undefined && !(typeof a.before === "string" && /^\d{1,16}$/.test(a.before))) throw new CliError("before must be the next value of the previous page");
  if (a.q !== undefined && typeof a.q !== "string") throw new CliError("q must be a string");
  const find = searchWords(a.q);
  const scopes = projectScopes(db, every ? { all: true } : { project: a.project as string }, hidden);
  const places = new Map(scopes.flatMap((s) => s.keys.map((k) => [k, s.place] as const)));
  const projects = JSON.stringify([...places.keys()]);
  const older = entries(db, projects, a.before === undefined ? Number.MAX_SAFE_INTEGER : Number(a.before));
  const all = find.length ? matching(db, projects, older, find, every ? places : undefined) : older;
  const matched = find.length ? { matched: all.length } : {};
  const chats = once(chatOf);
  const read = rowsOf(db, chats, now);
  const row = (e: Entry): RequestRow => (every ? { ...read(e), place: places.get(e.project)! } : read(e));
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
      const { answer, ...t } = db.query<{ id: number; managerId: string; uuid: string; text: string; answer: string | null }, [number]>("SELECT id, manager_id AS managerId, msg_uuid AS uuid, text, answer FROM task_inbox WHERE id = ?").get(e.id)!;
      // The answer goes whole: the store keeps it short already.
      const kept = answer ? oneLine(answer) : "";
      last.talks.push({ ...t, at: e.at, text: words(t.text), chatOpen: chats(t.managerId) !== null, ...(kept ? { answer: kept } : {}) });
    } else {
      last.rows.push(row(e));
      count++;
    }
  }
  const next = taken < all.length ? String(all[taken - 1]!.at) : null;
  if (a.before !== undefined) {
    withPictures(db, days.flatMap((d) => d.rows));
    return { days, next, ...matched };
  }
  const found = find.length ? new Set(all.filter((e) => e.kind === "task").map((e) => e.id)) : null;
  const statuses = db.query<{ id: number; status: Task["status"] }, [string]>(`SELECT id, status FROM tasks WHERE ${IN_PROJECTS} AND ${OWNER_REQUEST}`).all(projects)
    .filter((t) => found?.has(t.id) ?? true);
  const openIds = new Set(statuses.filter((t) => isOpen(t.status)).map((t) => t.id));
  // What he wrote about last stands first in the list, closed since and asked long ago too.
  const newest = new Set(all.filter((e) => e.kind !== "question").sort((a, b) => saidIn(b) - saidIn(a)).slice(0, NEWEST_ROWS));
  const openEarlier = all.slice(taken).filter((e) => e.kind === "open" || (e.kind === "task" && (openIds.has(e.id) || newest.has(e)))).map(row);
  withPictures(db, [...days.flatMap((d) => d.rows), ...openEarlier]);
  const closed = { done: statuses.filter((t) => t.status === "done").length, cancelled: statuses.filter((t) => t.status === "cancelled").length };
  const beside = find.length ? undefined : besideOf(db, projects);
  return { days, next, closed, ...matched, ...(openEarlier.length ? { openEarlier } : {}), ...(beside ? { beside } : {}) };
}

/** `tasks.request`: one request's journey and his messages on it, oldest first. */
export function requestDetail(db: Database, chatOf: ChatOf, id: unknown, now: number): RequestDetail {
  const found = Number.isSafeInteger(id) ? db.query<{ id: number }, [number]>(`SELECT id FROM tasks WHERE id = ? AND ${OWNER_REQUEST}`).get(id as number) : null;
  if (!found) throw new CliError(`no request ${Number.isSafeInteger(id) ? `T-${id}` : "?"}`, 1, "not_found");
  const task = getTask(db, found.id)!;
  const { journey } = reading(db, chatOf, now)(task, false);
  const said = db.query<{ managerId: string; at: number; text: string; uuid: string }, [number]>(
    "SELECT manager_id AS managerId, at, text, msg_uuid AS uuid FROM task_inbox WHERE task_id = ? AND state IN ('filed','merged') ORDER BY at, id",
  ).all(found.id);
  const pictures = storedImages(said.map((m) => m.uuid));
  const messages = said.map((m) => ({ ...m, text: stripPointing(m.text), ...(pictures.has(m.uuid) ? { images: pictures.get(m.uuid)! } : {}) }));
  const decisions = decisionsOf(db, found.id);
  // The row too, for a page that does not have it in any list (a marker in an old chat).
  const row = rowsOf(db, once(chatOf), now)({ kind: "task", id: task.id, at: said[0]?.at ?? task.createdAt, said: said.at(-1)?.at, project: task.project });
  withPictures(db, [row]);
  const family = [task, ...subtasksOf(db, task.id)].map((t) => ({ id: t.id, title: plain(t.title) }));
  const wishes = wishesOf(db, task.id);
  const rethink = rethinkOf(db, found.id);
  const thought = rethink.notes.length || rethink.skips.length ? { rethink } : {};
  return { journey, messages, row, ...(wishes.length ? { wishes } : {}), ...(decisions.length ? { decisions } : {}), ...thought, ...resultOf(task), ...detailProofs(db, family) };
}
