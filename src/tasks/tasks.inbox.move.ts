import type { Database } from "bun:sqlite";
import type { InboxItem } from "./tasks.types.ts";

// T-854 Central: the owner's captured words move with a routed request. Central's `central.delegate` hands its open inbox rows to
// the project manager it routes them to, so the request stays traceable to the owner's own message.

const COLS = `id, manager_id AS managerId, project, cwd, channel, msg_uuid AS msgUuid, text, at, state, task_id AS taskId,
  nudged_at AS nudgedAt, filed_at AS filedAt, filed_by AS filedBy`;

/** Moves the open rows of `ids` owned by `fromManagerId` to `to` in one UPDATE; other ids are left alone. Returns the moved rows, oldest first. */
export function moveInbox(db: Database, ids: readonly number[], fromManagerId: string, to: { managerId: string; project: string; cwd: string }): InboxItem[] {
  const wanted = [...new Set(ids.filter((n) => Number.isInteger(n) && n > 0))];
  if (!wanted.length) return [];
  const rows = db.query<InboxItem, (string | number)[]>(`UPDATE task_inbox SET manager_id = ?, project = ?, cwd = ?
    WHERE state = 'open' AND manager_id = ? AND id IN (${wanted.map(() => "?").join(",")}) RETURNING ${COLS}`)
    .all(to.managerId, to.project, to.cwd, fromManagerId, ...wanted);
  return rows.sort((a, b) => a.at - b.at || a.id - b.id);
}
