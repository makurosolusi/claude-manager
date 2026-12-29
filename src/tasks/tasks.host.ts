import type { Database } from "bun:sqlite";
import { markTick } from "../host/host.lag.ts";
import { addProof } from "../proofs/proofs.host.ts";
import { unpictured } from "../proofs/proofs.missing.ts";
import { detailProofs } from "../proofs/proofs.store.ts";
import type { ProofShareArgs } from "../proofs/proofs.types.ts";
import { CliError } from "../cli.error.ts";
import type { HostHandlers } from "../host/host.socket.ts";
import { sameFolder } from "../storage/path.same.ts";
import { readTrace, workTokens, type TraceEvent } from "../supervise/worker.trace.ts";
import { readRecord } from "../verify/verify.store.ts";
import { adoptWork, type AdoptChat } from "./tasks.adopt.ts";
import { taskAnalytics, taskBounces } from "./tasks.analytics.ts";
import { autofile, turnEnded } from "./tasks.autofile.ts";
import { brainItemDone, syncBrain } from "./tasks.brain.ts";
import { closeTasks } from "./tasks.close.ts";
import { decisions } from "./tasks.decide.ts";
import { openTasksDb } from "./tasks.db.ts";
import { startFinish, type Finish } from "./tasks.finish.ts";
import { ownerSaid } from "./tasks.proof.ts";
import { gitCheck } from "./tasks.git.ts";
import { autoTaskFor } from "./tasks.link.ts";
import { mirrorOps, nextEpoch, scopeOf, type MirrorOp, type MirrorState } from "./tasks.mirror.ts";
import { ownerHandlers } from "./tasks.owner.ts";
import { writeOpenSnapshot } from "./tasks.open.ts";
import { canonKey, mergeFolders } from "./tasks.samefolder.ts";
import { sweepMergedReview } from "./tasks.sweep.ts";
import { sweepSteps } from "./tasks.sweep.steps.ts";
import { hangingOf } from "./tasks.hanging.ts";
import { fire, mirrored, syncRemoved, syncReview, syncRuns, type SyncCtx, type TasksHost } from "./tasks.sync.ts";
import { getTask, listHistory, listTasks, runsOf, setOrigin, subtasksOf, updateFields, upsertTask, waitsOnOwner } from "./tasks.store.ts";
import { indexDocs } from "./tasks.docs.ts";
import { docClose, docNew, docPromote } from "./tasks.docs.write.ts";
import { usualSamples } from "./tasks.usual.ts";
import { capture, fileRows, listInbox, nudgeInbox, pruneInbox, renameVerb, tasksByMessage } from "./tasks.inbox.ts";
import { noteReply } from "./tasks.reply.ts";
import { DIGEST_OPEN_MAX, DOC_INDEX_EVERY, isOwnRequest, OPEN_STATUSES, TASK_STATUSES, TASKS_TICK_MS, taskRef, type Task, type TaskStatus } from "./tasks.types.ts";
import type { TypedArgs } from "./questions.host.ts";
import { HANGING_LIMIT, HANGING_LIMIT_MAX, type TasksListArgs, type TasksVerbs } from "./tasks.verbs.types.ts";

// The task system inside the host (plan §1, §9): one ticker every TASKS_TICK_MS folds the managers' TaskCreate/TaskUpdate calls,
// worker runs, verify records, merges and brain tasks into tasks.db, and the `tasks.*` verbs read and write it.

/** A worker transcript longer than this gets no token sum (null), §7. */
const TOKENS_READ_MAX = 64 * 1024 * 1024;
/** An auto task made this recently is "the same turn" as a TaskCreate that matches it (§18.11). */
const AUTO_DEDUPE_MS = 15 * 60_000;
/** Distinct failure lines remembered so a lasting failure is logged once, not every tick. */
const LOGGED_MAX = 500;
/** How soon a write from outside the `tasks.*` verbs (a question, a handover, the board) reaches the open-tasks snapshot. */
const SNAPSHOT_CHECK_MS = 1_000;

