import { waitingText, type WaitingOn } from "../../host/waiting.on.ts";
import type { ExitReason, ManagerRecord } from "../../host/host.types.ts";
import type { ToneKey } from "./color.tokens.ts";
import { fmtDuration, plural } from "./format.ts";
import { crashWords } from "./host.words.ts";

// One status vocabulary for a manager row (docs/ux.md): label, tone and the reason line. Pure: `now` is passed in.

export type StatusKey =
  | "starting" | "working" | "needs_you" | "idle" | "stuck" | "sleeping" | "stopped" | "paused"
  | "crashed" | "crash-loop" | "ended" | "folder-missing";

export interface RowStatus {
  key: StatusKey;
  label: string;
  tone: ToneKey;
  /** The line under the badge; undefined when the label says it all. */
  reason?: string;
}

type Source = Pick<ManagerRecord, "status" | "exit" | "lastEventAt" | "createdAt"> & Partial<Pick<ManagerRecord, "lastTurnOk" | "lastError" | "conn">> & { resumeAt?: string; waitingOn?: WaitingOn | null; cwdMissing?: true; /** Another process (a terminal) holds its session. */ outside?: unknown };

const MS_PER_MIN = 60_000;
const minutesSince = (iso: string | null | undefined, now: number): number | null => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? Math.max(1, Math.round((now - t) / MS_PER_MIN)) : null;
};

const CRASHES: readonly ExitReason[] = ["crash", "crash-loop", "crash-unsafe", "startup-failed", "missing-transcript"];
const ENDED: Partial<Record<ExitReason, string>> = {
  owner: "Stopped by you", reaped: "Stopped after being idle", "bg-session": "Moved to a background session", "host-restart": "Stopped by an engine restart · send a message to continue",
  budget: "Daily budget reached",
};

/** "resuming in 45s" while an automatic crash resume is pending. */
const countdown = (resumeAt: string | undefined, now: number): string | null => {
  const t = resumeAt ? Date.parse(resumeAt) : NaN;
  return Number.isFinite(t) && t > now ? `resuming in ${fmtDuration(t - now)}` : null;
};

const row = (key: StatusKey, label: string, tone: ToneKey, reason?: string): RowStatus => ({ key, label, tone, ...(reason ? { reason } : {}) });

function suspended(m: Source, now: number): RowStatus {
  const why = m.exit?.reason;
  // "since 10:42": how long it has been suspended shows on every suspended row.
  const since = (text: string | undefined) => [text, m.exit ? `since ${clockOf(m.exit.at)}` : null].filter(Boolean).join(" · ");
  if (m.exit?.problem === "interrupted") {
    return row("stopped", "Interrupted", "danger", since([m.lastError?.message, countdown(m.resumeAt, now)].filter(Boolean).join(" · ") || "Suspended mid-work; no person rejected it"));
  }
  if (why === "budget" && m.exit?.lifted) return row("sleeping", "Sleeping", "neutral", since("The budget pause is over. A message wakes it."));
  if (why === "budget") return row("paused", "Paused", "warning", since("Daily budget reached"));
  if (why === "reaped") {
    const n = minutesSince(m.lastEventAt, m.exit ? Date.parse(m.exit.at) : now);
    return row("sleeping", "Sleeping", "neutral", since(`Stopped after ${n === null ? "being" : `${n} min`} idle. A message wakes it.`));
  }
  if (why === "host-stop") return row("sleeping", "Asleep", "neutral", "A message wakes it."); // it was quiet when the engine went down: nobody stopped it
  return row("stopped", "Stopped", "neutral", since(why === "host-restart" ? "Stopped by an engine restart · send a message to continue" : why === "owner" ? "Stopped by you" : undefined));
}

function exited(m: Source, now: number): RowStatus {
  const why = m.exit?.reason;
  if (why && CRASHES.includes(why)) {
    const base = why === "missing-transcript" ? "Transcript missing" : crashWords(m.exit?.detail);
    return row(why === "crash-loop" ? "crash-loop" : "crashed", why === "crash-loop" ? "Crash loop" : "Crashed", "danger", [base, countdown(m.resumeAt, now)].filter(Boolean).join(" · "));
  }
  return row("ended", "Ended", "neutral", why ? ENDED[why] ?? m.exit?.detail : undefined);
}

