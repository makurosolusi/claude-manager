import type { Database } from "bun:sqlite";
import { splitMarks, withoutMarks } from "../attachments/picture.marks.ts";
import { shortName } from "../tasks/tasks.inbox.ts";
import { OPEN_STATUSES, workerKeyOf } from "../tasks/tasks.types.ts";
import type { Topic } from "./board.types.ts";
import { plain } from "./journey.build.ts";

/** The newest requests of a manager the board names, closed ones included: older notes in the chat still point at them. */
export const TOPICS_MAX = 50;
/** The most it names in all: older requests that are still open fill what the newest ones leave. */
export const TOPICS_LIMIT = 100;

/** Words a cut name may not end on: they promise more than the name says. */
const CONNECTING = new Set("dengan untuk dan di ke dari yang atau pada with for and to of in the or a an".split(" "));

/** The automatic short name, without the connecting words the cut left at its end. */
function autoName(title: string): string {
  const full = plain(title);
  const short = shortName(full);
  if (short === full) return short;
  const parts = short.replace(/…$/, "").split(" ");
  while (parts.length > 1 && CONNECTING.has(parts.at(-1)!.toLowerCase())) parts.pop();
  return parts.join(" ");
}

/** A first word in small letters only: no address, file name or name such as "iPhone". */
const SMALL_WORD = /^[\p{Ll}-]+(?=[,.:;!?]*(?:\s|$))/u;
/** `title` of a `raw` one that began with a picture's mark: what stood behind the mark now begins the line, so with a capital. */
const afterMark = (raw: string, title: string): string =>
  splitMarks(raw.trimStart(), () => true)[0]!.n && SMALL_WORD.test(title) ? title[0]!.toUpperCase() + title.slice(1) : title;

interface Row { id: number; title: string; label: string | null; n: number; at: number; closed: number | null; steps: string; runs: string }

const OPEN = OPEN_STATUSES.map((s) => `'${s}'`).join();

/**
 * The topics of one manager's owner requests, newest first, in one read. A colour follows the request's place among all of this
 * manager's requests, so it stays the same while more come in.
 */
export function buildTopics(db: Database, managerId: string): Topic[] {
  return db.query<Row, [string, string]>(`SELECT q.id, q.title, q.label, q.n, q.at, q.closed,
      (SELECT json_group_array(s.id) FROM tasks s WHERE s.parent_id = q.id) AS steps,
      (SELECT json_group_array(r.run_key) FROM task_runs r WHERE r.task_id IN (SELECT q.id UNION ALL SELECT s.id FROM tasks s WHERE s.parent_id = q.id)
        AND r.manager_id = ? AND r.ended_at IS NULL) AS runs
    FROM (SELECT id, title, label, status, created_at AS at, CASE WHEN status NOT IN (${OPEN}) THEN COALESCE(done_at, updated_at) END AS closed,
        ROW_NUMBER() OVER (ORDER BY id) - 1 AS n, ROW_NUMBER() OVER (ORDER BY id DESC) AS age FROM tasks
      WHERE manager_id = ? AND kind = 'request' AND source = 'owner') q
    WHERE q.age <= ${TOPICS_MAX} OR q.status IN (${OPEN})
    ORDER BY q.id DESC LIMIT ${TOPICS_LIMIT}`)
    .all(managerId, managerId)
    .map((r) => {
      // A picture's mark says nothing here; a title of marks alone still names the request.
      const title = afterMark(r.title, plain(withoutMarks(r.title)));
      const name = r.label ?? autoName(title || r.title);
      return { id: r.id, name, ...(title && title !== name ? { title } : {}), from: r.at, ...(r.closed === null ? {} : { to: r.closed }), hue: (r.n % 4) as Topic["hue"], steps: JSON.parse(r.steps) as number[], runs: (JSON.parse(r.runs) as string[]).map(workerKeyOf) };
    });
}