export interface TasksDeps {
  reg: TasksHost;
  /** The chats that can take over open work of a removed one; without it such work stays where it is. */
  chats?: () => readonly AdoptChat[];
  log: (line: string) => void;
  budgetPaused: (managerId: string) => boolean;
  /** Tells the owner once that the task system could not start (the host runs on without it). */
  notify?: (title: string) => void;
  /** The Telegram chat of a task made at `at` (telegram.follow.ts `turnOriginFor`); null outside a Telegram-started turn. */
  originOf?: SyncCtx["originOf"];
  /** A new request was filed for `managerId` with this plain title; the host retitles the chat from it. */
  retitle?: (managerId: string, title: string) => void;
  /** The owner's own message in a chat, as he wrote it: also a question or a plain "ya", which the inbox skips. Never a backfilled one. */
  onOwnerText?: (a: TypedArgs) => void;
  /** Tasks changed in a tick or a `tasks.*` write; the chats they belong to (none for tasks without a chat). */
  onChanged?: (managerIds: string[]) => void;
  /** Whether an owner request in review is his to check (requests.host.ts decides); without it no `yourCheck` is sent. */
  yourCheck?: (t: Task) => boolean;
  /** Test seams: the DB path, the clock and the interval. */
  dbPath?: string;
  now?: () => number;
  everyMs?: number;
}

type Cursor = { transcript: string; epoch: number; offset: number; seq: number; createdN: number; pending: string };
type Mgr = ReturnType<TasksHost["list"]>[number];

/** Applies one mirror op as the manager; returns false for a TaskUpdate of a number the DB does not have. */
async function applyOp(s: SyncCtx, m: Mgr, op: MirrorOp): Promise<boolean> {
  const by = `manager:${m.id.slice(0, 8)}`;
  const now = s.now();
  if (op.op === "create") {
    const parentId = op.parent ? (("id" in op.parent ? getTask(s.db, op.parent.id) : mirrored(s.db, op.scope, op.parent.ext))?.id ?? null) : null;
    const recent = listTasks(s.db, { managerId: m.id, status: [...OPEN_STATUSES], limit: 50 }).items.filter((t) => t.scope === op.scope && now - t.createdAt <= AUTO_DEDUPE_MS);
    const auto = autoTaskFor(op.title, recent);
    if (auto) updateFields(s.db, auto.id, { extId: op.extId, ...(parentId ? { parentId } : {}) }, by, now);
    const id = auto?.id ?? upsertTask(s.db, { project: m.projectKey, cwd: m.cwd, managerId: m.id, scope: op.scope, title: op.title, body: op.body, source: "manager", extId: op.extId, parentId }, by, now).task.id;
    const origin = s.originOf?.(m.id, op.at ?? now);
    if (origin) setOrigin(s.db, id, origin);
    return true;
  }
  const t = mirrored(s.db, op.scope, op.extId);
  if (!t) return false;
  if (op.op === "link") {
    const before = mirrored(s.db, op.scope, op.waitsFor);
    if (!before) return false;
    if (before.id !== t.id) s.db.run("INSERT OR IGNORE INTO task_links (task_id, waits_for, at) VALUES (?,?,?)", [t.id, before.id, now]);
  } else if (op.op === "fields") updateFields(s.db, t.id, op.patch, by, now);
  else await fire(s, t.id, op.to === "completed" ? { kind: "completed" } : op.to === "deleted" ? { kind: "deleted" } : { kind: "mirror", status: op.to }, by);
  return true;
}

/** The last pass over each manager's transcript, per task system: a second one waits, since both would read the same lines from the same cursor. */
const passes = new WeakMap<SyncCtx, Map<string, Promise<string>>>();
function syncMirror(s: SyncCtx, m: Mgr): Promise<string> {
  const mine = passes.get(s) ?? new Map<string, Promise<string>>();
  passes.set(s, mine);
  const next = () => foldMirror(s, m);
  const pass = (mine.get(m.id) ?? Promise.resolve("")).then(next, next); // its own caller heard of a failed one
  mine.set(m.id, pass);
  return pass;
}