/** Workers a manager waits for (a paused one does not work). */
export const runningOf = (list: readonly { status: string }[] | null | undefined): number => (list ?? []).filter((w) => w.status === "running" || w.status === "stopping").length;

/** "10:42" local clock of an ISO time. */
const clockOf = (iso: string): string => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

type TurnError = NonNullable<ManagerRecord["lastError"]>;

/** How the one automatic resend went: "retried at 12:01, ok", "… retry failed", or still running; "" when none ran. */
const retryWords = (r: TurnError["retry"]): string =>
  !r ? "" : r.outcome === "running" ? ` · retrying (sent again at ${clockOf(r.at)})` : ` · retried at ${clockOf(r.at)}, ${r.outcome === "ok" ? "ok" : r.outcome === "unknown" ? "result unknown" : "retry failed"}`;

/** The line for a failed last turn: when it failed (first, so it never reads as when to send again), class, message (cause and next step) and the retry's outcome. Never carries a token. */
export const errorLine = (e: TurnError): string => `${clockOf(e.at)} · ${e.class === "auth" ? "Sign-in failed" : `Error (${e.class})`}: ${e.message}${retryWords(e.retry)}`;

/** A failure nothing has to be done about: ignorable, or its automatic retry is running or went through. */
export const calmError = (e: TurnError): boolean => e.next === "ignore" || e.retry?.outcome === "ok" || e.retry?.outcome === "running";

/** "Proxy A …7890·1a2b3c4d" for the connection a manager runs on, or null (no stamp, or it runs on the login). */
export const connLabel = (c: ManagerRecord["conn"]): string | null => (c?.name ? `${c.name}${c.fp ? ` ${c.fp}` : ""}` : null);

/** Label, tone and reason of one manager row; a missing folder wins over every other state. `workers` = how many run for it. */
export function managerStatus(m: Source, now: number, workers = 0): RowStatus {
  if (m.cwdMissing) return row("folder-missing", "Folder missing", "danger", "Its folder no longer exists. Forget it.");
  if (m.outside) return row("working", "Running in a terminal", "info", "Reply in that terminal");
  if (m.exit?.reason === "connection" && (m.status === "exited" || m.status === "suspended")) {
    return row("paused", "Waiting — no usable connection", "warning", countdown(m.resumeAt, now) ?? "Add or fix a connection under Settings › Claude › Connections");
  }
  if (m.lastError?.retrying) return row("working", "Switching connection…", "info", "The connection failed; the host is moving to the next one and will run the turn again.");
  if (m.lastError && m.lastTurnOk === false && m.status === "waiting" && !calmError(m.lastError)) return row("stuck", m.lastError.class === "auth" ? "Sign-in failed" : "Turn failed", "danger", errorLine(m.lastError));
  switch (m.status) {
    case "starting": return row("starting", "Starting", "info");
    case "working": return row("working", "Working", "info");
    case "needs_you": return row("needs_you", "Needs you", "warning", waitingText(m.waitingOn, now) ?? "Waiting for an answer");
    case "waiting": {
      const why = waitingText(m.waitingOn, now);
      if (workers > 0) return row("idle", `Waiting for ${plural(workers, "worker")}`, "info", why ?? "You can message it now");
      return why ? row("idle", "Waiting", "info", why) : row("idle", "Idle", "success", "Ready for your next message");
    }
    case "stuck": {
      const n = minutesSince(m.lastEventAt ?? m.createdAt, now);
      return row("stuck", "Stuck", "warning", n === null ? "No progress" : `No progress for ${n} min`);
    }
    case "suspended": return suspended(m, now);
    case "exited": return exited(m, now);
  }
}

/** "3 running · 1 stalled", "None running", or "—" while unknown. */
export function workersLine(running: number | undefined, stalled = 0): string {
  if (running === undefined) return "—";
  const parts = [running > 0 ? `${running} running` : "", stalled > 0 ? `${stalled} stalled` : ""].filter(Boolean);
  return parts.length ? parts.join(" · ") : "None running";
}
