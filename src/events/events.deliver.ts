import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { CliError } from "../cli.error.ts";
import { eventsPath, eventsRotatedPath, type AppEvent } from "./events.log.ts";

// Per-session delivery of the shared event log. Sync and sqlite-free: it runs inside session hooks.

export const DELIVER_MAX_CHARS = 1500;
export const MORE_HINT = "claude-manager remind list";
const SESSION_RE = /^[A-Za-z0-9._-]{1,128}$/;

/** `ino` identifies the file the offset belongs to, so a rotation (new file, new inode) is noticed. */
interface Cursor { ino: number | null; offset: number }

export const cursorDir = () => join(appDir(), "events", "cursors");
const cursorFile = (session: string) => join(cursorDir(), `${session}.json`);

function checkSession(session: string): string {
  if (typeof session !== "string" || !SESSION_RE.test(session)) {
    throw new CliError(`invalid session id ${JSON.stringify(String(session).slice(0, 60))}: expected letters, digits, '.', '_' or '-'`);
  }
  return session;
}

const stat = (path: string) => {
  try {
    const s = statSync(path);
    return { ino: s.ino, size: s.size };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(`stat ${path}: ${(err as Error).message}`, { cause: err });
  }
};

function loadCursor(session: string): Cursor | null {
  const path = cursorFile(session);
  if (!existsSync(path)) return null;
  try {
    const c = JSON.parse(readFileSync(path, "utf8")) as Cursor;
    return typeof c?.offset === "number" && c.offset >= 0 ? { ino: typeof c.ino === "number" ? c.ino : null, offset: c.offset } : null;
  } catch {
    return null; // a torn cursor: treated as a new session (starts at EOF), never replays old events
  }
}

function saveCursor(session: string, c: Cursor): void {
  mkdirSync(cursorDir(), { recursive: true, mode: 0o700 });
  const path = cursorFile(session);
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(c), { mode: 0o600 });
  renameSync(tmp, path);
}

/** Complete lines of `path` from byte `from` to `to`; returns the events and the offset after the last full line. */
function readFrom(path: string, from: number, to: number): { events: AppEvent[]; end: number } {
  if (to <= from) return { events: [], end: from };
  const buf = Buffer.alloc(to - from);
  const fd = openSync(path, "r");
  try {
    readSync(fd, buf, 0, buf.length, from);
  } finally {
    closeSync(fd);
  }
  const lastNl = buf.lastIndexOf(10);
  if (lastNl < 0) return { events: [], end: from }; // a partial line: wait for its newline
  const events: AppEvent[] = [];
  for (const line of buf.subarray(0, lastNl).toString("utf8").split("\n")) {
    try {
      const e = JSON.parse(line) as AppEvent;
      if (typeof e?.seq === "number" && typeof e.text === "string") events.push(e);
    } catch {
      continue; // a torn or hand-edited line: skipped
    }
  }
  return { events, end: from + lastNl + 1 };
}

/**
 * The event lines this session has not seen yet and that concern `cwd` (its project events plus global ones), as one
 * text block capped near DELIVER_MAX_CHARS with "+N more: claude-manager remind list". Advances the session's cursor.
 * A session with no cursor starts at the end of the log (it hears nothing old). Returns "" when nothing is new; the
 * common case costs one stat and no read.
 */
export function pendingFor(session: string, cwd: string): string {
  checkSession(session);
  const cur = stat(eventsPath());
  const cursor = loadCursor(session);
  if (!cursor) {
    saveCursor(session, { ino: cur?.ino ?? null, offset: cur?.size ?? 0 });
    return "";
  }
  if (cur && cursor.ino === cur.ino && cursor.offset === cur.size) return ""; // fast path
  if (!cur) return "";
  let events: AppEvent[] = [];
  let offset = cursor.offset;
  if (cursor.ino !== cur.ino) {
    // Rotated: finish the old file (now events.jsonl.1) if the cursor points into it, then read the new one from 0.
    const old = stat(eventsRotatedPath());
    if (old && cursor.ino === old.ino) events = readFrom(eventsRotatedPath(), cursor.offset, old.size).events;
    offset = 0;
  } else if (cursor.offset > cur.size) offset = 0; // truncated in place
  const r = readFrom(eventsPath(), offset, cur.size);
  events = events.concat(r.events);
  saveCursor(session, { ino: cur.ino, offset: r.end });
  return render(events.filter((e) => e.project === null || e.project === cwd));
}

function render(events: AppEvent[]): string {
  const lines = events.map((e) => `- ${e.text}`);
  const out: string[] = [];
  let used = 0;
  for (const l of lines) {
    if (out.length && used + l.length + 1 > DELIVER_MAX_CHARS) break;
    out.push(l.slice(0, DELIVER_MAX_CHARS));
    used += l.length + 1;
  }
  const more = lines.length - out.length;
  if (more > 0) out.push(`+${more} more: ${MORE_HINT}`);
  return out.join("\n");
}
