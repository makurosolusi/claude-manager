import type { Database } from "bun:sqlite";
import { statSync } from "node:fs";
import { CliError } from "../cli.error.ts";
import type { WorkerView } from "../host/workers.types.ts";
import { explicitRef, finder, firstNamed, labelledRefs } from "../tasks/tasks.link.ts";
import { getTask } from "../tasks/tasks.store.ts";
import { mirrored } from "../tasks/tasks.sync.ts";
import { taskRef } from "../tasks/tasks.types.ts";
import { readTrack, trackPath } from "../verify/verify.track.ts";
import type { TrackLine } from "../verify/verify.types.ts";
import { lightFirst } from "./light.first.ts";
import { factsOf, rootOf, rowsOf } from "./rethink.facts.ts";
import { forHelper, heldText, parseNote, spentText } from "./rethink.note.ts";
import { isHeldRole, stuckOn } from "./rethink.rule.ts";
import { spentWays } from "./rethink.spent.ts";
import { canSkip, currentNote, endTrial, newNote, recordOf, saveNote, skipNote, tryWay, viewOf } from "./rethink.store.ts";
import { LIGHT_FIRST_RULE, type RethinkAnswer, type RethinkVerbs } from "./rethink.verbs.ts";

// The host side of "thinking again": it answers the hook's question before a worker starts, and keeps what the manager writes.
// Only the host has the tasks, the mirror and the workers, so the decision is made here and not in the hook.

const UNAVAILABLE = 503;
const LIST_MAX = 50;
/** Roles that are told the way on trial at their start. */
const TOLD_ROLES = ["coder", "debugger"];
/** A worker that has not ended: a message to it is part of the round that runs already. */
const RUNNING: ReadonlySet<WorkerView["status"]> = new Set<WorkerView["status"]>(["running", "stopping", "paused"]);
const BY = /^(?:manager:[\w-]{1,80}|owner:cli)$/;

export interface RethinkDeps {
  /** Null when the task system is off. */
  db: Database | null;
  /** Reads what the manager wrote since the last tick; null for an unknown manager. */
  mirror(managerId: string): Promise<{ scope: string; project: string } | null>;
  workers(managerId: string): WorkerView[];
  log(line: string): void;
  now?: () => number;
}

type Args<V extends keyof RethinkVerbs> = RethinkVerbs[V]["args"];
type Result<V extends keyof RethinkVerbs> = RethinkVerbs[V]["result"];
export type RethinkHandlers = { [V in keyof RethinkVerbs]: (a: Args<V>) => V extends "rethink.check" ? Promise<Result<V>> : Result<V> };

interface Asked { managerId: string; taskId: number; role: string; brief: string; launch: boolean }

const text = (v: unknown): string => (typeof v === "string" ? v : "");

/** The track record as last read, for as long as its file stays the same: some MB, and every start of a coder waits for it. */
function trackReader(): () => TrackLine[] {
  let last: { stamp: string; lines: TrackLine[] } | null = null;
  return () => {
    const s = statSync(trackPath(), { throwIfNoEntry: false });
    const stamp = s ? `${trackPath()} ${s.ino} ${s.size} ${s.mtimeMs}` : "";
    if (last?.stamp !== stamp) last = { stamp, lines: readTrack() };
    return last.lines;
  };
}

/** The last run of the worker `to` names (agent id, task id or name) when it has ended; null while it runs or is unknown. */
function endedRun(d: RethinkDeps, db: Database, managerId: string, to: string): { taskId: number | null; role: string } | null {
  const all = d.workers(managerId);
  const w = all.find((x) => x.agentId === to || x.taskId === to) ?? all.findLast((x) => !x.parentToolUseId && x.name === to);
  if (w && RUNNING.has(w.status)) return null;
  const key = w ? (w.toolUseId ?? w.taskId) : null;
  // A helper resumed for another task has one more run under "<key>@T-<id>".
  const run = rowsOf<{ taskId: number; role: string; endedAt: number | null }>(db, `SELECT task_id AS taskId, role, ended_at AS endedAt FROM task_runs
    WHERE manager_id = ?1 AND (?2 IS NOT NULL AND (run_key = ?2 OR substr(run_key, 1, length(?2) + 3) = ?2 || '@T-') OR ?2 IS NULL AND (agent_id = ?3 OR name = ?3))
    ORDER BY started_at DESC, rowid DESC LIMIT 1`, managerId, key, to)[0];
  if (w) return { taskId: run?.taskId ?? null, role: run?.role ?? w.type };
  return run && run.endedAt !== null ? run : null;
}

/** Which task the start or the message is for; null when that is not known, so nothing is held. */
async function askedFor(d: RethinkDeps, db: Database, raw: unknown): Promise<Asked | null> {
  const a = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const managerId = text(a.managerId);
  if (!managerId) return null;
  const launch = a.to === undefined;
  const said = launch ? `${text(a.description)}\n${text(a.brief)}` : text(a.message);
  const labelled = labelledRefs(said);
  const mention = launch && !labelled.length ? explicitRef(said) : null;
  const refs = mention ? [mention] : labelled;
  if (launch && !refs.length) return null;
  const mgr = await d.mirror(managerId);
  if (!mgr) return null;
  const named = firstNamed(refs, finder(mgr.project, (id) => getTask(db, id), (ext) => mirrored(db, mgr.scope, ext)))?.id ?? null;
  if (launch) return named === null ? null : { managerId, taskId: named, role: text(a.role), brief: text(a.brief), launch };
  const run = endedRun(d, db, managerId, text(a.to));
  const taskId = named ?? run?.taskId ?? null;
  return run && taskId !== null ? { managerId, taskId, role: run.role, brief: said, launch } : null;
}