/** Folds the manager transcript's new TaskCreate/TaskUpdate calls (cursor in task_cursors); returns the current mirror scope. */
async function foldMirror(s: SyncCtx, m: Mgr): Promise<string> {
  const c = s.db.query<Cursor, [string]>("SELECT transcript, epoch, offset, seq, created_n AS createdN, pending FROM task_cursors WHERE manager_id = ?").get(m.id);
  if (!m.transcriptPath) return scopeOf(m.id, c?.epoch ?? 0);
  let state: MirrorState = { managerId: m.id, epoch: c?.epoch ?? 0, createdN: c?.createdN ?? 0, pending: c ? JSON.parse(c.pending) : {} };
  let [offset, seq] = [c?.offset ?? 0, c?.seq ?? 0];
  if (c && c.transcript !== m.transcriptPath) [state, offset, seq] = [nextEpoch(state), 0, 0]; // /clear or a new session: numbers restart
  const read = readTrace(m.transcriptPath, offset, seq);
  const { ops, state: next } = mirrorOps(read.events, state, (scope, ext) => mirrored(s.db, scope, ext) !== null);
  let unknown = 0;
  for (const op of ops) if (!(await applyOp(s, m, op))) unknown++;
  if (unknown) s.log(`tasks: manager ${m.id} updated ${unknown} task number(s) the mirror does not know; ignored`);
  s.db.run(`INSERT INTO task_cursors (manager_id, transcript, epoch, offset, seq, created_n, pending) VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(manager_id) DO UPDATE SET transcript = excluded.transcript, epoch = excluded.epoch, offset = excluded.offset, seq = excluded.seq,
    created_n = excluded.created_n, pending = excluded.pending`, [m.id, m.transcriptPath, next.epoch, read.offset, read.seq, next.createdN, JSON.stringify(next.pending)]);
  return scopeOf(m.id, next.epoch);
}

/** Work tokens of a whole transcript, read in chunks with a yield between them so the host socket stays served; null past TOKENS_READ_MAX. */
export async function sumTokens(path: string): Promise<number | null> {
  const usage: TraceEvent[] = [];
  let [offset, seq] = [0, 0];
  for (;;) {
    const r = readTrace(path, offset, seq);
    usage.push(...r.events.filter((e) => e.kind === "usage"));
    if (r.offset === offset) return workTokens(usage);
    if (r.offset > TOKENS_READ_MAX) return null;
    [offset, seq] = [r.offset, r.seq];
    await Bun.sleep(0);
  }
}

/** What the open-tasks snapshot last said, per database, so an unchanged snapshot is not rewritten. */
const openWritten = new WeakMap<Database, string>();
/** Ticks run per database, so the docs index runs on every DOC_INDEX_EVERY-th one. */
const ticks = new WeakMap<Database, number>();

const writeSnapshot = (db: Database) => void openWritten.set(db, writeOpenSnapshot(db, openWritten.get(db) ?? null));

