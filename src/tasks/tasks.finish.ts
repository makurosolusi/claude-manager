import type { SQLQueryBindings } from "bun:sqlite";
import { CliError } from "../cli.error.ts";
import type { NeedsVerbs, NeedsView } from "../needs/needs.types.ts";
import { waitsOnAnswer } from "./questions.store.ts";
import type { GitCheck } from "./tasks.git.ts";
import { completeGuard, type GuardFail, type GuardRun } from "./tasks.machine.ts";
import { heldSql } from "./tasks.held.ts";
import { statusNote } from "./tasks.owner.ts";
import { answerIn, changeInMain, countedFiles, lastSaid, projectFiles, readTurns, type Turn } from "./tasks.proof.ts";
import { applyStep, getTask, runsOf, subtasksOf, WITH } from "./tasks.store.ts";
import { guardRuns, isOwnerRequest, settleOutcomes, type SyncCtx } from "./tasks.sync.ts";
import { HOST_FILER } from "./tasks.autofile.ts";
import { RENAMED } from "./tasks.inbox.ts";
import { BOUNCE_WHY, isMaterial, isOpen, OPEN_STATUSES, taskRef, type ResultCode, type Task, type TaskRun, type TaskStatus } from "./tasks.types.ts";
import { mustList, openWishes } from "./tasks.wishes.ts";

// Finished owner requests (docs/plans/improve-backbone.md §4). One that is proven finished closes by itself, with Undo for a day; one
// that looks finished but cannot be proven is offered once in the "Needs you" list. Proof is strict: every run ended, was checked and
// has its commits in the main branch, every done step has a run, and nothing about it waits, runs or changed a moment ago. On top of
// that the host must have seen the result itself (tasks.proof.ts): the edits in the main branch, or without edits an answer to him.

/** No judging this long after the host started: a chat that was mid-turn may still be coming back. */
export const BOOT_QUIET_MS = 2 * 60_000;
/** Without a change for this long, a proven request closes. */
export const FINISH_QUIET_MS = 10 * 60_000;
/** One request is checked at most this often. */
export const FINISH_CHECK_MS = 10 * 60_000;
/** Most git questions per tick, over all requests. */
export const CHECKS_PER_TICK = 5;
/** A request that looks finished but is not proven, and whose manager is gone, is offered after this quiet time. */
export const ASK_QUIET_MS = 24 * 3_600_000;
/** Any open request is offered when nothing moved for this long. */
export const ASK_STALE_MS = 14 * 24 * 3_600_000;
/** A message of his that nobody filed holds what would close by itself for this long at most. */
const UNREAD_MS = 24 * 3_600_000;
export const FINISH_UNDO_MS = 24 * 3_600_000;
/** The one-time pass over the requests that were open before this rule (`task_sweeps`). */
export const FINISHED_SWEEP = "finished-requests-v1";
const IDS_MAX = 200;
const CLOSED_WHY = "every step checked and merged";
/** History `ref` of a close by this rule, and of one he asked for: both can be undone, only the first is listed. */
const AUTO = "auto:";
const ASKED = "closed:";
/** History `ref` of his Undo of a close he asked for: the pair leaves the request as it was, so neither is a change of it. */
const TAKEN_BACK = "undone:";
/** Batch prefix of the one-time pass over old requests: nobody is told about work that ended long ago. */
const SWEPT = "sweep-";
/** History `ref` of a close by that pass. */
export const sweptRef = (ref: string | null): boolean => ref?.startsWith(AUTO + SWEPT) === true;
/** Who may close, answer or put off: the owner on this dashboard, a paired device or his Telegram. */
export const BY_RE = /^(?:owner:[^\s]{1,80}|telegram:-?\d{1,20})$/;
/** SQL: a history row he wrote. */
const HIS = "(by LIKE 'owner:%' OR by LIKE 'telegram:%')";
/**
 * SQL: he said it is not finished, by any move of his but to done or cancelled, a comment, or a message of his that the manager merged
 * into it (`fileRows` in tasks.inbox.ts writes that `why`). Taking back his own close says nothing about the work.
 */
