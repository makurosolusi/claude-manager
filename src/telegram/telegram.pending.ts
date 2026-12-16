import type { ManagerRecord } from "../host/manager.record.ts";
import type { TelegramStore } from "./telegram.contracts.ts";
import { answerAfter } from "./telegram.pending.transcript.ts";
import { turnReply, type TelegramRelay } from "./telegram.relay.ts";

// Pending owner messages survive a host restart (owner bug 2026-12-16: an answer written just before the host was killed
// was never sent, because the relay's tracks lived only in memory). Each tracked message is kept in telegram.db (`tg_state`
// `pendingReplies`) until its answer is sent or it is dropped. At host start `recoverPending` sends an answer the manager
// already wrote, asks once more when there is none and the manager is idle, or keeps following a manager still at work.
// Messages already built are durable in the outbox (tg_outbox), so only the wait for the answer needed persisting.

/** A message pending longer than this at host start is dropped: the owner has long stopped waiting. */
export const PENDING_MAX_AGE_MS = 2 * 60 * 60_000;

/** A tracked owner message as stored. `uuid` is the message the manager is answering now (it changes at the re-ask). */
export interface PendingRecord { key: string; uuid: string; managerId: string; question: string; since: number; asked: boolean }

export interface PendingStore {
  save(rec: PendingRecord): void;
  remove(key: string): void;
  /** Every stored record; a stored value that cannot be read is logged and treated as empty. */
  load(): PendingRecord[];
}

/** The pending records in `store`, as one JSON map by key. */
export function createPending(store: Pick<TelegramStore, "get" | "set">, log: (line: string) => void): PendingStore {
  const read = (): Record<string, PendingRecord> => {
    const raw = store.get("pendingReplies");
    if (!raw) return {};
    try {
      return JSON.parse(raw) as Record<string, PendingRecord>;
    } catch (err) {
      log(`telegram: pending replies unreadable, starting empty: ${err instanceof Error ? err.message : String(err)}`);
      return {};
    }
  };
  const write = (all: Record<string, PendingRecord>) => store.set("pendingReplies", Object.keys(all).length ? JSON.stringify(all) : null);
  return {
    save: (rec) => write({ ...read(), [rec.key]: rec }),
    remove(key) {
      const { [key]: _gone, ...rest } = read();
      write(rest);
    },
    load: () => Object.values(read()),
  };
}

export interface RecoverDeps {
  pending: PendingStore;
  relay: Pick<TelegramRelay, "pending" | "restore" | "reask" | "late">;
  managers: () => Pick<ManagerRecord, "id" | "status" | "transcriptPath">[];
  now: () => number;
  log: (line: string) => void;
}

const BUSY = new Set(["working", "starting"]);

/** Settles each stored pending message after a host start; one that fails is logged and the rest still run. */
export async function recoverPending(d: RecoverDeps): Promise<void> {
  for (const rec of d.pending.load()) {
    try {
      // A message tracked since this host started is live, not left over (recovery runs once the channel is ready).
      if (d.relay.pending().some((p) => p.key === rec.key)) continue;
      const m = d.managers().find((x) => x.id === rec.managerId);
      if (!m || d.now() - rec.since > PENDING_MAX_AGE_MS) {
        d.pending.remove(rec.key);
        continue;
      }
      const msgs = m.transcriptPath ? await answerAfter(m.transcriptPath, rec.uuid) : null;
      const answer = msgs ? turnReply(msgs) : "";
      const busy = BUSY.has(m.status);
      if (answer && !busy) {
        d.pending.remove(rec.key); // marked sent before it goes out: a second restart never sends it again
        d.relay.late(rec.managerId, answer, rec.question);
        continue;
      }
      d.relay.restore(rec);
      if (!answer && !busy) d.relay.reask(rec.key);
    } catch (err) {
      d.log(`telegram: pending reply ${rec.key.slice(0, 8)} not recovered: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}