/** One tick: each manager's mirror and runs, removed managers, Review completion, finished requests, brains, then at most one token sum. */
export async function tasksTick(s: SyncCtx, finish: Finish): Promise<void> {
  const managers = s.host.list();
  const step = async (what: string, fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (err) {
      s.log(`tasks: ${what} failed: ${(err as Error).message}`);
    }
  };
  for (const m of managers) await step(`sync of manager ${m.id}`, async () => syncRuns(s, m, await syncMirror(s, m)));
  await step("removed managers", () => syncRemoved(s, new Set(managers.map((m) => m.id))));
  await step("merged review sweep", async () => void (await sweepMergedReview(s)));
  await step("review check", () => syncReview(s));
  await step("steps under closed tasks", async () => {
    const closed = sweepSteps(s.db, s.now());
    if (!closed.length) return;
    const ids = closed.slice(0, 20).map(taskRef).join(", ") + (closed.length > 20 ? ` and ${closed.length - 20} more` : "");
    s.log(`tasks: closed ${closed.length} steps left open under closed tasks: ${ids}`);
  });
  await step("finished requests", () => finish.tick());
  const brains = new Map(managers.map((m) => [m.brainKey, m.cwd]));
  for (const [key, cwd] of brains) await step(`brain ${key}`, () => syncBrain(s, key, cwd));
  await step("autofile", async () => autofile(s));
  await step("inbox nudges", async () => {
    await nudgeInbox(s.db, s.host, new Set(managers.map((m) => m.id)), s.now(), s.log);
    pruneInbox(s.db, s.now(), s.log);
  });
  const n = (ticks.get(s.db) ?? 0) + 1;
  ticks.set(s.db, n);
  if (n % DOC_INDEX_EVERY === 1) {
    for (const m of new Map(managers.map((x) => [x.projectKey, x.cwd]))) await step(`docs of ${m[0]}`, async () => void indexDocs(s.db, m[0], m[1], s.now(), s.log));
  }
  await step("open tasks snapshot", async () => writeSnapshot(s.db));
  const job = s.db.query<{ managerId: string; runKey: string; path: string }, []>(`SELECT manager_id AS managerId, run_key AS runKey, transcript AS path
    FROM task_runs WHERE tokens IS NULL AND transcript IS NOT NULL AND ended_at IS NOT NULL ORDER BY ended_at LIMIT 1`).get();
  if (!job) return;
  let tokens: number | null = null;
  await step(`token sum of run ${job.runKey}`, async () => void (tokens = await sumTokens(job.path)));
  // Done either way: a failed or over-cap sum is not retried every tick (tokens stay null).
  s.db.run("UPDATE task_runs SET tokens = ?, transcript = NULL WHERE manager_id = ? AND run_key = ?", [tokens, job.managerId, job.runKey]);
}

const listArgs = (a: TasksListArgs): TasksListArgs => {
  for (const k of ["project", "managerId", "agent", "q", "cursor"] as const) if (a[k] !== undefined && typeof a[k] !== "string") throw new CliError(`${k} must be a string`);
  if (a.limit !== undefined && (typeof a.limit !== "number" || !Number.isInteger(a.limit))) throw new CliError("limit must be a whole number");
  if (a.status !== undefined && (!Array.isArray(a.status) || a.status.some((x) => !TASK_STATUSES.includes(x as TaskStatus)))) throw new CliError(`status must be a list of ${TASK_STATUSES.join(", ")}`);
  return a;
};

const TASK_VERBS = ["tasks.list", "tasks.get", "tasks.create", "tasks.priority", "tasks.status", "tasks.assign", "tasks.comment", "tasks.analytics", "tasks.digest",
  "tasks.capture", "tasks.inbox", "tasks.byMessage", "tasks.usual", "tasks.file", "tasks.doc.new", "tasks.doc.promote", "tasks.doc.close", "tasks.close", "tasks.decide", "tasks.rename", "tasks.proof.add", "tasks.hanging"] as const satisfies readonly (keyof TasksVerbs)[];
/** What the needs list reads while the database is closed: nothing, and it says so. */
const NO_FINISH: Pick<Finish, "asks" | "closed"> = { asks: () => ({ items: [], complete: false }), closed: () => [] };
/** Exit code the host socket passes through as the HTTP status: the task system is down, the host is not. */
const UNAVAILABLE = 503;

/** `reg` whose chats carry the key their folder has on the board, so no reader compares or stores another spelling. */
const boardHost = (db: Database, reg: TasksHost): TasksHost => ({
  list: () => reg.list().map((m) => ({ ...m, projectKey: canonKey(db, m.projectKey, m.cwd) })),
  recordExit: (id, patch) => reg.recordExit(id, patch),
  workerList: (id) => reg.workerList(id),
  workerControl: (id) => reg.workerControl(id),
  send: (id, text, uuid) => reg.send(id, text, uuid),
  ...(reg.workNow ? { workNow: (id: string) => reg.workNow!(id) } : {}),
});

/**
 * Folds each folder onto one project, starts the ticker (re-entry guarded) and returns the `tasks.*` handlers, `dispose` (stops the
 * ticker) and the DB (null when it could not be opened or migrated: the host still starts, one log line and one owner notice say why,
 * and every verb is 503). `finish` is what the "Needs you" list shows of finished requests; `adopt` gives open work of removed chats
 * a living one, false when that failed. `mirror` reads what a manager wrote since the last tick; null for an unknown one.
 */
