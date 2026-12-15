import { hostCall, HostDownError } from "../host/host.client.ts";
import type { BoardSummary } from "../board/board.types.ts";
import type { ManagerRecord, TurnError } from "../host/host.types.ts";
import type { TaskDigest } from "../tasks/tasks.types.ts";

// The managers part of `nodes status`: how each manager's last turn ended, so the laptop sees an auth failure (or any
// failed turn) on a node instead of a quiet "waiting".

/** How long `nodes status` waits for the host's manager list. */
export const MANAGERS_LIST_MS = 1500;

/**
 * `board` = the Work board summary the host's `list` carries; absent when the host could not build one. `suspendedSince`
 * = when a suspended manager stopped (ISO); absent unless it is suspended.
 */
export interface NodeManagerTurn { id: string; name: string | null; status: ManagerRecord["status"]; lastTurnOk: boolean | null; lastError: TurnError | null; board?: BoardSummary; suspendedSince?: string }

/** Each manager's status and last turn result, from the records the host lists. */
export const managerTurns = (managers: (ManagerRecord & { board?: BoardSummary })[]): NodeManagerTurn[] =>
  managers.map((m) => ({
    // Class, words, time and retry only: the raw Details (stderr, paths) stay on this machine.
    id: m.id, name: m.name ?? null, status: m.status, lastTurnOk: m.lastTurnOk ?? null,
    lastError: m.lastError ? { class: m.lastError.class, message: m.lastError.message, at: m.lastError.at, retry: m.lastError.retry ?? null } : null,
    ...(m.board ? { board: m.board } : {}), ...(m.suspendedSince ? { suspendedSince: m.suspendedSince } : {}),
  }));

/** The host's managers as `managerTurns`; null when the host is not running or did not answer in time. */
export async function nodeManagers(list: () => Promise<(ManagerRecord & { board?: BoardSummary })[]> = async () => (await hostCall<{ managers: (ManagerRecord & { board?: BoardSummary })[] }>({ verb: "list", args: {} }, { timeoutMs: MANAGERS_LIST_MS })).managers): Promise<NodeManagerTurn[] | null> {
  try {
    return managerTurns(await list());
  } catch (err) {
    if (err instanceof HostDownError) return null; // the status line already says the host is stopped
    process.stderr.write(`nodes status: manager list unavailable: ${err instanceof Error ? err.message : String(err)}\n`);
    return null;
  }
}

/** The text line: how many managers, and the failed ones with their error class. */
export function managersLine(turns: NodeManagerTurn[] | null): string {
  if (turns === null) return "Managers: unknown (host not answering)";
  const failed = turns.filter((t) => t.lastTurnOk === false && t.lastError);
  const since = (t: NodeManagerTurn) => (t.suspendedSince ? `, suspended since ${t.suspendedSince}` : "");
  return `Managers: ${turns.length}${failed.length ? ` · last turn failed: ${failed.map((t) => `${t.name ?? t.id.slice(0, 8)} (${t.lastError!.class}${since(t)})`).join(", ")}` : ""}`;
}

/** The host's open tasks (`tasks.digest`, open only, at most DIGEST_OPEN_MAX); null when the host is stopped, silent or too old to know the verb. */
export async function nodeTasks(digest: () => Promise<TaskDigest> = () => hostCall<TaskDigest>({ verb: "tasks.digest", args: {} }, { timeoutMs: MANAGERS_LIST_MS })): Promise<TaskDigest | null> {
  try {
    return await digest();
  } catch (err) {
    if (err instanceof HostDownError) return null;
    process.stderr.write(`nodes status: task digest unavailable: ${err instanceof Error ? err.message : String(err)}\n`);
    return null;
  }
}
