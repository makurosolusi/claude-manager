import type { ShellInfo } from "../../host/shells.types.ts";
import type { WireEvent } from "./managers.model.ts";
import { stripTaskId } from "./task.title.ts";
import { words } from "../../lang/lang.ts";

// Background commands of a chat (a full `bun test` started with run_in_background): the host's `task` events name them, so the chat can say
// what is running instead of showing a spinner with no reason. Pure; the session view keeps the list.

/** A background command that is still running. `since` is the host's clock time of its start (ms, the event's `at`), null from a host that stamps none. */
export interface ShellRun { taskId: string; label: string; since: number | null }

/** Longest command text shown in the strip, in characters. */
export const SHELL_LABEL_MAX = 60;

/** "running bun test" from the task's description (a command or the call's own description); no text is plain "running a command". */
export function shellLabel(description: string | undefined): string {
  const text = stripTaskId(description ?? "").replace(/\s+/g, " ").trim();
  const cut = text.length > SHELL_LABEL_MAX ? `${text.slice(0, SHELL_LABEL_MAX - 1)}…` : text;
  return cut ? SAY().running(cut) : SAY().some;
}
const SAY = words(
  { running: (what: string) => `running ${what}`, some: "running a command" },
  { running: (what) => `menjalankan ${what}`, some: "menjalankan perintah" },
);

/** One `task` event applied: a started shell joins, an ended one leaves; Agent tasks (no `kind`, or `local_agent`) are never shells. */
export function reduceShells(list: readonly ShellRun[], ev: WireEvent): readonly ShellRun[] {
  if (ev.type !== "task") return list;
  if (ev.status) return list.some((s) => s.taskId === ev.taskId) ? list.filter((s) => s.taskId !== ev.taskId) : list;
  if (ev.phase !== "started" || !ev.kind || ev.kind === "local_agent" || list.some((s) => s.taskId === ev.taskId)) return list;
  return [...list, { taskId: ev.taskId, label: shellLabel(ev.description), since: ev.at ?? null }];
}

/** How long the host may take to list a shell the chat just saw start (the list is polled every few seconds). */
export const SHELL_LISTING_GRACE_MS = 30_000;

/**
 * The host is the truth about which shells run: a shell it lists as ended, or no longer lists (finished, aged out or dismissed),
 * is not running, however long the chat's own events say so. The ended ones come back as rows to show, newest end first.
 * A helper's shell has no `task` event in the chat, so the host's list is all that names it: its running ones are added, by start.
 */
export function reconcileShells(shells: readonly ShellRun[], infos: readonly ShellInfo[], now: number): { running: readonly ShellRun[]; ended: readonly ShellInfo[] } {
  const known = new Map(infos.map((i) => [i.taskId, i]));
  const running = shells.filter((s) => {
    const info = known.get(s.taskId);
    return info ? info.endedAt === undefined : s.since === null || now - s.since < SHELL_LISTING_GRACE_MS;
  });
  const held = new Set(shells.map((s) => s.taskId));
  const helpers = infos
    .filter((i) => i.startedBy === "worker" && i.endedAt === undefined && !held.has(i.taskId))
    .map((i): ShellRun => ({ taskId: i.taskId, label: shellLabel(i.why ?? i.cmd), since: i.startedAt }));
  const all = helpers.length ? [...running, ...helpers].sort((a, b) => (a.since ?? 0) - (b.since ?? 0)) : running;
  return { running: all, ended: infos.filter((i) => i.endedAt !== undefined).sort((a, b) => b.endedAt! - a.endedAt!) };
}

/** A shell whose end event was never seen (the ring dropped it) stops counting after this long. */
export const SHELL_STALE_MS = 6 * 3_600_000;
/** The shells to show at `now`: the ones not stale. */
export const liveShells = (list: readonly ShellRun[], now: number): readonly ShellRun[] => list.filter((s) => s.since === null || now - s.since < SHELL_STALE_MS);
