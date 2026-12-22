import { basename } from "node:path";
import { hidden } from "../machine/process.group.ts";
import { sweepDue } from "../reminders/reminder.store.ts";
import type { Reminder } from "../reminders/reminder.types.ts";

/** Kill the notify command after this long (PLAN/10 §10.4). */
export const NOTIFY_TIMEOUT_MS = 5_000;
export const NOTIFY_TITLE_MAX = 80;
const FIELD_MAX = 120;

export type NotifyKind = "approval" | "policy_request" | "crash" | "crash_loop" | "turn_end" | "reminder" | "job" | "market" | "node" | "sleep_idle" | "test"
  /** A friend's message waits for review and no dashboard tab is on screen (review.notice.ts). */
  | "message"
  /** A Claude connection switch, a rejected token, every connection exhausted, or a token expiring soon (connection.failover.ts). */
  | "connection"
  /** Verification (an unresolved high-risk report) and supervision (a stalled worker the manager did not act on) escalated to the owner. */
  | "verify" | "supervise"
  /** A manager suspended mid-work by something other than its owner (a budget halt, a host interrupt), or still suspended with open tasks. */
  | "suspended";
export interface NotifyEvent {
  kind: NotifyKind;
  managerId: string;
  /** A label such as the project basename; never prompt or tool text (the caller's duty). */
  title: string;
}

/** Control characters become spaces, then the text is trimmed and cut to `max`. */
const clean = (s: string, max: number) => s.replace(/[\x00-\x1f\x7f]+/g, " ").trim().slice(0, max);

/** Env var that turns the built-in OS notifier off (tests set it; an owner may too). `notifyCommand` still works. */
export const NO_OS_NOTIFY_ENV = "CLAUDE_MANAGER_NO_OS_NOTIFY";
/**
 * Kinds the OS default notifier shows. `turn_end` is left out: whether the owner is away at the end of a whole run (not at
 * every continue) is not known cheaply, and a notification per turn is noise. An explicit `notifyCommand` still gets every kind.
 */
export const OS_NOTIFY_KINDS: readonly NotifyKind[] = ["approval", "policy_request", "crash", "crash_loop", "job", "node", "sleep_idle", "reminder", "message", "test", "connection", "verify", "supervise", "suspended"];
const OS_TITLE = "claude-manager";
/** AppleScript that takes the text from argv, so event text is never parsed as script. */
const MAC_SCRIPT = `on run argv\ndisplay notification (item 1 of argv) with title "${OS_TITLE}"\nend run`;

interface Proc { exited: Promise<number>; kill: (sig?: string) => void }
export interface NotifyDeps {
  spawn?: (cmd: string[], opts: Record<string, unknown>) => Proc;
  platform?: string;
  /** Path of an executable on PATH, or null. */
  which?: (bin: string) => string | null;
}

/** The OS notifier for `event`: osascript on macOS, notify-send on Linux when installed; null elsewhere. */
export function osNotifyCommand(event: NotifyEvent, platform: string, which: (bin: string) => string | null): string[] | null {
  // Starts with the kind so the text can never look like an option to the notifier.
  const text = `${clean(event.kind, FIELD_MAX).replace(/_/g, " ")}: ${clean(event.title, NOTIFY_TITLE_MAX)}`;
  if (platform === "darwin") return ["osascript", "-e", MAC_SCRIPT, text];
  if (platform === "linux" && which("notify-send")) return ["notify-send", "--", OS_TITLE, text];
  return null;
}

/**
 * Runs `notifyCommand` (exec form, no shell) with the event in CM_EVENT / CM_MANAGER / CM_TITLE. A null command uses the
 * OS notifier (see `osNotifyCommand`, only for `OS_NOTIFY_KINDS`) unless `CLAUDE_MANAGER_NO_OS_NOTIFY` is set. With no
 * notifier at all it answers `{ ok: false, error: "no notifier" }`, so a caller never counts a message as delivered that was not.
 * Never throws: a spawn error, non-zero exit or timeout comes back as `{ ok: false, error }`.
 */
export async function runNotify(
  command: string[] | null,
  event: NotifyEvent,
  env: Record<string, string | undefined> = process.env,
  timeoutMs: number = NOTIFY_TIMEOUT_MS,
  deps: NotifyDeps = {},
): Promise<{ ok: true } | { ok: false; error: string }> {
  const explicit = command && command.length > 0;
  if (!explicit && !OS_NOTIFY_KINDS.includes(event.kind)) return { ok: true }; // not worth an OS popup: nothing to deliver
  const cmd = explicit ? command : env[NO_OS_NOTIFY_ENV] ? null : osNotifyCommand(event, deps.platform ?? process.platform, deps.which ?? Bun.which);
  if (!cmd) return { ok: false, error: "no notifier" };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const proc = (deps.spawn ?? Bun.spawn)(cmd, {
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
 * The host's per-manager notifier: skipped while the owner watches that manager, titled by its project folder (never
 * prompt text); a failed delivery is one log line.
 */
export function managerNotifier(d: { command: string[] | null; watching: (managerId: string) => boolean; cwdOf: (managerId: string) => string | undefined; log: (line: string) => void }) {
  return (kind: NotifyKind, managerId: string): void => {
    if (d.watching(managerId)) return;
    const cwd = d.cwdOf(managerId);
    void runNotify(d.command, { kind, managerId, title: cwd ? basename(cwd) : "claude-manager" }).then((r) => !r.ok && d.log(`notify ${kind} for ${managerId}: ${r.error}`));
  };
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
