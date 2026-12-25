import type { PeerInject } from "../nodes/nodes.wake.ts";
import { centralOf } from "./central.rules.ts";
import type { ManagerRecord } from "./manager.record.ts";

// How a peer message (a node report or a laptop reply, see nodes.wake.ts) reaches a manager's chat. An idle manager, or one
// the idle reaper suspended, gets it as a turn now; a busy one gets it as a note on its next turn, so a running turn is never
// cut. A budget-paused one gets nothing ("held"): the wake stays queued until the pause ends.

/** What the injector needs from the registry. */
export interface PeerRegistry {
  list(): ManagerRecord[];
  managerIdle(id: string): boolean;
  send(id: string, text: string, uuid: string): Promise<void>;
  workerControl(id: string): { note(text: string): Promise<void> };
}

/**
 * The chat that goes on for `id`: `continuedIn` followed to the last record that still exists, a loop cut short. `id` itself when it
 * was never handed over or is unknown. For wakes from elsewhere only: a message that names a chat on this machine still reaches it.
 */
export function goesOnAs(list: ManagerRecord[], id: string): string {
  const byId = new Map(list.map((m) => [m.id, m]));
  const seen = new Set([id]);
  let at = id;
  for (let next = byId.get(at)?.continuedIn; next && byId.has(next) && !seen.has(next); next = byId.get(at)?.continuedIn) seen.add((at = next));
  return at;
}

/** The injector for nodes.wake.ts: "turn" sent now, "note" queued for the next turn, "held" paused, "missing" no such manager. */
export function peerInjector(reg: PeerRegistry, paused: (id: string) => boolean): PeerInject {
  return async (managerId, text) => {
    const rec = reg.list().find((m) => m.id === managerId);
    if (!rec) return "missing";
    // Not even a note: the registry sends a note at once to an idle chat, which would spend the budget the owner paused.
    if (paused(managerId)) return "held";
    if (rec.status === "suspended" || reg.managerIdle(managerId)) {
      await reg.send(managerId, text, crypto.randomUUID());
      return "turn";
    }
    await reg.workerControl(managerId).note(text);
    return "note";
  };
}

/** The manager a peer wakes when its thread has none: Central when one exists, else the most recently active attended chat manager (no Telegram pin). */
export function defaultPeerTarget(list: ManagerRecord[]): string | null {
  const central = centralOf(list);
  if (central) return central.id;
  const at = (m: ManagerRecord) => Date.parse(m.lastEventAt ?? m.createdAt) || 0;
  return list.filter((m) => m.mode === "chat" && !m.unattended).sort((a, b) => at(b) - at(a))[0]?.id ?? null;
}
