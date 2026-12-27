import { existsSync, readFileSync } from "node:fs";
import { projectRootOf } from "../host/pins.ts";
import { pendingFor } from "../events/events.deliver.ts";
import { markNextSession, remindersFile, sweepDue } from "../reminders/reminder.store.ts";
import { NEXT_SESSION, type Reminder } from "../reminders/reminder.types.ts";
import { sameFolder } from "../storage/path.same.ts";

// The reminder list as a SessionStart block, and the pending-events text. A project is its git root (the brain's
// resolver, projectRootOf), so a manager in a subdirectory sees repo-level reminders and events,, read sync (no sqlite) so hooks and the host's first turn can use it.

export const EVENTS_HEADER = "App events (claude-manager):";
export const REMINDERS_MAX = 5;
export const REMINDERS_BLOCK_MAX_CHARS = 800;
const REMIND_LIST = "claude-manager remind list";
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const pad = (n: number) => String(n).padStart(2, "0");
/** `Wed 09:00` in local time; "next session" for a reminder not yet timed. */
export function dueLabel(due: string): string {
  if (due === NEXT_SESSION) return "next session";
  const d = new Date(due);
  return Number.isNaN(d.getTime()) ? due : `${DAYS[d.getDay()]} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const readItems = (): Reminder[] => {
  const path = remindersFile();
  if (!existsSync(path)) return [];
  const doc = JSON.parse(readFileSync(path, "utf8")) as { items?: Reminder[] };
  return Array.isArray(doc?.items) ? doc.items : [];
};

/** True when some reminder came due and has not fired: lets the per-prompt hook skip the lock when nothing is due. */
export function anyDue(now = Date.now()): boolean {
  return readItems().some((r) => (r.status === "open" || r.status === "snoozed") && !r.notifiedAt && r.due !== NEXT_SESSION && Date.parse(r.due) <= now);
}

/** Open or snoozed reminders for `cwd` (its own plus global), oldest id first. A missing file is none. */
function openReminders(cwd: string): Reminder[] {
  return readItems()
    .filter((r) => (r.status === "open" || r.status === "snoozed") && (r.scope === "global" || (r.project !== undefined && sameFolder(r.project, cwd))))
    .sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)));
}

/** "Reminders" block for SessionStart: up to REMINDERS_MAX lines `r3 (due Wed 09:00) text`, within REMINDERS_BLOCK_MAX_CHARS, then "+N more". "" when none. */
export function remindersBlock(cwd: string): string {
  const all = openReminders(projectRootOf(cwd));
  if (!all.length) return "";
  const head = "Reminders:";
  const lines: string[] = [];
  let used = head.length;
  for (const r of all.slice(0, REMINDERS_MAX)) {
    const line = `${r.id} (due ${dueLabel(r.due)}) ${r.text.replace(/\s+/g, " ")}`;
    // Reserve room for the "+N more" line so the whole block stays within the cap.
    if (used + line.length + 1 > REMINDERS_BLOCK_MAX_CHARS - 40) break;
    lines.push(line);
    used += line.length + 1;
  }
  const more = all.length - lines.length;
  return [head, ...lines, ...(more > 0 ? [`+${more} more: ${REMIND_LIST}`] : [])].join("\n");
}

/** Before a manager's SessionStart: next-session reminders come due, then everything due fires (one event each). */
export async function prepareReminders(cwd: string): Promise<void> {
  await markNextSession(projectRootOf(cwd));
  await sweepDue();
}


/** Event lines this session has not heard (see pendingFor), under a header; "" when nothing is new. Advances the session's cursor. */
export function eventsBlock(session: string, cwd: string): string {
  const text = pendingFor(session, projectRootOf(cwd));
  return text ? `${EVENTS_HEADER}\n${text}` : "";
}
