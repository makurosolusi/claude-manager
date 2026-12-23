import { readForgotten } from "../host/host.forgotten.ts";
import { loadState } from "../host/host.state.ts";
import type { ManagerRecord } from "../host/host.types.ts";

// Whose spending counts: the one source for the budget, "Since you left" and the morning summary. A session counts while a manager runs
// it, and what it spent until then still counts after the manager let go of it (archived, deleted, or on another session since a
// `/clear`). From that moment on it is the owner's own again, like every session no manager ever had: those never count.

/** One Claude session of a manager. */
export interface SpendSession {
  id: string;
  /** The listed manager it belongs to; unset when that chat is gone. */
  manager?: string;
  /** ISO: only what it spent up to here counts; unset while the manager runs it. */
  until?: string;
}

type Runs = Pick<ManagerRecord, "id" | "sessionId" | "pastSessions">;

/** Every session a manager on this computer has or had (works with the host down). */
export function managerSessions(managers: readonly Runs[] = loadState().managers, forgotten: Readonly<Record<string, string>> = readForgotten()): SpendSession[] {
  const out = new Map<string, SpendSession>();
  const add = (s: SpendSession) => { if (!out.has(s.id)) out.set(s.id, s); };
  for (const m of managers) {
    add({ id: m.id, manager: m.id });
    if (m.sessionId) add({ id: m.sessionId, manager: m.id });
  }
  for (const m of managers) for (const [id, until] of Object.entries(m.pastSessions ?? {})) add({ id, manager: m.id, until });
  for (const [id, until] of Object.entries(forgotten)) add({ id, until });
  return [...out.values()];
}