export function startTasks(d: TasksDeps): { handlers: HostHandlers; dispose(): void; db: Database | null; tick(): Promise<void>; finish: Pick<Finish, "asks" | "closed">; turnEnded(managerId: string): void; adopt(): boolean; mirror(managerId: string): Promise<{ scope: string; project: string } | null> } {
  let db: Database;
  try {
    db = openTasksDb(d.dbPath);
  } catch (err) {
    const why = `tasks unavailable: ${(err as Error).message}`;
    d.log(`tasks: the task system is off, the host runs without it (${why})`);
    d.notify?.(`Tasks are off: ${(err as Error).message}`);
    const down = () => { throw new CliError(why, UNAVAILABLE, "server"); };
    return { handlers: Object.fromEntries([...TASK_VERBS, "tasks.finish"].map((v) => [v, down])) as HostHandlers, dispose: () => undefined, db: null, tick: async () => undefined, finish: NO_FINISH, turnEnded: () => undefined, adopt: () => true, mirror: async () => null };
  }
  const now = d.now ?? Date.now;
  const logged = new Set<string>();
  const log = (line: string) => {
    if (logged.has(line)) return;
    if (logged.size >= LOGGED_MAX) logged.clear();
    logged.add(line);
    d.log(line);
  };
  /** For the calls out of here, which must fail neither a tick nor a verb; false when `fn` failed. */
  const guarded = (what: string, fn: () => void): boolean => {
    try { fn(); return true; } catch (err) { log(`tasks: ${what} failed: ${(err as Error).message}`); return false; }
  };
  // Before anything else reads or writes a row: every key read from here on is the merged one.
  guarded("folding folders onto one project", () => mergeFolders(db, d.reg.list(), { same: sameFolder, now: now(), log }));
  const adopt = () => guarded("giving work of removed chats a living one", () => {
    const { moved } = d.chats ? adoptWork(db, d.chats()) : { moved: 0 };
    if (!moved) return;
    d.log(`tasks: ${moved} open rows of removed chats went to a living chat of their project`);
    d.onChanged?.([]);
  });
  adopt();
  const host = boardHost(db, d.reg);
  const s: SyncCtx = { db, host, git: gitCheck(log), log, now, record: readRecord, brainDone: brainItemDone, since: now() - TASKS_TICK_MS, reviewChecked: new Map(), ...(d.originOf ? { originOf: d.originOf } : {}) };
  const finish = startFinish(s);
  const lastHistory = () => db.query<{ id: number }, []>("SELECT COALESCE(MAX(id), 0) AS id FROM task_history").get()!.id;
  let told = lastHistory();
  /** Reports the history rows written since the last call. */
  const tellChanged = () => guarded("telling a task change", () => {
    const last = lastHistory();
    if (last === told) return;
    const ids = db.query<{ id: string }, [number]>("SELECT DISTINCT t.manager_id AS id FROM task_history h JOIN tasks t ON t.id = h.task_id WHERE h.id > ? AND t.manager_id IS NOT NULL").all(told).map((r) => r.id);
    told = last;
    d.onChanged?.(ids);
  });
  let snapshotAt = -1;
  /** Rewrites the open-tasks snapshot when this connection has written anything since the last time. */
  const freshSnapshot = () => guarded("open tasks snapshot", () => {
    const { n } = db.query<{ n: number }, []>("SELECT total_changes() AS n").get()!;
    if (n === snapshotAt) return;
    writeSnapshot(db);
    snapshotAt = n;
  });
  const snapshotTimer = setInterval(freshSnapshot, SNAPSHOT_CHECK_MS);
  snapshotTimer.unref();
  const holds = decisions({ db, host, log: d.log, now, budgetPaused: d.budgetPaused });
  let running: Promise<void> | null = null;
  const tick = () => (running ??= (markTick("tasks"), adopt(), guarded("returning put-off requests", holds.returnDue), tasksTick(s, finish)).finally(() => { running = null; tellChanged(); }));
  const timer = setInterval(() => void tick(), d.everyMs ?? TASKS_TICK_MS);
  timer.unref();
  const taskOf = (id: unknown) => {
    const t = typeof id === "number" ? getTask(db, id) : null;
    if (!t) throw new CliError(`no task ${typeof id === "number" ? taskRef(id) : String(id).slice(0, 20)}`, 1, "not_found");
    return t;
  };
  /** Whose turn a task in review is; no other row costs a read. */
  const checkOf = (t: Task): { yourCheck?: boolean; waitsOnYou?: true } => (t.status !== "review" ? {} : {
    ...(d.yourCheck && isOwnRequest(t) ? { yourCheck: d.yourCheck(t) } : {}),
    ...(waitsOnOwner(db, t) ? { waitsOnYou: true as const } : {}),
  });
  /** Outside `verbs`: it answers later (the picture is re-encoded first) and changes no task. */
  const shareProof = (a: ProofShareArgs) => addProof({ db, host, now, log }, a);
  /** The board's key for the project a page asks for: it sends a key only, so the folder is that of a chat with the same key. */
  const boardKey = (key: string) => canonKey(db, key, d.reg.list().find((m) => m.projectKey === key)?.cwd);
  /** The filter `a` with its project as the board has it. */
  const onBoard = <T extends { project?: string }>(a: T): T => (typeof a.project === "string" ? { ...a, project: boardKey(a.project) } : a);
  const verbs: { [V in Exclude<keyof TasksVerbs, "tasks.proof.add">]:(a: TasksVerbs[V]["args"]) => TasksVerbs[V]["result"] } = {
    "tasks.list": (a) => {
      try {
        const page = listTasks(db, onBoard(listArgs(a ?? {})));
        return { ...page, items: page.items.map((t) => ({ ...t, ...checkOf(t) })) };
      } catch (err) {
        if (err instanceof CliError || !/bad cursor/.test((err as Error).message)) throw err;
        throw new CliError((err as Error).message);
      }
    },
    "tasks.get": (a) => {
      const task = taskOf(a?.id);
      const h = listHistory(db, task.id, typeof a.historyBefore === "number" ? a.historyBefore : undefined);
      const runs = runsOf(db, task.id);
      const subtasks = subtasksOf(db, task.id);
      return { task, ...checkOf(task), subtasks, history: h.items, historyNext: h.next, runs,
        evidence: runs.flatMap((r) => (r.rid && r.evidence ? [{ rid: r.rid, ...r.evidence }] : [])), bounces: taskBounces(db, task.id),
        ...detailProofs(db, [task, ...subtasks], log) };
    },
    "tasks.hanging": (a) => {
      for (const k of ["managerId", "project"] as const) if (a?.[k] !== undefined && typeof a[k] !== "string") throw new CliError(`${k} must be a string`);
      const limit = a?.limit === undefined ? HANGING_LIMIT : a.limit;
      if (!Number.isInteger(limit) || limit < 1 || limit > HANGING_LIMIT_MAX) throw new CliError(`limit must be a whole number from 1 to ${HANGING_LIMIT_MAX}`);
      const { rows, counts } = hangingOf(db, onBoard({ ...(a?.managerId === undefined ? {} : { managerId: a.managerId }), ...(a?.project === undefined ? {} : { project: a.project }), now: now() }));
      const work = rows.filter((r) => r.turn !== "material");
      return { rows: work.slice(0, limit), counts, more: Math.max(0, work.length - limit) };
    },
    "tasks.analytics": (a) => {
      if (typeof a?.since !== "number" || !Number.isFinite(a.since)) throw new CliError("since must be epoch milliseconds");
      if (a.project !== undefined && typeof a.project !== "string") throw new CliError("project must be a string");
      return taskAnalytics(db, a.since, now(), onBoard(a).project, a.visible === true);
    },
    "tasks.digest": () => {
      const page = listTasks(db, { status: [...OPEN_STATUSES], limit: DIGEST_OPEN_MAX });
      return { at: now(), counts: page.counts, open: page.items.map(({ id, title, status, priority, project, managerId, assigneeName, why, updatedAt }) =>
        ({ id, title, status, priority, project, managerId, assigneeName, why, updatedAt })) };
    },
    "tasks.capture": (a) => {
      const m = host.list().find((x) => x.id === a?.managerId);
      if (!m) throw new CliError(`no manager ${String(a?.managerId).slice(0, 60)}`, 1, "not_found");
      if (typeof a.uuid !== "string" || !a.uuid || typeof a.text !== "string") throw new CliError("uuid and text must be strings");
      if (a.channel !== "web" && a.channel !== "telegram" && a.channel !== "backfill") throw new CliError("channel must be web, telegram or backfill");
      const { uuid, text, channel } = a;
      if (channel !== "backfill") ownerSaid(db, m.id, now()); // also what the inbox skips: an answer before it is no longer the last word
      guarded(`writing the reply ${uuid} on its task`, () => noteReply(db, { project: m.projectKey, uuid, text, channel }, now()));
      tellChanged();
      const res = capture(db,{ managerId: m.id, project: m.projectKey, cwd: m.cwd, uuid, text, channel, question: a.question === true }, now());
      if (res.captured && channel !== "backfill") guarded(`telling that the owner message ${uuid} is noted`, () => d.onChanged?.([m.id])); // no history row yet, so tellChanged would not
      if (channel !== "backfill") guarded(`reading the owner message ${uuid} of manager ${m.id}`, () => d.onOwnerText?.({ managerId: m.id, uuid, text, channel }));
      return res;
    },
    "tasks.inbox": (a) => ({ items: listInbox(db, { ...(a?.managerId ? { managerId: String(a.managerId) } : {}), ...(a?.project ? { project: boardKey(String(a.project)) } : {}), ...(typeof a?.limit === "number" ? { limit: a.limit } : {}), ...(a?.visible === true ? { visible: true } : {}) }) }),
    "tasks.byMessage": (a) => ({ items: tasksByMessage(db, a?.uuids) }),
    "tasks.usual": (a) => ({ samples: usualSamples(db, boardKey(String(a?.project ?? "")), now()) }),
    "tasks.file": (a) => fileRows({ db, now, ...(d.originOf ? { originOf: d.originOf } : {}),
      onFiled: (id, title) => {
        try { d.retitle?.(id, title); } catch (err) { d.log(`tasks: chat title of manager ${id} not set from the filed request: ${(err as Error).message}`); }
      } }, a),
    "tasks.doc.new": (a) => docNew(db, a, now(), d.log, sameFolder),
    "tasks.doc.promote": (a) => docPromote(db, a, now(), d.log),
    "tasks.doc.close": (a) => docClose(db, a, now(), d.log),
    "tasks.close": (a) => {
      const closed = closeTasks({ db, host, now }, a);
      const bare = a.as === "done" ? unpictured({ db, record: s.record, log }, closed.tasks) : [];
      return bare.length ? { ...closed, unpictured: bare } : closed;
    },
    "tasks.rename": (a) => renameVerb({ db, host, now }, a),
    "tasks.decide": holds.decide,
    ...ownerHandlers({ db, host, log: d.log, now, budgetPaused: d.budgetPaused, same: sameFolder }),
  };
  const handlers = { ...Object.fromEntries(Object.entries({ ...verbs, "tasks.finish": finish.handle }).map(([verb, run]) => [verb, (a: never) => {
    const res = run(a);
    tellChanged();
    freshSnapshot();
    return res;
  }])), "tasks.proof.add": shareProof } as HostHandlers;
  const dispose = () => {
    clearInterval(timer);
    clearInterval(snapshotTimer);
  };
  const mirror = async (managerId: string) => {
    const m = host.list().find((x) => x.id === managerId);
    return m ? { scope: await syncMirror(s, m), project: m.projectKey } : null;
  };
  return { handlers, dispose, db, tick, finish, adopt, mirror, turnEnded: (id) => guarded(`noting the end of a turn of manager ${id}`, () => turnEnded(db, id, now())) };
}
