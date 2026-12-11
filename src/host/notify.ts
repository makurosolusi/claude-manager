import { hidden } from "../machine/process.group.ts";
import { sweepDue } from "../reminders/reminder.store.ts";
import type { Reminder } from "../reminders/reminder.types.ts";

/** Kill the notify command after this long (PLAN/10 §10.4). */
export const NOTIFY_TIMEOUT_MS = 5_000;
export const NOTIFY_TITLE_MAX = 80;
const FIELD_MAX = 120;

export type NotifyKind = "approval" | "policy_request" | "crash" | "crash_loop" | "turn_end" | "reminder" | "job" | "market" | "node" | "test";
export interface NotifyEvent {
  kind: NotifyKind;
  managerId: string;
  /** A label such as the project basename; never prompt or tool text (the caller's duty). */
  title: string;
}

/** Control characters become spaces, then the text is trimmed and cut to `max`. */
const clean = (s: string, max: number) => s.replace(/[\x00-\x1f\x7f]+/g, " ").trim().slice(0, max);

/**
 * Runs `notifyCommand` (exec form, no shell) with the event in CM_EVENT / CM_MANAGER / CM_TITLE.
 * Null command is a no-op. Never throws: a spawn error, non-zero exit or timeout comes back as `{ ok: false, error }`.
 */
export async function runNotify(
  cmd: string[] | null,
  event: NotifyEvent,
  env: Record<string, string | undefined> = process.env,
  timeoutMs: number = NOTIFY_TIMEOUT_MS,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!cmd || cmd.length === 0) return { ok: true };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const proc = Bun.spawn(cmd, {
      env: { ...env, CM_EVENT: clean(event.kind, FIELD_MAX), CM_MANAGER: clean(event.managerId, FIELD_MAX), CM_TITLE: clean(event.title, NOTIFY_TITLE_MAX) },
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
      ...hidden(),
    });
    let timedOut = false;
    timer = setTimeout(() => { timedOut = true; proc.kill("SIGKILL"); }, timeoutMs);
    const code = await proc.exited;
    if (timedOut) return { ok: false, error: `notify command timed out after ${timeoutMs} ms` };
    return code === 0 ? { ok: true } : { ok: false, error: `notify command exited with code ${code}` };
  } catch (err) {
    return { ok: false, error: `notify command failed to run: ${err instanceof Error ? err.message : String(err)}` };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fires the reminders that came due (`sweepDue` marks each once, so none repeats) and runs the notify command per
 * reminder with kind "reminder". Never throws: a failure is one `log` line naming the step. Returns the reminders that fired.
 */
export async function notifyDueReminders(cmd: string[] | null, log: (line: string) => void, now: Date = new Date()): Promise<Reminder[]> {
  try {
    const fired = await sweepDue(now);
    for (const r of fired) {
      const res = await runNotify(cmd, { kind: "reminder", managerId: "reminders", title: `${r.id} ${r.text}` });
      if (!res.ok) log(`notify reminder ${r.id}: ${res.error}`);
    }
    return fired;
  } catch (err) {
    log(`reminder sweep failed: ${err instanceof Error ? err.message : String(err)}`);
    return [];
  }
}
