import type { Database } from "bun:sqlite";
import { CliError } from "../cli.error.ts";
import { listTasks } from "../tasks/tasks.store.ts";
import type { HostHandlers } from "./host.socket.ts";
import type { ShellInfo } from "./shells.types.ts";
import type { ShellTracker } from "./workers.shells.ts";

// The host verbs of a manager's background shells: list (with the task each belongs to), the masked output tail, and Stop.
// Stop is the CLI's own `stop_task` for that one task id (the control request the worker stop uses): it ends that
// background process and nothing else, so the manager's session keeps running. Only chat managers have it.

/** The registry as the shell verbs see it. */
export interface ShellsReg {
  list(): { id: string; mode?: string }[];
  shellInfos(id: string): ShellInfo[];
  shellsOf(id: string): ShellTracker | undefined;
  workerControl(id: string): { stopTask(taskId: string): Promise<unknown> };
}

export interface ShellsDeps {
  reg: ShellsReg;
  /** The tasks database; null when the task system is off. */
  db: Database | null;
  log: (line: string) => void;
}

const notFound = (what: string) => new CliError(what, 1, "not_found");

export function shellHandlers(d: ShellsDeps): HostHandlers {
  const manager = (id: unknown): { id: string; mode?: string } => {
    const rec = typeof id === "string" ? d.reg.list().find((m) => m.id === id) : undefined;
    if (!rec) throw notFound(`no manager ${String(id).slice(0, 40)}`);
    return rec;
  };
  const shell = (a: { managerId: string; taskId?: unknown }): { tracker: ShellTracker; taskId: string } => {
    const rec = manager(a.managerId);
    const tracker = d.reg.shellsOf(rec.id);
    if (typeof a.taskId !== "string" || !tracker?.has(a.taskId)) throw notFound(`manager ${rec.id} has no background shell ${String(a.taskId).slice(0, 40)}`);
    return { tracker, taskId: a.taskId };
  };
  /** The manager's task in progress, when it has exactly one: with several the shell's own task is not known, so none is claimed. */
  const taskOf = (managerId: string): ShellInfo["task"] => {
    const open = d.db ? listTasks(d.db, { managerId, status: ["in_progress"], limit: 2 }).items : [];
    const t = open.length === 1 ? open[0] : undefined;
    return t ? { ref: `T-${t.id}`, title: t.title } : undefined;
  };
  return {
    "shells.list": (a) => {
      const rec = manager(a.managerId);
      const shells = d.reg.shellInfos(rec.id);
      const task = shells.length ? taskOf(rec.id) : undefined;
      return task ? shells.map((s) => ({ ...s, task })) : shells;
    },
    "shells.tail": (a) => {
      const { tracker, taskId } = shell(a);
      return tracker.tail(taskId);
    },
    "shells.dismiss": (a) => {
      const { tracker, taskId } = shell(a);
      tracker.dismiss(taskId);
      d.log(`shells: ${a.by ?? "owner"} dismissed shell ${taskId} of manager ${a.managerId}`);
      return { taskId, dismissed: true };
    },
    "shells.stop": async (a) => {
      if (manager(a.managerId).mode === "terminal") throw new CliError(`manager ${a.managerId} is a terminal session; stop its shell there`, 1, "conflict");
      const { taskId } = shell(a);
      await d.reg.workerControl(a.managerId).stopTask(taskId);
      d.log(`shells: ${a.by ?? "owner"} stopped shell ${taskId} of manager ${a.managerId}`);
      return { taskId, stopped: true };
    },
  };
}
