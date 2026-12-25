import type { ParkJob } from "./connection.park.ts";
import type { FailoverDeps } from "./connection.types.ts";

// The resume of one chat the session failover (connection.failover.ts) stopped for a switch: on the same session, the
// spawn picking the current entry, with its last turn once more when that never reached Claude Code, else with a note.

/** The turn a resumed chat gets when its last turn already reached Claude Code. */
export const failoverNote = (from: string, why: ParkJob["why"], to: string) =>
  `[claude-manager] Connection ${from} was ${why}; switched to ${to}. Check your last step, then continue.`;

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** What a resume reads and writes: the uuids each chat's child accepted, and the ones a resend already wrote (never resent again). */
export interface ResumeDeps extends Pick<FailoverDeps, "registry" | "port" | "log"> {
  now: () => number;
  disposed: () => boolean;
  accepted: ReadonlyMap<string, string>;
  resent: Map<string, string>;
  /** Entry ids the chat's next spawn avoids, so the note names the connection it really runs on. */
  avoid: (id: string) => string[];
  /** Back to waiting until `until` (null: the next recheck). */
  park: (job: ParkJob, until: string | null) => void;
}

/** Resumes `job`'s chat unless someone else resumed or stopped it meanwhile; a failure is logged, never thrown. */
export async function resumeJob(d: ResumeDeps, job: ParkJob): Promise<void> {
  const { id } = job;
  try {
    const reg = d.registry;
    const rec = reg.list().find((m) => m.id === id);
    if (d.disposed() || !rec || rec.pid !== null || rec.exit?.reason !== "connection") return;
    const pick = d.port.pick(new Date(d.now()), { avoid: d.avoid(id) });
    if (!pick.entry) return d.park(job, pick.waitUntil); // the target was paused or marked while this waited its turn
    const turn = reg.lastTurnUuid(id);
    if (turn && d.accepted.get(id) !== turn && d.resent.get(id) !== turn) {
      if (await reg.resendTurn(id)) {
        d.resent.set(id, reg.lastTurnUuid(id) ?? "");
        return d.log(`manager ${id}: resent its last turn on the next connection`);
      }
    }
    const to = d.port.pick(new Date(d.now()), { avoid: d.avoid(id) }).entry?.name ?? "the next connection";
    reg.recordExit(id, { exit: rec.exit, note: failoverNote(job.from, job.why, to) });
    await reg.sendNote(id, crypto.randomUUID());
    d.log(`manager ${id}: resumed on connection ${to}`);
  } catch (err) {
    d.log(`manager ${id}: resume after a connection switch failed: ${msg(err)}`);
  }
}
