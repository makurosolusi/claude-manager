import type { Database } from "bun:sqlite";
import { loadSnapshot } from "../commands/hook.snapshot.blocks.ts";
import { openNodesDb } from "../nodes/nodes.db.ts";
import { appendReport } from "../nodes/nodes.outbox.ts";
import { isUnattended, readRole } from "../nodes/nodes.role.ts";
import { asleepAt } from "../policy/policy.sleep.ts";
import { HOST_FILER } from "../tasks/tasks.autofile.ts";
import { OPEN_STATUSES } from "../tasks/tasks.types.ts";
import type { TurnError } from "./connection.types.ts";
import type { ManagerRecord } from "./host.types.ts";
import { realOr } from "./host.sleep.ts";
import type { ManagerRegistry } from "./manager.registry.ts";
import { SuspendWatch } from "./suspend.watch.ts";

// A manager suspended mid-work by something other than its owner (a budget halt, a send-now, a host rule): the words for
// the note, the error and the alert, the node report, and whether anybody sits at this machine. Wired in crash.resume.ts
// (at the exit) and suspend.watch.ts (while it stays suspended).

type Exit = NonNullable<ManagerRecord["exit"]>;

/** What cut the turn, in plain words: the host rule, or a person (the owner). */
export function cutRule(exit: Pick<Exit, "reason" | "cut">): string {
  if (exit.cut?.by === "owner") return "the owner (a person)";
  if (exit.cut?.rule) return exit.cut.rule;
  switch (exit.cut?.by ?? exit.reason) {
    case "budget": return "the budget guard";
    case "send-now": return `a new message sent with "now"`;
    case "restart": return "a restart of the session";
    case "connection": return "the connection failover (every Claude connection rate-limited or rejected)";
    default: return "the host";
  }
}

/**
 * The host note the manager reads on its next turn. Claude Code itself writes "[Request interrupted by user ...]" and
 * "The user doesn't want to proceed" for any interrupt; this names what really did it. After a send-now the owner's
 * queued message is the new instruction, so the note points there instead of back to the old task.
 */
export const cutNote = (exit: Pick<Exit, "reason" | "cut">): string =>
  `[claude-manager] No person rejected this. ${upper(cutRule(exit))} stopped your turn mid-work. The "interrupted by user" and ` +
  `"the user doesn't want to proceed" lines come from that interrupt, not from a person. Check the state of your last step, then ` +
  (exit.cut?.by === "send-now" ? "follow the owner's new message sent with this interrupt, not the task you were on." : "continue the task you were on.");

const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** `lastError` of such a manager: the `nodes status` and dashboard line. */
export const cutError = (exit: Pick<Exit, "reason" | "cut" | "at">): TurnError =>
  ({ class: "interrupted", message: `suspended mid-work by ${cutRule(exit)}; no person rejected it`, at: exit.at });

/** One line for the owner alert and the node report; a name or the short id, never prompt or tool text. */
export const cutTitle = (rec: Pick<ManagerRecord, "id" | "name">, what: string): string => `Manager ${rec.name ?? rec.id.slice(0, 8)} ${what}`;

/** On a node only: files an `alert` report for its principal. False off a node. */
export function reportOnNode(title: string, body: string, managerId: string): boolean {
  if (!readRole()) return false;
  const db = openNodesDb();
  try {
    appendReport(db, { kind: "alert", title, body, managerId });
    return true;
  } finally {
    db.close();
  }
}

/** True when nobody sits at this machine for `cwd`: an unattended node, or the owner's sleep mode covering it. */
export function nobodyAt(cwd: string, log: (line: string) => void, now = new Date()): boolean {
  if (isUnattended()) return true;
  const snap = loadSnapshot();
  return !!snap?.sleep && asleepAt(snap, now, [realOr(cwd, log)]);
}

/**
 * A turn failure nothing explains (class unknown), on a machine nobody sits at: one node report for the principal until
 * a turn ends well, like `alertCut` (failures logged). `rec` is the record before `error` is noted; a filed report marks
 * `error.alerted`, which `noteTurn` carries to the next failures.
 */
export function reportUnknownTurn(rec: ManagerRecord, error: TurnError, d: { unattended?: (rec: ManagerRecord) => boolean; report?: typeof reportOnNode; log: (line: string) => void }): void {
  try {
    if (error.class !== "unknown" || (rec.lastTurnOk === false && rec.lastError?.alerted)) return;
    if (!(d.unattended ?? ((m) => nobodyAt(m.cwd, d.log)))(rec)) return;
    if ((d.report ?? reportOnNode)(cutTitle(rec, "had a turn fail for an unknown reason"), `${error.at}: ${error.message}\n\n${error.raw ?? ""}`, rec.id)) error.alerted = true;
  } catch (err) {
    d.log(`manager ${rec.id}: reporting the unknown turn failure to the principal failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

export interface StillSuspendedDeps {
  /** The OS / notifyCommand notification (kind `suspended`). */
  notify: (managerId: string) => void;
  /** Marks the record (`exit.stillOpen`): its status event carries the alert to Telegram, as the suspend alert's does. */
  mark: (rec: ManagerRecord, openTasks: number) => void;
  log: (line: string) => void;
  report?: typeof reportOnNode;
}

/** The watchdog's alert for a manager still suspended with open tasks: the owner notification, Telegram and the node report (failures logged). */
export function alertStillSuspended(rec: ManagerRecord, openTasks: number, d: StillSuspendedDeps): void {
  const title = cutTitle(rec, `still suspended with ${openTasks} open task${openTasks === 1 ? "" : "s"}`);
  d.log(`manager ${rec.id}: ${title} (since ${rec.exit?.at ?? "?"}, ${rec.exit?.reason ?? "?"})`);
  d.notify(rec.id);
  d.mark(rec, openTasks);
  try {
    (d.report ?? reportOnNode)(title, `suspended since ${rec.exit?.at ?? "?"} (${rec.exit ? cutRule(rec.exit) : "unknown"})`, rec.id);
  } catch (err) {
    d.log(`manager ${rec.id}: reporting the suspend to the principal failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** The host's watch for managers left suspended with open tasks (open tasks from tasks.db; none without it). */
export function hostSuspendWatch(d: { reg: Pick<ManagerRegistry, "list" | "recordExit">; db: Database | null; notify: (managerId: string) => void; log: (line: string) => void }): SuspendWatch {
  const mark = (rec: ManagerRecord, n: number) => void (rec.exit && d.reg.recordExit(rec.id, { exit: { ...rec.exit, stillOpen: n } }));
  return new SuspendWatch({ list: () => d.reg.list(), openTasks: (id) => (d.db ? openTaskCount(d.db, id) : 0), alert: (rec, n) => alertStillSuspended(rec, n, { notify: d.notify, mark, log: d.log }) });
}

/** Open tasks (backlog to blocked) assigned to `managerId` in tasks.db, without the backlog the host filed by itself. */
export const openTaskCount = (db: Database, managerId: string): number =>
  db.query<{ n: number }, [string]>(`SELECT COUNT(*) AS n FROM tasks t WHERE manager_id = ? AND status IN (${OPEN_STATUSES.map((s) => `'${s}'`).join(",")})
    AND NOT (status = 'backlog' AND EXISTS (SELECT 1 FROM task_inbox i WHERE i.task_id = t.id AND i.state = 'filed' AND i.filed_by = '${HOST_FILER}'))`).get(managerId)?.n ?? 0;
