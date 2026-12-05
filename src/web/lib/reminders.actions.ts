import { useCallback, useState } from "react";
import { couldnt } from "./error.copy.ts";
import { plural } from "./format.ts";
import { REMINDERS_PATH, writeReminder, type Reminder } from "./reminders.client.ts";

// The writes of the Reminders page, one reminder or a selection at a time. A selection is sent one request per reminder
// (the store serialises them under its lock); a failure names the reminders it could not change and keeps the others done.

export interface ReminderToast { text: string; undo?: () => void }
const item = (r: Pick<Reminder, "id">) => `${REMINDERS_PATH}/${r.id}`;
const title = (rs: readonly Reminder[], verb: string) => (rs.length === 1 ? `${verb}: ${rs[0]!.text}` : `${plural(rs.length, "reminder")} ${verb.toLowerCase()}`);

/** Runs `write` on each reminder; throws one error naming every id that failed and why. */
export async function eachReminder(rs: readonly Reminder[], write: (r: Reminder) => Promise<unknown>): Promise<void> {
  const failed: string[] = [];
  for (const r of rs) {
    try {
      await write(r);
    } catch (e) {
      failed.push(`${r.id} (${e instanceof Error ? e.message : String(e)})`);
    }
  }
  if (failed.length) throw new Error(`${failed.length} of ${rs.length} failed: ${failed.join("; ")}`);
}

/** Undo of "done": open again at the same time, so a reminder that already fired does not fire twice. */
export const reopenReminder = (r: Reminder) => writeReminder("PATCH", item(r), { status: "open", at: r.due });
export const completeReminder = (r: Reminder) => writeReminder("PATCH", item(r), { status: "done" });
export const snoozeReminderTo = (r: Reminder, at: string) => writeReminder("POST", `${item(r)}/snooze`, { at });
export const deleteReminder = (r: Reminder) => writeReminder("DELETE", item(r));

/** Complete, reopen, snooze and delete with a shared busy flag, error line and toast; `refresh` reloads the list after each. */
export function useReminderActions(refresh: () => void) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [toast, setToast] = useState<ReminderToast | null>(null);

  const run = async (what: string, rs: readonly Reminder[], write: (r: Reminder) => Promise<unknown>, after?: ReminderToast): Promise<boolean> => {
    if (!rs.length) return true;
    setBusy(true);
    setProblem(null);
    try {
      await eachReminder(rs, write);
      if (after) setToast(after);
      return true;
    } catch (e) {
      setProblem(couldnt(what, e instanceof Error ? e.message : String(e)));
      return false;
    } finally {
      setBusy(false);
      refresh();
    }
  };

  const closeToast = useCallback(() => setToast(null), []); // stable: the toast's auto-dismiss timer restarts when it changes
  const reopen = (rs: readonly Reminder[]) => run(rs.length === 1 ? "reopen the reminder" : "reopen the reminders", rs, reopenReminder, { text: title(rs, "Reopened") });
  return {
    busy, problem, toast,
    closeToast,
    /** A toast without a write (e.g. "Copied"). */
    notify: (text: string) => setToast({ text }),
    /** Shows a failure that did not come from a write here. */
    report: (what: string, e: unknown) => setProblem(couldnt(what, e instanceof Error ? e.message : String(e))),
    complete: (rs: readonly Reminder[]) => run(rs.length === 1 ? "mark the reminder done" : "mark the reminders done", rs, completeReminder, { text: title(rs, "Done"), undo: () => void reopen(rs) }),
    reopen,
    snooze: (rs: readonly Reminder[], at: string, label: string) => run(rs.length === 1 ? "snooze the reminder" : "snooze the reminders", rs, (r) => snoozeReminderTo(r, at), { text: `${title(rs, "Snoozed")} · until ${label}` }),
    remove: (rs: readonly Reminder[]) => run(rs.length === 1 ? "delete the reminder" : "delete the reminders", rs, deleteReminder, { text: title(rs, "Deleted") }),
  };
}
