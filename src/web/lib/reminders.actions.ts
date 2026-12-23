import { useCallback, useState } from "react";
import { couldnt } from "./error.copy.ts";
import { plural } from "./format.ts";
import { REMINDERS_PATH, writeReminder, type Reminder } from "./reminders.client.ts";

// The writes of the Reminders page, one reminder or a selection at a time. A selection is sent one request per reminder
// (the store serialises them under its lock); a partial failure toasts what did change (with its Undo) and names the rest.

export interface ReminderToast { text: string; undo?: () => void }
const item = (r: Pick<Reminder, "id">) => `${REMINDERS_PATH}/${r.id}`;
const title = (rs: readonly Reminder[], verb: string) => (rs.length === 1 ? `${verb}: ${rs[0]!.text}` : `${plural(rs.length, "reminder")} ${verb.toLowerCase()}`);

export interface EachResult { done: Reminder[]; failed: Reminder[]; /** Every failed id and why, or null when none failed. */ error: string | null }

/** Runs `write` on each reminder and splits them into the ones it changed and the ones it could not, with the reasons. */
export async function eachReminder(rs: readonly Reminder[], write: (r: Reminder) => Promise<unknown>): Promise<EachResult> {
  const done: Reminder[] = [];
  const failed: Reminder[] = [];
  const why: string[] = [];
  for (const r of rs) {
    try {
      await write(r);
      done.push(r);
    } catch (e) {
      failed.push(r);
      why.push(`${r.id} (${e instanceof Error ? e.message : String(e)})`);
    }
  }
  return { done, failed, error: why.length ? `${why.length} of ${rs.length} failed: ${why.join("; ")}` : null };
}

/** Undo of "done" or of a snooze: open again at the time `r` had, so a reminder that already fired does not fire twice. */
export const reopenReminder = (r: Reminder) => writeReminder("PATCH", item(r), { status: "open", at: r.due });
export const completeReminder = (r: Reminder) => writeReminder("PATCH", item(r), { status: "done" });
export const snoozeReminderTo = (r: Reminder, at: string) => writeReminder("POST", `${item(r)}/snooze`, { at });
export const deleteReminder = (r: Reminder) => writeReminder("DELETE", item(r));

/**
 * Complete, reopen, snooze and delete with a shared busy flag, error line and toast; `refresh` reloads the list after each.
 * Each returns the reminders it could not change (empty = all done), so a selection can keep just those.
 */
export function useReminderActions(refresh: () => void) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [toast, setToast] = useState<ReminderToast | null>(null);

  const run = async (what: string, rs: readonly Reminder[], write: (r: Reminder) => Promise<unknown>, after: (done: Reminder[]) => ReminderToast): Promise<Reminder[]> => {
    if (!rs.length) return [];
    setBusy(true);
    setProblem(null);
    const res = await eachReminder(rs, write);
    setBusy(false);
    refresh();
    setToast(res.done.length ? after(res.done) : null);
    if (res.error) setProblem(couldnt(what, res.error));
    return res.failed;
  };

  const closeToast = useCallback(() => setToast(null), []); // stable: the toast's auto-dismiss timer restarts when it changes
  const reopen = (rs: readonly Reminder[]) => run(rs.length === 1 ? "reopen the reminder" : "reopen the reminders", rs, reopenReminder, (ok) => ({ text: title(ok, "Reopened") }));
  return {
    busy, problem, toast,
    closeToast,
    /** A toast without a write here ("Copied"), or for one made elsewhere, with its Undo. */
    notify: (text: string, undo?: () => void) => setToast({ text, undo }),
    /** Shows a failure that did not come from a write here. */
    report: (what: string, e: unknown) => setProblem(couldnt(what, e instanceof Error ? e.message : String(e))),
    complete: (rs: readonly Reminder[]) => run(rs.length === 1 ? "mark the reminder done" : "mark the reminders done", rs, completeReminder, (ok) => ({ text: title(ok, "Done"), undo: () => void reopen(ok) })),
    reopen,
    snooze: (rs: readonly Reminder[], at: string, label: string) => run(rs.length === 1 ? "snooze the reminder" : "snooze the reminders", rs, (r) => snoozeReminderTo(r, at), (ok) => ({ text: `${title(ok, "Snoozed")} · until ${label}`, undo: () => void run("undo the snooze", ok, reopenReminder, (back) => ({ text: title(back, "Back as before") })) })),
    remove: (rs: readonly Reminder[]) => run(rs.length === 1 ? "delete the reminder" : "delete the reminders", rs, deleteReminder, (ok) => ({ text: title(ok, "Deleted") })),
  };
}