/** The hold for light work; a read that fails holds nothing. */
function lightHold(d: RethinkDeps, db: Database, managerId: string, requestId: number, at: number): string | null {
  try {
    return lightFirst(db, managerId, requestId, at);
  } catch (err) {
    d.log(`rethink: the check for light work was skipped (${(err as Error).name})`); // the name only: a message can quote his words
    return null;
  }
}

async function check(d: RethinkDeps, db: Database, raw: unknown, at: number, track: () => TrackLine[]): Promise<RethinkAnswer> {
  const asked = await askedFor(d, db, raw);
  if (!asked) return {};
  const facts = factsOf(db, asked.taskId, at, track);
  if (!facts.request) return {};
  const stuck = stuckOn(facts, { taskId: asked.taskId, role: asked.role, brief: asked.brief, at }, at);
  if (stuck) return { held: heldText(stuck, taskRef(facts.request.id), canSkip(db, facts.request.id)) };
  const note = currentNote(db, asked.taskId);
  // Not `facts.openedAt`: a way put on trial moves that too, and only a skip excuses the ways that failed.
  const spent = isHeldRole(asked.role) ? spentWays(note, viewOf(db, asked.taskId).skips[0]?.at ?? 0) : null;
  if (note && spent) return { held: spentText(note, spent, taskRef(facts.request.id)) };
  const light = asked.launch && isHeldRole(asked.role) ? lightHold(d, db, asked.managerId, facts.request.id, at) : null;
  if (light) return { held: light, rule: LIGHT_FIRST_RULE };
  if (!asked.launch || !TOLD_ROLES.includes(asked.role)) return {};
  return note?.ways.some((w) => w.state === "trying") ? { tell: forHelper(note, facts) } : {};
}

const wholeNumber = (v: unknown, what: string): number => {
  if (typeof v !== "number" || !Number.isInteger(v) || v < 1) throw new CliError(`${what} must be a whole number`);
  return v;
};
const byOf = (v: unknown): string => {
  if (typeof v !== "string" || !BY.test(v)) throw new CliError("by must be manager:<id> or owner:cli");
  return v;
};

export function rethinkHandlers(d: RethinkDeps): RethinkHandlers {
  const now = d.now ?? Date.now;
  const track = trackReader();
  const open = (): Database => {
    if (!d.db) throw new CliError("the task system is off", UNAVAILABLE, "server");
    return d.db;
  };
  const refOf = (db: Database, taskId: number): string => taskRef(rootOf(db, taskId)?.id ?? taskId);
  const item = (db: Database, taskId: number) => {
    const root = rootOf(db, taskId);
    if (!root) throw new CliError(`${taskRef(taskId)} not found`, 1, "not_found");
    return { taskId: root.id, title: root.title, ...viewOf(db, root.id) };
  };
  return {
    "rethink.check": async (a) => {
      if (!d.db) return {};
      try {
        return await check(d, d.db, a, now(), track);
      } catch (err) {
        d.log(`rethink: a check was skipped (${(err as Error).name})`); // the name only: a message can quote his words
        return {};
      }
    },
    "rethink.new": (a) => ({ text: newNote(open(), wholeNumber(a.taskId, "taskId"), now()) }),
    "rethink.save": (a) => {
      const [db, id, by] = [open(), wholeNumber(a.taskId, "taskId"), byOf(a.by)];
      const parsed = parseNote(text(a.text), now());
      if ("problems" in parsed) throw new CliError(parsed.problems.join("\n"));
      return { note: saveNote(db, id, parsed.note, by, now(), a.linksUnchecked === true), ref: refOf(db, id) };
    },
    "rethink.try": (a) => {
      const [db, id] = [open(), wholeNumber(a.taskId, "taskId")];
      return { note: tryWay(db, id, wholeNumber(a.way, "way"), byOf(a.by), now()), ref: refOf(db, id) };
    },
    "rethink.result": (a) => {
      const [db, id] = [open(), wholeNumber(a.taskId, "taskId")];
      if (a.outcome !== "worked" && a.outcome !== "failed") throw new CliError("outcome must be worked or failed");
      return { note: endTrial(db, id, wholeNumber(a.way, "way"), a.outcome, text(a.learned), byOf(a.by), now()), ref: refOf(db, id) };
    },
    "rethink.skip": (a) => {
      const [db, id] = [open(), wholeNumber(a.taskId, "taskId")];
      skipNote(db, id, text(a.why), byOf(a.by), now());
      return { ref: refOf(db, id) };
    },
    "rethink.list": (a) => {
      const db = open();
      const ids = a.taskId === undefined ? rowsOf<{ id: number }>(db, "SELECT task_id AS id FROM rethink_notes GROUP BY task_id ORDER BY MAX(id) DESC LIMIT ?", LIST_MAX).map((r) => r.id) : [wholeNumber(a.taskId, "taskId")];
      return { items: ids.map((id) => item(db, id)), record: recordOf(db) };
    },
  };
}
