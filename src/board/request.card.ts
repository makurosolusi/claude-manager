import type { Database } from "bun:sqlite";
import { newestProof } from "../proofs/proofs.store.ts";
import { getTask, runsOf, subtasksOf } from "../tasks/tasks.store.ts";
import { isOpen } from "../tasks/tasks.types.ts";
import { helper, plain } from "./journey.build.ts";
import { CARDS_MAX, type CardRun, type RequestCard } from "./request.card.types.ts";
import { OWNER_REQUEST, rowsOf, type ChatOf } from "./requests.host.ts";

// The live cards of one chat (docs/plans/live-card.md): the same row as "Your requests", plus who is on it and the newest proof.

/** Open runs a card names; `running` counts the rest. */
const RUNS_SHOWN = 3;

/** Cards of the requests he wrote about last in this chat, the latest first. Backfilled messages claim nothing. */
export function buildCards(db: Database, managerId: string, chatOf: ChatOf, now: number): RequestCard[] {
  const said = db.query<{ id: number; uuid: string; at: number }, [string]>(`SELECT task_id AS id, msg_uuid AS uuid, at FROM task_inbox
    WHERE manager_id = ? AND channel <> 'backfill' AND state IN ('filed','merged') AND task_id IN (SELECT id FROM tasks WHERE ${OWNER_REQUEST}) ORDER BY at, id`).all(managerId);
  const inChat = new Map<number, { anchor: string; last: number }>();
  for (const m of said) inChat.set(m.id, { anchor: inChat.get(m.id)?.anchor ?? m.uuid, last: m.at });
  const picked = [...inChat].sort(([, a], [, b]) => b.last - a.last).slice(0, CARDS_MAX);
  if (!picked.length) return [];
  // "Your requests" dates a request by his messages on it from every chat, not only this one.
  const times = new Map(db.query<{ id: number; first: number; last: number }, [string]>(`SELECT task_id AS id, MIN(at) AS first, MAX(at) AS last FROM task_inbox
    WHERE task_id IN (SELECT value FROM json_each(?)) AND state IN ('filed','merged') GROUP BY task_id`).all(JSON.stringify(picked.map(([id]) => id))).map((r) => [r.id, r]));
  const row = rowsOf(db, chatOf, now);
  return picked.map(([id, { anchor }]) => {
    const request = getTask(db, id)!;
    const { first, last } = times.get(id)!;
    const family = [request, ...subtasksOf(db, id)];
    // Nobody is on a closed request, whatever a run that never ended says.
    const open = (isOpen(request.status) ? family : [])
      .flatMap((t) => runsOf(db, t.id).filter((r) => r.endedAt === null).map((r): CardRun => ({ who: helper(r.role), step: plain(t.title), since: r.startedAt })))
      .sort((a, b) => a.since - b.since);
    const proof = newestProof(db, family.map((t) => t.id));
    return { row: row({ kind: "task", id, at: first, said: last, project: request.project }), anchor, runs: open.slice(0, RUNS_SHOWN), running: open.length, ...(proof ? { proof } : {}) };
  });
}
