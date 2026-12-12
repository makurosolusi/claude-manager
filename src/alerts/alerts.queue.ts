import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assertTestWriteSafe } from "../app.paths.ts";
import { beatDir } from "../policy/heartbeat.ts";
import { ALERT_DRAIN_CHARS, ALERT_DRAIN_MAX, ALERT_TEXT_MAX, type Alert } from "../verify/verify.types.ts";

// One-line alerts for a manager (verification labels, watchdog lines), queued in `heartbeat/<key>/_alerts.jsonl` and
// delivered by the hooks. Sync and sqlite-free (hook path). The cursor is a byte offset, like events.deliver.ts.
// Underscore-named, so the heartbeat reader never takes either file for a worker beat.

const QUEUE_FILE = "_alerts.jsonl";
const CURSOR_FILE = "_alerts.cursor.json";
/** Past this size the delivered part is dropped on the next append. */
export const ALERTS_COMPACT_BYTES = 64 * 1024;
const CONTROL = /[\x00-\x1f\x7f]+/g;

const queuePath = (key: string) => join(beatDir(key), QUEUE_FILE);
const cursorPath = (key: string) => join(beatDir(key), CURSOR_FILE);
const sizeOf = (path: string): number => {
  try {
    return statSync(path).size;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw new Error(`stat ${path}: ${(err as Error).message}`, { cause: err });
  }
};

function readCursor(key: string): number {
  try {
    const n = (JSON.parse(readFileSync(cursorPath(key), "utf8")) as { offset?: unknown }).offset;
    return typeof n === "number" && n >= 0 ? n : 0;
  } catch {
    return 0; // no cursor yet, or a torn one: the queue is short, so replaying it is harmless
  }
}

const writeCursor = (key: string, offset: number) => writeFileSync(cursorPath(key), JSON.stringify({ offset }), { mode: 0o600 });

/** Drops the delivered head of the queue once it is large; the cursor restarts at 0. */
function compact(key: string, cursor: number): void {
  const path = queuePath(key);
  const tail = readFileSync(path).subarray(cursor);
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, tail, { mode: 0o600 });
  renameSync(tmp, path);
  writeCursor(key, 0);
}

/** Queues one alert for the manager `key` (text collapsed to one line, cut to ALERT_TEXT_MAX); returns it. Throws with the path on a write failure. */
export function appendAlert(key: string, a: Pick<Alert, "kind" | "text"> & { agentId?: string }, now = Date.now()): Alert {
  const alert: Alert = {
    id: `al-${now.toString(36)}${Math.random().toString(36).slice(2, 5)}`,
    at: now,
    kind: a.kind,
    ...(a.agentId ? { agentId: a.agentId } : {}),
    text: a.text.replace(CONTROL, " ").trim().slice(0, ALERT_TEXT_MAX),
  };
  const path = queuePath(key);
  assertTestWriteSafe(path);
  try {
    mkdirSync(beatDir(key), { recursive: true, mode: 0o700 });
    const cursor = readCursor(key);
    if (cursor > 0 && sizeOf(path) > ALERTS_COMPACT_BYTES) compact(key, cursor);
    appendFileSync(path, `${JSON.stringify(alert)}\n`, { mode: 0o600 });
  } catch (err) {
    throw new Error(`append alert ${path}: ${(err as Error).message}`, { cause: err });
  }
  return alert;
}

/** True when the queue holds lines past the cursor: one stat in the common case, so a hook can ask before loading more. */
export function alertsPending(key: string): boolean {
  const size = sizeOf(queuePath(key));
  return size > 0 && size > readCursor(key);
}

/**
 * The oldest undelivered alerts as text lines (at most `max`, within `maxChars`; a torn last line waits for its newline),
 * with the cursor moved past them. More waiting than fits adds `+N more alerts` and leaves them queued. [] when none.
 */
export function drainAlerts(key: string, max = ALERT_DRAIN_MAX, maxChars = ALERT_DRAIN_CHARS): string[] {
  const path = queuePath(key);
  if (!existsSync(path)) return [];
  const from = readCursor(key);
  const buf = readFileSync(path);
  const cursor = from > buf.length ? 0 : from; // the file was replaced by a shorter one
  const lastNl = buf.lastIndexOf(10);
  if (lastNl < cursor) return [];
  const rows = buf.subarray(cursor, lastNl + 1).toString("utf8").split("\n").slice(0, -1);
  const out: string[] = [];
  let used = 0;
  let consumed = 0;
  let i = 0;
  for (; i < rows.length; i++) {
    const text = alertText(rows[i]!);
    if (text && (out.length >= max || (out.length > 0 && used + text.length + 1 > maxChars))) break;
    if (text) {
      out.push(text);
      used += text.length + 1;
    }
    consumed += Buffer.byteLength(rows[i]!) + 1;
  }
  writeCursor(key, cursor + consumed);
  const more = rows.length - i;
  return more > 0 ? [...out, `+${more} more alerts`] : out;
}

/** A queued line's text; "" for a torn or hand-edited line, which is skipped and never delivered. */
function alertText(row: string): string {
  try {
    return String((JSON.parse(row) as Partial<Alert>).text ?? "");
  } catch {
    return "";
  }
}
