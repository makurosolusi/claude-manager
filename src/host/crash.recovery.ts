import type { ExitReason } from "./host.types.ts";
import type { Exit } from "./chat.process.ts";
import type { Ring } from "./chat.ring.ts";
import type { ToolUse, UiEvent } from "./chat.events.ts";

/** Automatic-resume delays by attempt (PLAN/10 §7.3: 10 s, 60 s, 5 min); the last one repeats. */
export const RESUME_BACKOFF_MS = [10_000, 60_000, 300_000] as const;
const MS_PER_MIN = 60_000;
/** Crash note caps: tool names listed and total characters. */
export const NOTE_MAX_TOOLS = 5;
export const NOTE_MAX_CHARS = 600;
const TOOL_NAME_MAX = 40;

export interface ClassifyContext {
  turnRunning: boolean;
  openCalls: ToolUse[];
  pendingApprovals: number;
  /** False when the child died before `system/init`; default true. */
  initSeen?: boolean;
  /** The last event was an api_retry with authentication_failed or billing_error. */
  authFailure?: boolean;
}

/** A Bash call that would push or touch git: an open one at crash time needs the owner's tap (§7.3). */
const isUnsafeCall = (c: ToolUse): boolean => {
  if (c.name !== "Bash") return false;
  const cmd = (c.input as { command?: unknown } | null)?.command;
  return typeof cmd === "string" && /\bgit\b/.test(cmd);
};

/**
 * Maps a chat child exit to the stored reason (§7.3). `null` exit = the host restarted and found the manager working.
 * Crash-loop is not decided here: it needs the restart history (`nextResume`).
 */
export function classify(exit: Pick<Exit, "reason"> | null, ctx: ClassifyContext): ExitReason {
  if (exit === null) return "host-restart";
  switch (exit.reason) {
    case "bg-session": return "bg-session";
    case "missing-transcript": return "missing-transcript";
    case "stopped":
    case "interrupted":
    case "ok": return "owner";
    case "crash": break;
  }
  if (ctx.initSeen === false || ctx.authFailure) return "startup-failed";
  const unsafe = ctx.turnRunning && (ctx.pendingApprovals > 0 || ctx.openCalls.some(isUnsafeCall));
  return unsafe ? "crash-unsafe" : "crash";
}

const AUTH_ERRORS = /authentication_failed|billing_error/;

/** `initSeen` / `authFailure` for `classify`, read from a dead child's ring (events of its last turn). */
export function ringFacts(events: UiEvent[]): { initSeen: boolean; authFailure: boolean } {
  const last = events.at(-1);
  const err = last?.type === "retry" ? last.error : last?.type === "message" ? (last.error ?? "") : "";
  return { initSeen: events.some((e) => e.type === "meta"), authFailure: AUTH_ERRORS.test(err) };
}

/** Delay before the next automatic resume, or null when `crashMaxResumes` were used inside the window. */
export function nextResume(restarts: string[], now: number, cfg: { crashMaxResumes: number; crashWindowMin: number }): number | null {
  const since = now - cfg.crashWindowMin * MS_PER_MIN;
  const recent = restarts.filter((t) => Date.parse(t) > since).length;
  if (recent >= cfg.crashMaxResumes) return null;
  return RESUME_BACKOFF_MS[Math.min(recent, RESUME_BACKOFF_MS.length - 1)]!;
}

/**
 * Adds a crash at `now` to `restarts`, pruned to the crash window. `loop` = `crashMaxResumes` crashes now fall inside
 * it. v0.6.0 has no automatic resume, so the history counts crashes (each followed by the owner's resume).
 */
export function crashHistory(restarts: string[], now: number, cfg: { crashMaxResumes: number; crashWindowMin: number }): { restarts: string[]; loop: boolean } {
  const since = now - cfg.crashWindowMin * MS_PER_MIN;
  const kept = [...restarts.filter((t) => Date.parse(t) > since), new Date(now).toISOString()];
  return { restarts: kept, loop: nextResume(kept, now, cfg) === null };
}

const safeName =(n: string) => n.replace(/[^\w.:-]/g, "").slice(0, TOOL_NAME_MAX) || "tool";

/** Note for the manager after a resume. Tool names only, never inputs or results (§7.3). */
export function crashNote(ring: Ring, at: Date = new Date()): string {
  const open = ring.openToolCalls();
  let last: ToolUse | undefined;
  for (const e of ring.snapshot()) if (e.type === "message" && e.toolUses.length) last = e.toolUses.at(-1);
  const lastLine = !last
    ? "none recorded"
    : `${safeName(last.name)} (${open.some((c) => c.id === last!.id) ? "no result recorded; it may have run partly" : "it had finished"})`;
  const names = open.slice(0, NOTE_MAX_TOOLS).map((c) => safeName(c.name));
  const more = open.length > names.length ? ` and ${open.length - names.length} more` : "";
  const openLine = names.length ? `${names.join(", ")}${more}` : "nothing";
  const note =
    `[claude-manager] You were restarted after a crash at ${at.toTimeString().slice(0, 8)}. Last action: ${lastLine}. ` +
    `Open when it crashed: ${openLine}. Check the current state before redoing anything, then continue the task you were on.`;
  return note.slice(0, NOTE_MAX_CHARS);
}
