// His messages that an order may still stand in (T-2812): the newest ones (owner.words.ts), and those of requests that are still open.
// A file of its own, so that reading his newest words loads no database.
import { Database } from "bun:sqlite";
import { join } from "node:path";
import { redactSecrets } from "../policy/secret.redact.ts";
import { tasksDir } from "../tasks/tasks.db.ts";
import { INBOX_TEXT_MAX, OPEN_STATUSES } from "../tasks/tasks.types.ts";
import { PAST_MS } from "./owner.steps.ts";
import { ownerSaid } from "./owner.words.ts";

/** The newest of both together. */
const KEEP = 24;
/** The dashboard waits for this read. */
const DB_WAIT_MS = 50;
/** A message noted before notes held its id is known by its beginning and its time. */
const SAME_MS = 60_000, SAME_CHARS = 200;

interface Row { uuid: string; text: string; at: number }

/** Only what he wrote himself (`web`, `telegram`), oldest first. The host is the only writer of tasks.db. */
function ofOpenRequests(managerId: string, now: number): Row[] {
  const db = new Database(join(tasksDir(), "tasks.db"), { readonly: true, strict: true });
  try {
    db.run(`PRAGMA busy_timeout = ${DB_WAIT_MS}`);
    return db.query<Row, [string, number]>(`SELECT i.msg_uuid AS uuid, i.text, i.at FROM task_inbox i JOIN tasks t ON t.id = i.task_id
      WHERE i.manager_id = ? AND i.at > ? AND i.channel IN ('web', 'telegram') AND i.text NOT LIKE '[claude-manager]%'
        AND t.status IN (${OPEN_STATUSES.map((s) => `'${s}'`).join(",")}) ORDER BY i.at DESC, i.id DESC LIMIT ${KEEP}`).all(managerId, now - PAST_MS).reverse();
  } finally {
    db.close();
  }
}

/** The database could not be read last time: that is said once, not at every step. */
let told = false;

/**
 * What he said to `managerId`, oldest first: `ownerSaid`, and his messages of the last 7 days whose request is not done or cancelled.
 * Only for the question whether he ordered a step himself (desktop.asked.ts). Throws when his newest words cannot be read.
 */
export function standingWords(managerId: string, now = Date.now()): { text: string; at: number }[] {
  const newest = ownerSaid(managerId, now);
  let rows: Row[];
  try {
    rows = ofOpenRequests(managerId, now);
    told = false;
  } catch (err) {
    if (!told) console.error(`his messages of open requests to ${managerId} left out: reading tasks.db failed: ${(err as Error).message}`);
    told = true;
    return newest;
  }
  // One that the inbox cut is left out: a "don't" may stand at its missing end.
  const older = rows.filter((r) => r.text.length < INBOX_TEXT_MAX).map((r) => ({ ...r, text: redactSecrets(r.text) }))
    .filter((r) => !newest.some((s) => (s.message ? s.message === r.uuid : Math.abs(s.at - r.at) < SAME_MS && s.text.trim().startsWith(r.text.slice(0, SAME_CHARS)))));
  return [...older, ...newest].sort((a, b) => a.at - b.at).slice(-KEEP).map(({ text, at }) => ({ text, at }));
}