const SENT_BACK = `((kind = 'status' AND new NOT IN ('done','cancelled') AND ${HIS} AND COALESCE(ref, '') NOT LIKE '${TAKEN_BACK}%' AND COALESCE(ref, '') NOT LIKE '${WITH}%' AND COALESCE(ref, '') NOT IN ('decide:later','decide:keep','decide:continue') AND COALESCE(ref, '') NOT LIKE 'decide:undo%') OR (kind = 'comment' AND (${HIS} OR why = 'owner request merged')))`;

/** Why a request is not proven; `not looked` = the check itself broke. */
type Unproven = GuardFail | "a step without a run" | "the last report is not a finished one" | "no change in the main branch yet" | "no answer in the chat yet" | "not looked";

/** An open request offered to him for closing. */
export interface FinishAsk {
  id: number;
  /** Changes only when the request does, so a "Not yet" on this key lasts until then. */
  key: string;
  managerId: string | null;
  project: string;
  title: string;
  /** When it last changed. */
  moved: number;
  why: string;
}

type Args = NeedsVerbs["tasks.finish"]["args"];
type Result = NeedsVerbs["tasks.finish"]["result"];

export interface Finish {
  /** Closes what is proven; at most CHECKS_PER_TICK git questions. */
  tick(): Promise<void>;
  /** `tasks.finish`: he closes requests (`ids`), or takes a batch back (`batch`, `undo`). */
  handle(a: Args): Result;
  /** What to offer him. `complete` false: some requests were not looked at yet, so an empty list is not "nothing". */
  asks(): { items: FinishAsk[]; complete: boolean };
  /** The batches closed by themselves in the last day, newest first, without what moved again. */
  closed(): NeedsView["closed"];
}

/** One request as the database has it now. */
interface Facts {
  t: Task;
  /** Its steps, and theirs; documents and notes are left out, they never hold it open. */
  steps: Task[];
  runs: Map<number, TaskRun[]>;
  /** Its last change: any history row but the host's own "held" notes and a close he took back, or a run that started or ended. */
  moved: number;
  /** When he last took back a close of his own: it does not close by itself right after that. */
  takenBackAt: number;
  /** He wrote in one of its chats and nobody filed it yet: it may say that this is not finished. */
  unread: boolean;
  /** It waits on something that is not over: a run, an open turn, a question, or him. */
  held: boolean;
  /** When he last sent it, or a step of it, back (`SENT_BACK`). */
  sentBackAt: number | null;
  /** A wish of it has no answer, or it still needs its list: it never closes by itself. */
  wished: boolean;
}
/** `answered`: the answer it closes on, null when it closes on its edits. */
type Proof = { id: number; moved: number; answered: number | null };
type Seen = { fail: Unproven | null; answered: number | null };
type CloseRow = { id: number; taskId: number; title: string; at: number; ref: string; old: TaskStatus; latest: number };

const conflict = (message: string) => new CliError(message, 1, "conflict");
const marks = (n: number) => Array(n).fill("?").join(",");
const doneSteps = (f: Facts) => f.steps.filter((x) => x.status === "done");
const allRuns = (f: Facts) => [...f.runs.values()].flat();

/** He never sent it back, or work ended after he last did: only that work can say it is finished. */
const redone = (f: Facts): boolean => f.sentBackAt === null || allRuns(f).some((r) => (r.endedAt ?? 0) > f.sentBackAt!);

/** All of it is over, and each done step was somebody's work. */
const settled = (f: Facts): boolean => allRuns(f).length > 0 && !f.steps.some((x) => isOpen(x.status)) && doneSteps(f).every((x) => f.runs.get(x.id)!.length > 0) && redone(f);

/** Nothing stands against closing it now, once it is proven. */
const mayClose = (f: Facts, now: number): boolean => !f.held && !f.unread && !f.wished && settled(f) && now - f.takenBackAt >= FINISH_QUIET_MS;

/** The board says it is over, proven or not. A step in review is the manager's to check, unless it is parked on him. */
const looksDone = (f: Facts): boolean => f.steps.every((x) => !isOpen(x.status) || (x.status === "review" && x.assigneeName !== "owner"))
  && (doneSteps(f).length > 0 || f.t.status === "review") && redone(f);

