import type { WireEvent } from "./managers.model.ts";

// Background commands of a chat (a full `bun test` started with run_in_background): the host's `task` events name them, so the chat can say
// what is running instead of showing a spinner with no reason. Pure; the session view keeps the list.

/** A background command that is still running. `since` is the host's clock time of its start (ms, the event's `at`), null from a host that stamps none. */
export interface ShellRun { taskId: string; label: string; since: number | null }

/** Longest command text shown in the strip, in characters. */
export const SHELL_LABEL_MAX = 60;

/** "running bun test" from the task's description (a command or the call's own description); no text is plain "running a command". */
export function shellLabel(description: string | undefined): string {
  const text = (description ?? "").replace(/\s+/g, " ").trim();
  const cut = text.length > SHELL_LABEL_MAX ? `${text.slice(0, SHELL_LABEL_MAX - 1)}…` : text;
  return cut ? `running ${cut}` : "running a command";
}

/** One `task` event applied: a started shell joins, an ended one leaves; Agent tasks (no `kind`, or `local_agent`) are never shells. */
export function reduceShells(list: readonly ShellRun[], ev: WireEvent): readonly ShellRun[] {
  if (ev.type !== "task") return list;
  if (ev.status) return list.some((s) => s.taskId === ev.taskId) ? list.filter((s) => s.taskId !== ev.taskId) : list;
  if (ev.phase !== "started" || !ev.kind || ev.kind === "local_agent" || list.some((s) => s.taskId === ev.taskId)) return list;
  return [...list, { taskId: ev.taskId, label: shellLabel(ev.description), since: ev.at ?? null }];
}

/** A shell whose end event was never seen (the ring dropped it) stops counting after this long. */
export const SHELL_STALE_MS = 6 * 3_600_000;
/** The shells to show at `now`: the ones not stale. */
export const liveShells = (list: readonly ShellRun[], now: number): readonly ShellRun[] => list.filter((s) => s.since === null || now - s.since < SHELL_STALE_MS);
