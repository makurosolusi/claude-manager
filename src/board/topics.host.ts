import type { Database } from "bun:sqlite";
import { shortName } from "../tasks/tasks.inbox.ts";
import type { Topic } from "./board.types.ts";
import { plain } from "./journey.build.ts";

/** The newest requests of a manager the board names, closed ones included: older notes in the chat still point at them. */
export const TOPICS_MAX = 50;

interface Row { id: number; title: string; label: string | null; n: number; steps: string; runs: string }

/**
 * The topics of one manager's owner requests, newest first, in one read. A colour follows the request's place among all of this
 * manager's requests, so it stays the same while more come in.
 */
export function buildTopics(db: Database, managerId: string): Topic[] {
  return db.query<Row, [string, string]>(`SELECT q.id, q.title, q.label, q.n,
      (SELECT json_group_array(s.id) FROM tasks s WHERE s.parent_id = q.id) AS steps,
      (SELECT json_group_array(r.run_key) FROM task_runs r WHERE r.task_id IN (SELECT q.id UNION ALL SELECT s.id FROM tasks s WHERE s.parent_id = q.id)
        AND r.manager_id = ? AND r.ended_at IS NULL) AS runs
    FROM (SELECT id, title, label, ROW_NUMBER() OVER (ORDER BY id) - 1 AS n FROM tasks
      WHERE manager_id = ? AND kind = 'request' AND source = 'owner' ORDER BY id DESC LIMIT ${TOPICS_MAX}) q
    ORDER BY q.id DESC`)
    .all(managerId, managerId)
    .map((r) => ({ id: r.id, name: r.label ?? shortName(plain(r.title)), hue: (r.n % 4) as Topic["hue"], steps: JSON.parse(r.steps) as number[], runs: JSON.parse(r.runs) as string[] }));
}