/** The run that ended last came back with a finished report. */
const endedWell = (runs: readonly TaskRun[]): boolean => {
  const last = runs.reduce<TaskRun | null>((a, r) => ((r.endedAt ?? 0) >= (a?.endedAt ?? 0) ? r : a), null);
  return last?.outcome === "verified" || last?.outcome === "unverified";
};

/** The tick's git questions are used up; the check goes on in the next one. */
class OutOfChecks extends Error {}

export function startFinish(s: SyncCtx): Finish {
  const { db } = s;
  const checked = new Map<number, Seen & { at: number; moved: number }>();
  /** The check under way and the answers it has, so a request with many commits gets through in several ticks. */
  let begun: { id: number; moved: number; answers: Map<string, boolean> } | null = null;
  let sweep: { left: number[]; proven: Proof[] } | null = null;
  let left = 0;
  let swept = false;
  /** The transcripts read in this tick, each once; null = unreadable. */
  const read = new Map<string, Turn[] | null>();

  const num = (sql: string, ...binds: SQLQueryBindings[]): number | null => db.query<{ n: number | null }, SQLQueryBindings[]>(sql).get(...binds)?.n ?? null;
  const openIds = (): number[] => db.query<{ id: number }, SQLQueryBindings[]>(`SELECT id FROM tasks WHERE kind = 'request' AND source = 'owner' AND status IN (${marks(OPEN_STATUSES.length)}) AND NOT ${heldSql("tasks")} ORDER BY id`)
    .all(...OPEN_STATUSES).map((r) => r.id);

  /** The open owner request `id` with all it stands on; null when it is none. */
  function factsOf(id: number): Facts | null {
    const t = getTask(db, id);
    if (!t || !isOwnerRequest(t) || !isOpen(t.status)) return null;
    const all = new Map([[t.id, t]]);
    for (const x of all.values()) for (const y of subtasksOf(db, x.id)) if (!all.has(y.id) && !isMaterial(y)) all.set(y.id, y);
    const family = [...all.values()];
    const ids = [...all.keys()];
    const runs = new Map(ids.map((x) => [x, runsOf(db, x)]));
    const flat = [...runs.values()].flat();
    const chats = new Set([...family.map((x) => x.managerId), ...flat.map((r) => r.managerId)].filter((x) => x !== null));
    // An answer still on its way to the manager is not over either, for a day: one to a chat that is gone never arrives.
    const asked = waitsOnAnswer(db, ids, [...chats], s.now() - ASK_QUIET_MS);
    return {
      t, steps: family.slice(1), runs,
      moved: Math.max(num(`SELECT MAX(at) AS n FROM task_history WHERE kind <> 'held' AND COALESCE(ref, '') NOT LIKE '${ASKED}%' AND COALESCE(ref, '') NOT LIKE '${TAKEN_BACK}%' AND COALESCE(ref, '') NOT LIKE '${WITH}%' AND COALESCE(ref, '') <> '${RENAMED}' AND task_id IN (${marks(ids.length)})`, ...ids) ?? t.updatedAt, ...flat.map((r) => Math.max(r.startedAt, r.endedAt ?? 0))),
      held: asked || flat.some((r) => r.endedAt === null) || family.some((x) => isOpen(x.status) && x.assigneeName === "owner") || [...chats].some((c) => s.host.workNow?.(c).working === true),
      takenBackAt: num(`SELECT MAX(at) AS n FROM task_history WHERE task_id = ? AND ref LIKE '${TAKEN_BACK}%'`, t.id) ?? 0,
      unread: num(`SELECT 1 AS n FROM task_inbox WHERE manager_id IN (${marks(chats.size)}) AND (state = 'open' OR filed_by = '${HOST_FILER}') AND at > ? LIMIT 1`, ...chats, s.now() - UNREAD_MS) !== null,
      sentBackAt: num(`SELECT MAX(at) AS n FROM task_history WHERE task_id IN (${marks(ids.length)}) AND ${SENT_BACK}`, ...ids),
      wished: openWishes(db, t.id).length > 0 || mustList(db, t.id),
    };
  }

  /** What is missing for a proof (rules 3 and 4), or null. A branch's name proves nothing here: each commit itself must be in the main branch. */
  async function missing(f: Facts, git: GitCheck): Promise<Unproven | null> {
    const guards = new Map<number, GuardRun[]>();
    for (const x of [f.t, ...f.steps]) guards.set(x.id, await guardRuns({ ...s, git }, x, true));
    const failOf = (runs: GuardRun[]): Unproven | null => {
      const g = completeGuard(runs);
      return g.ok ? (g.unverified ? "unverified" : null) : g.reason;
    };
    const fail = failOf([...guards.values()].flat());
    if (fail) return fail;
    if (!endedWell(allRuns(f))) return "the last report is not a finished one";
    for (const x of doneSteps(f)) {
      if (!f.runs.get(x.id)!.length) return "a step without a run";
      const own = failOf(guards.get(x.id)!); // a failed run without a report is excused only by another run of the same step
      if (own) return own;
      if (!endedWell(f.runs.get(x.id)!)) return "the last report is not a finished one";
    }
    return null;
  }

  /** What the host saw of the result: with edits, that the main branch holds them; without, the manager's answer to him. */
  async function result(f: Facts, git: GitCheck): Promise<Seen> {
    const edits = [f.t, ...f.steps].flatMap((x) => f.runs.get(x.id)!.flatMap((r) => {
      const files = projectFiles(x.cwd, r.evidence?.files ?? []);
      return files.length ? [{ cwd: x.cwd, files, commits: r.evidence!.commits, startedAt: r.startedAt }] : [];
    }));
    const inMain = await changeInMain(git, edits);
    if (inMain !== null) return { fail: inMain ? null : "no change in the main branch yet", answered: null };
    const answered = answerTo(f);
    return answered === null ? { fail: "no answer in the chat yet", answered } : { fail: null, answered };
  }

  /** When the chat's manager answered after he asked and after the last helper ended, with no message of his since; else null. */
  function answerTo(f: Facts): number | null {
    const chat = f.t.managerId;
    const path = chat && s.host.list().find((m) => m.id === chat)?.transcriptPath;
    if (!path) return null;
    if (!read.has(path)) {
      try {
        read.set(path, readTurns(path));
      } catch (err) {
        s.log(`tasks: looking for the answer to ${taskRef(f.t.id)} in chat ${chat} failed: ${(err as Error).message}`);
        read.set(path, null);
      }
    }
    const turns = read.get(path);
    if (!turns) return null;
    const runs = allRuns(f).sort((a, b) => (a.endedAt ?? 0) - (b.endedAt ?? 0));
    const ids = [f.t, ...f.steps].map((x) => x.id);
    const messages = db.query<{ uuid: string }, number[]>(`SELECT msg_uuid AS uuid FROM task_inbox WHERE task_id IN (${marks(ids.length)})`).all(...ids);
    const at = answerIn(turns, { last: runs.at(-1)?.agentId ?? null, agents: new Set(runs.flatMap((r) => r.agentId ?? [])), messages: new Set(messages.map((m) => m.uuid)) });
    const asked = num("SELECT MIN(at) AS n FROM task_inbox WHERE task_id = ?", f.t.id) ?? f.t.createdAt;
    const after = Math.max(asked, ...allRuns(f).map((r) => r.endedAt ?? 0));
    return at !== null && at > after && lastSaid(db, chat) <= at ? at : null;
  }

  /** Checks one request and remembers the answer; false when this tick's git questions ran out first. */
  async function check(f: Facts): Promise<boolean> {
    if (begun?.id !== f.t.id || begun.moved !== f.moved) begun = { id: f.t.id, moved: f.moved, answers: new Map() };
    const { answers } = begun;
    const ask = async (key: string, run: () => Promise<boolean>): Promise<boolean> => {
      const known = answers.get(key);
      if (known !== undefined) return known;
      if (left <= 0) throw new OutOfChecks();
      left--;
      const yes = await run();
      answers.set(key, yes);
      return yes;
    };
    let seen: Seen;
    const git: GitCheck = {
      ...s.git, branchMerged: async () => false,
      merged: (root, sha) => ask(`merged ${root} ${sha}`, () => s.git.merged(root, sha)),
      cleanInBase: async (root, files, since) => files.length > 0 && ask(`clean ${root} ${since} ${files.join("\0")}`, () => s.git.cleanInBase(root, files, since)),
      allInBase: async (root, files, since) => ask(`all ${root} ${since} ${files.join("\0")}`, () => s.git.allInBase(root, files, since)),
      ownCommit: (root, sha, since, files) => ask(`own ${root} ${sha} ${since} ${files.join("\0")}`, () => s.git.ownCommit(root, sha, since, files)),
      unmerged: (root, files, since) => ask(`unmerged ${root} ${since} ${files.join("\0")}`, () => s.git.unmerged(root, files, since)),
    };
    const guardClean = async (root: string, files: readonly string[], ended: number): Promise<boolean> => {
      if (!files.length) return false;
      // For the guard, a run that wrote no file git keeps in the project has nothing to commit.
      const counted = await countedFiles(git, root, files);
      return counted.length === 0 || git.cleanInBase(root, counted, ended);
    };
    try {
      const fail = await missing(f, { ...git, cleanInBase: guardClean });
      seen = fail ? { fail, answered: null } : await result(f, git);
    } catch (err) {
      if (err instanceof OutOfChecks) return false;
      s.log(`tasks: checking whether ${taskRef(f.t.id)} is finished failed: ${(err as Error).message}`);
      seen = { fail: "not looked", answered: null };
    }
    begun = null;
    checked.set(f.t.id, { at: s.now(), moved: f.moved, ...seen });
    return true;
  }
  /** The proof of the last check, while nothing changed since; null when there is none. */
  const proven = (f: Facts): Proof | null => {
    const c = checked.get(f.t.id);
    if (c?.moved !== f.moved || c.fail !== null || !settled(f)) return null;
    if (c.answered !== null && lastSaid(db, f.t.managerId!) > c.answered) return null;
    return { id: f.t.id, moved: f.moved, answered: c.answered };
  };

  function closeOne(t: Task, by: string, why: string, ref: string, result?: ResultCode): Task | null {
    if (!applyStep(db, t, { status: "done", why: null, ...(result ? { result } : {}), history: [{ kind: "status", field: "status", old: t.status, new: "done", why, ref }] }, by, s.now())) return null;
    settleOutcomes(db, t.id);
    return getTask(db, t.id);
  }

  /** Closes the proven ones as one batch, each only if nothing changed since its proof. */
  function closeProven(list: readonly Proof[], prefix = ""): void {
    if (!list.length) return;
    const ref = `${AUTO}${prefix}${crypto.randomUUID()}`;
    db.transaction(() => {
      for (const p of list) {
        const f = factsOf(p.id);
        const stillSaid = !f || p.answered === null || lastSaid(db, f.t.managerId!) <= p.answered;
        if (f && f.moved === p.moved && stillSaid && mayClose(f, s.now())) closeOne(f.t, "host", CLOSED_WHY, ref, p.answered === null ? "checked" : "answered");
      }
    }).immediate();
  }

  /** The old pile, once: checked over as many ticks as it takes, closed with its marker in one write, so a restart begins anew. */
  async function sweepOld(): Promise<boolean> {
    db.run("CREATE TABLE IF NOT EXISTS task_sweeps (name TEXT PRIMARY KEY, at INTEGER NOT NULL)");
    if (db.query("SELECT 1 FROM task_sweeps WHERE name = ?").get(FINISHED_SWEEP)) return (swept = true);
    sweep ??= { left: openIds(), proven: [] };
    while (sweep.left.length) {
      const f = factsOf(sweep.left[0]!);
      if (f && mayClose(f, s.now())) {
        if (!(await check(f))) return false;
        const p = proven(f);
        if (p) sweep.proven.push(p);
      }
      sweep.left.shift();
    }
    const found = sweep.proven;
    db.transaction(() => {
      if (db.run("INSERT OR IGNORE INTO task_sweeps (name, at) VALUES (?, ?)", [FINISHED_SWEEP, s.now()]).changes) closeProven(found, SWEPT);
    }).immediate();
    swept = true;
    sweep = null;
    return true;
  }

  async function tick(): Promise<void> {
    const now = s.now();
    if (now - s.since < BOOT_QUIET_MS) return;
    left = CHECKS_PER_TICK;
    read.clear();
    if (!swept && !(await sweepOld())) return;
    const open = openIds();
    const known = new Set(open);
    for (const id of checked.keys()) if (!known.has(id)) checked.delete(id);
    const at = (id: number) => (id === begun?.id ? -1 : (checked.get(id)?.at ?? 0)); // the one under way first, then the longest not looked at
    const found: Proof[] = [];
    for (const id of open.filter((x) => now - (checked.get(x)?.at ?? 0) >= FINISH_CHECK_MS).sort((a, b) => at(a) - at(b))) {
      const f = factsOf(id);
      if (!f || f.held || !allRuns(f).length || now - f.moved < FINISH_QUIET_MS) continue;
      if (!settled(f) && !looksDone(f) && now - f.moved < ASK_STALE_MS) continue;
      if (!(await check(f))) break;
      const p = proven(f);
      if (p) found.push(p);
    }
    closeProven(found);
  }

  function asks(): ReturnType<Finish["asks"]> {
    const items: FinishAsk[] = [];
    let complete = true;
    const chats = new Set(s.host.list().map((m) => m.id));
    for (const id of openIds()) {
      const f = factsOf(id);
      if (!f || f.held) continue;
      const quiet = s.now() - f.moved;
      const stale = quiet >= ASK_STALE_MS;
      // A manager that is still there checks and closes it itself; he is asked only once it is gone.
      const gone = !f.t.managerId || !chats.has(f.t.managerId);
      if (!stale && !(gone && quiet >= ASK_QUIET_MS && looksDone(f))) continue;
      let why: string | null = allRuns(f).length ? null : "a step without a run";
      let owed = false;
      if (!why) {
        const c = checked.get(id);
        if (c?.moved !== f.moved || c.fail === "not looked") { complete = false; continue; }
        const done = !!proven(f);
        owed = done && f.wished;
        if (c.fail === "running" || c.fail === "uncommitted" || (done && !owed)) continue; // work left, or it closes by itself
        why = owed ? "a wish without an answer" : (c.fail ?? "opened again");
      }
      items.push({ id, key: `finished:${id}:${f.moved}`, managerId: f.t.managerId, project: f.t.project, title: f.t.title, moved: f.moved, why: stale && !owed ? "no change for 14 days" : why });
    }
    return { items, complete };
  }

  /** Closing rows by `where`, each with the newest status row of its task: they differ once the task moved again. */
  // `at` is when the batch first closed the task: closing it again after a late follow-up does not restart the Undo time.
  const closeRows = (where: string, ...binds: SQLQueryBindings[]): CloseRow[] => db.query<CloseRow, SQLQueryBindings[]>(`SELECT h.id, h.task_id AS taskId, t.title, h.ref, h.old,
      (SELECT MIN(at) FROM task_history WHERE task_id = h.task_id AND ref = h.ref) AS at,
      (SELECT MAX(id) FROM task_history WHERE task_id = h.task_id AND kind = 'status') AS latest
    FROM task_history h JOIN tasks t ON t.id = h.task_id WHERE h.kind = 'status' AND ${where} ORDER BY h.at DESC, h.id`).all(...binds);

  function closed(): NeedsView["closed"] {
    const since = s.now() - FINISH_UNDO_MS;
    const rows = closeRows(`h.at >= ? AND h.ref LIKE '${AUTO}%'`, since).filter((r) => r.latest === r.id && r.at >= since);
    return [...Map.groupBy(rows, (r) => r.ref)].map(([ref, of]) => ({ batch: ref.slice(AUTO.length), at: of[0]!.at, tasks: of.map((r) => ({ id: r.taskId, title: r.title })) }));
  }

  /** Why the task stood where it stood before the close, for its card. */
  const whyBefore = (r: CloseRow): string | null => {
    const h = db.query<{ why: string | null }, SQLQueryBindings[]>("SELECT why FROM task_history WHERE task_id = ? AND id < ? AND kind IN ('created','status') AND new = ? ORDER BY id DESC LIMIT 1").get(r.taskId, r.id, r.old);
    return h?.why === BOUNCE_WHY ? null : (h?.why ?? null);
  };

  /** Tells each manager once what he changed, at the start of its next turn; none is started for it. */
  function tell(moves: readonly { task: Task; from: TaskStatus }[]): void {
    const live = new Map(s.host.list().map((m) => [m.id, m]));
    for (const [id, of] of Map.groupBy(moves, (m) => m.task.managerId)) {
      const m = id && live.get(id);
      if (!m) continue;
      try {
        s.host.recordExit(m.id, { exit: m.exit ?? null, note: of.map((x) => statusNote(x.task, x.from)).join("\n") });
      } catch (err) {
        s.log(`tasks: note on ${of.map((x) => taskRef(x.task.id)).join(", ")} to manager ${m.id} failed: ${(err as Error).message}`);
      }
    }
  }

  /** Puts back what this batch closed and nothing moved since. */
  function undo(batch: string, by: string): Result {
    const rows = closeRows("h.ref IN (?, ?)", AUTO + batch, ASKED + batch);
    if (!rows.length) throw new CliError(`no closed batch ${batch.slice(0, 40)}`, 1, "not_found");
    if (s.now() - rows[0]!.at > FINISH_UNDO_MS) throw conflict("Undo is over after 24 hours; move the request on the Tasks page");
    const tasks = db.transaction(() => rows.flatMap((r) => {
      const t = getTask(db, r.taskId)!;
      const back = { status: r.old, why: whyBefore(r), undo: true, history: [{ kind: "status" as const, field: "status", old: "done", new: r.old, why: "closing undone", ...(r.ref.startsWith(ASKED) ? { ref: TAKEN_BACK + batch } : {}) }] };
      return r.latest === r.id && t.status === "done" && applyStep(db, t, back, by, s.now()) ? [getTask(db, t.id)!] : [];
    })).immediate();
    if (!tasks.length) throw conflict("already undone or moved on");
    tell(tasks.map((task) => ({ task, from: "done" })));
    return { batch, tasks };
  }

  /** He closes these himself, proven or not; one that runs again or is closed already is left out. */
  function closeAsked(ids: number[], by: string): Result {
    const batch = crypto.randomUUID();
    const moves = db.transaction(() => [...new Set(ids)].flatMap((id) => {
      const t = getTask(db, id);
      if (!t) throw new CliError(`no task ${taskRef(id)}`, 1, "not_found");
      if (!isOwnerRequest(t)) throw new CliError(`${taskRef(id)} is not a request of the owner`);
      const f = factsOf(id);
      const task = f && !allRuns(f).some((r) => r.endedAt === null) ? closeOne(t, by, "closed from the finished list", ASKED + batch) : null;
      return task ? [{ task, from: t.status }] : [];
    })).immediate();
    if (!moves.length) throw conflict("nothing closed: already closed, or work runs on it again");
    tell(moves);
    return { batch, tasks: moves.map((m) => m.task) };
  }

  function handle(a: Args): Result {
    if (typeof a?.by !== "string" || !BY_RE.test(a.by)) throw new CliError('by must be "owner:<device id|loopback>" or "telegram:<id>": only the owner closes these');
    if (a.batch !== undefined || a.undo !== undefined) {
      if (typeof a.batch !== "string" || !a.batch || a.undo !== true || a.ids !== undefined) throw new CliError("to undo, pass batch and undo: true");
      return undo(a.batch, a.by);
    }
    if (!Array.isArray(a.ids) || !a.ids.length || a.ids.length > IDS_MAX || !a.ids.every((n) => Number.isSafeInteger(n) && n > 0)) throw new CliError(`ids must be 1 to ${IDS_MAX} task numbers`);
    return closeAsked(a.ids, a.by);
  }

  return { tick, handle, asks, closed };
}
