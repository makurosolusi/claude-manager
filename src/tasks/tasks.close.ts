import type { Database } from "bun:sqlite";
import { CliError } from "../cli.error.ts";
import { redactSecrets } from "../policy/secret.redact.ts";
import { holdOf } from "./tasks.decide.ts";
import { cleanText } from "./tasks.owner.ts";
import { applyStep, closesWith, getTask, liveRun, putOffByOwner, stepsOf, waitsOnOwner } from "./tasks.store.ts";
import { isOwnerRequest, type TasksHost } from "./tasks.sync.ts";
import { OPEN_STATUSES, taskRef, type Task } from "./tasks.types.ts";
import type { TasksVerbs } from "./tasks.verbs.types.ts";
import { mustList, openWishes, settleWishes, WISHES_MAX } from "./tasks.wishes.ts";

// `tasks.close`: a manager closes open tasks of its own project as done or cancelled, so merged work does not pile up in
// Review. Audited, not forbidden: every close is a status row by `manager:<id>` with the reason and evidence on the card;
// the owner can move any task back from the board. Workers are refused by the policy hook (policy.three.ts), not here.

export const CLOSE_AS = ["done", "cancelled"] as const;
export const CLOSE_IDS_MAX = 50;
export const CLOSE_REASON_MAX = 500;
export const CLOSE_EVIDENCE_MAX = 300;
export const CLOSE_RESULT_MAX = 200;
/** A word that says nothing to the owner: a task number, a bare number or a commit hash. */
const ID_ONLY = /^(t-\d+|#?\d+|(?=[a-f]*\d)[0-9a-f]{7,64})$/i;
export const RESULT_HELP = "Give `result`: one plain sentence in the owner's language saying what he got, not an id or a commit hash";

/** What he reads on the closed request: one line, secrets masked; null when none was given. */
function resultOf(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  const s = cleanText(raw, "result", CLOSE_RESULT_MAX, true);
  if (s.split(/[\s,.;:()]+/).every((w) => !w || ID_ONLY.test(w))) throw new CliError(`${RESULT_HELP}. Nothing was closed.`);
  return redactSecrets(s);
}

type Args = TasksVerbs["tasks.close"]["args"];

/** Most steps one refusal names, and the longest title it quotes. */
const NAMED_MAX = 5;
const TITLE_MAX = 60;
const named = (t: Task): string => {
  const title = redactSecrets(t.title); // before the cut, which could leave half a secret unrecognised
  return `${taskRef(t.id)} "${title.length > TITLE_MAX ? `${title.slice(0, TITLE_MAX)}…` : title}"`;
};

/** What stands against closing `tasks` as `as`: work a helper is on, and for done the steps that would stay open. */
function unfinished(db: Database, tasks: readonly Task[], as: Args["as"], by: string): string[] {
  const asked = new Set(tasks.map((t) => t.id));
  const found = new Map<number, string>();
  for (const t of tasks) {
    for (const s of [t, ...stepsOf(db, t.id)]) {
      if (found.has(s.id)) continue;
      if (liveRun(db, s.id)) found.set(s.id, `a helper still works on ${named(s)}; wait for it or stop it first`);
      else if (as === "done" && !asked.has(s.id) && OPEN_STATUSES.includes(s.status) && !putOffByOwner(db, s.id) && !closesWith(db, s, as, by)) {
        const stands = waitsOnOwner(db, s) ? "still waits on the owner; ask him" : `is still open (${s.status}); finish it`;
        found.set(s.id, `${named(s)} under ${taskRef(t.id)} ${stands}, or close it in the same call`);
      }
    }
  }
  const lines = [...found.values()];
  return lines.length > NAMED_MAX ? [...lines.slice(0, NAMED_MAX), `and ${lines.length - NAMED_MAX} more`] : lines;
}

const ANSWERS_EXAMPLE = 'wishes: [{ "n": 1, "state": "done" }, { "n": 2, "state": "dropped", "note": "why" }, { "n": 3, "state": "moved", "to": 12 }]';
const LIST_EXAMPLE = 'wishes: [{ "text": "what he asked", "state": "done" }]';

/** Writes the given answers; they belong to the one request of the owner in the call. */
function answerWishes(db: Database, tasks: readonly Task[], a: Args, by: string, at: number): void {
  if (a.wishes === undefined) return;
  const [request, more] = tasks.filter(isOwnerRequest);
  if (!request || more) throw new CliError("nothing closed: `wishes` answers one request, so close exactly one request of the owner in this call");
  settleWishes(db, request.id, a.wishes, by, at);
  const gone = a.wishes.find((w) => w.state === "moved" && a.ids.includes(w.to!));
  if (gone) throw new CliError(`nothing closed: a wish cannot move to ${taskRef(gone.to!)}, which this call closes`);
}

/** The requests that still owe an answer to a wish, or their list of wishes. */
function unanswered(db: Database, tasks: readonly Task[]): string[] {
  return tasks.filter(isOwnerRequest).flatMap((t) => {
    if (mustList(db, t.id)) return [`${taskRef(t.id)} needs its list of wishes, each with its answer (his words are long or came in several messages), for example ${LIST_EXAMPLE}`];
    const open = openWishes(db, t.id);
    if (!open.length) return [];
    const some = open.slice(0, WISHES_MAX).map((w) => `${w.n} "${w.text.length > TITLE_MAX ? `${w.text.slice(0, TITLE_MAX)}…` : w.text}"`);
    return [`${taskRef(t.id)} has wishes without an answer: ${some.join(", ")}; answer each, for example ${ANSWERS_EXAMPLE}`];
  });
}

/** The history `why` of one close: the reason, and the evidence when given. */
export const closeWhy = (reason: string, evidence: string | null): string => (evidence ? `${reason} (evidence: ${evidence})` : reason);

/** All or nothing: every id is checked first, and one error names each task that can't be closed. */
export function closeTasks(d: { db: Database; host: Pick<TasksHost, "list">; now: () => number }, a: Args): { tasks: Task[] } {
  const m = d.host.list().find((x) => x.id === a?.managerId);
  if (!m) throw new CliError(`no manager ${String(a?.managerId).slice(0, 60)}; only a manager the host runs closes tasks`, 1, "not_found");
  if (!CLOSE_AS.includes(a.as)) throw new CliError(`as must be ${CLOSE_AS.join(" or ")}`);
  if (!Array.isArray(a.ids) || a.ids.length < 1 || a.ids.length > CLOSE_IDS_MAX || !a.ids.every((n) => Number.isSafeInteger(n) && n > 0)) {
    throw new CliError(`ids must be 1 to ${CLOSE_IDS_MAX} task numbers`);
  }
  const reason = cleanText(a.reason, "reason", CLOSE_REASON_MAX, true);
  const evidence = a.evidence === undefined || a.evidence === null || a.evidence === "" ? null : cleanText(a.evidence, "evidence", CLOSE_EVIDENCE_MAX, true);
  if (a.as === "done" && !evidence) throw new CliError("evidence is required to close as done: the merge commit or the check that passed");
  const result = resultOf(a.result);
  const tasks: Task[] = [];
  const problems: string[] = [];
  for (const id of [...new Set(a.ids)]) {
    const t = getTask(d.db, id);
    if (!t) problems.push(`${taskRef(id)} does not exist`);
    else if (t.project !== m.projectKey) problems.push(`${taskRef(id)} belongs to another project`);
    else if (!OPEN_STATUSES.includes(t.status)) problems.push(`${taskRef(id)} is ${t.status} already`);
    else if (holdOf(d.db, id)?.by.startsWith("owner:")) problems.push(`${taskRef(id)} was put off by the owner`);
    else tasks.push(t);
  }
  const by = `manager:${m.id}`;
  const at = d.now();
  const why = closeWhy(reason, evidence);
  d.db.transaction(() => {
    const open = unfinished(d.db, tasks, a.as, by);
    if (problems.length || open.length) {
      const scope = problems.length ? ". A manager closes only open tasks of its own project." : "";
      throw new CliError(`nothing closed: ${[...problems, ...open].join("; ")}${scope}`, 1, "conflict");
    }
    answerWishes(d.db, tasks, a, by, at);
    const owed = a.as === "done" ? unanswered(d.db, tasks) : [];
    if (owed.length) throw new CliError(`nothing closed: ${owed.join("; ")}`, 1, "conflict");
    // Requests first: a step that waited on the owner closes with its request, so its Undo brings it back.
    for (const t of tasks.toSorted((x, y) => Number(x.parentId !== null) - Number(y.parentId !== null))) {
      if (t.parentId !== null && getTask(d.db, t.id)?.status === a.as) continue;
      const step = { status: a.as, why: null, ...(result ? { result } : {}), history: [{ kind: "status" as const, field: "status", old: t.status, new: a.as, why, ref: evidence }] };
      if (!applyStep(d.db, t, step, by, at)) throw new CliError(`nothing closed: ${taskRef(t.id)} changed meanwhile; try again`, 1, "conflict");
    }
  }).immediate();
  return { tasks: tasks.map((t) => getTask(d.db, t.id)!) };
}
