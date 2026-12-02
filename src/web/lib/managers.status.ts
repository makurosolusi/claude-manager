import type { ExitReason, ManagerRecord } from "../../host/host.types.ts";
import type { OutsideSession } from "../../managers/outside.sessions.ts";
import type { ToneKey } from "./color.tokens.ts";
import { fmtDuration, plural } from "./format.ts";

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

type Source = Pick<ManagerRecord, "status" | "exit" | "lastEventAt" | "createdAt"> & { resumeAt?: string; cwdMissing?: true };

const MS_PER_MIN = 60_000;
const minutesSince = (iso: string | null | undefined, now: number): number | null => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? Math.max(1, Math.round((now - t) / MS_PER_MIN)) : null;
};

const CRASHES: readonly ExitReason[] = ["crash", "crash-loop", "crash-unsafe", "startup-failed", "missing-transcript"];
const ENDED: Partial<Record<ExitReason, string>> = {
  owner: "Stopped by you", reaped: "Stopped after being idle", "bg-session": "Moved to a background session", "host-restart": "Host restarted",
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
  if (why === "budget") return row("paused", "Paused", "warning", "Daily budget reached");
  if (why === "reaped") {
    const n = minutesSince(m.lastEventAt, m.exit ? Date.parse(m.exit.at) : now);
    return row("sleeping", "Sleeping", "neutral", `Stopped after ${n === null ? "being" : `${n} min`} idle. A message wakes it.`);
  }
  return row("stopped", "Stopped", "neutral", why === "host-restart" ? "Host restarted" : why === "owner" ? "Stopped by you" : undefined);
}

function exited(m: Source, now: number): RowStatus {
  const why = m.exit?.reason;
  if (why && CRASHES.includes(why)) {
    const base = why === "missing-transcript" ? "Transcript missing" : m.exit?.detail ?? "It stopped unexpectedly";
    return row(why === "crash-loop" ? "crash-loop" : "crashed", why === "crash-loop" ? "Crash loop" : "Crashed", "danger", [base, countdown(m.resumeAt, now)].filter(Boolean).join(" · "));
  }
  return row("ended", "Ended", "neutral", why ? ENDED[why] ?? m.exit?.detail : undefined);
}

/** Workers a manager waits for (a paused one does not work). */
export const runningOf = (list: readonly { status: string }[] | null | undefined): number => (list ?? []).filter((w) => w.status === "running" || w.status === "stopping").length;

/** Label, tone and reason of one manager row; a missing folder wins over every other state. `workers` = how many run for it. */
export function managerStatus(m: Source, now: number, workers = 0): RowStatus {
  if (m.cwdMissing) return row("folder-missing", "Folder missing", "danger", "Its folder no longer exists. Forget it.");
  switch (m.status) {
    case "starting": return row("starting", "Starting", "info");
    case "working": return row("working", "Working", "info");
    case "needs_you": return row("needs_you", "Needs you", "warning", "Waiting for an answer");
    case "waiting": return workers > 0 ? row("idle", `Waiting for ${plural(workers, "worker")}`, "info", "You can message it now") : row("idle", "Idle", "success", "Ready for your next message");
    case "stuck": {
      const n = minutesSince(m.lastEventAt ?? m.createdAt, now);
      return row("stuck", "Stuck", "warning", n === null ? "No progress" : `No progress for ${n} min`);
    }
    case "suspended": return suspended(m, now);
    case "exited": return exited(m, now);
  }
}

export type TerminalStatus = { label: "Working" | "Waiting for you" | "Idle" | "Unknown"; tone: ToneKey };
const TERMINAL: Record<OutsideSession["status"], TerminalStatus> = {
  busy: { label: "Working", tone: "info" }, waiting: { label: "Waiting for you", tone: "warning" },
  idle: { label: "Idle", tone: "success" }, unknown: { label: "Unknown", tone: "neutral" },
};
/** Status of a manager session running in a terminal (plain `claude` with a project default division, or `claude --agent manager`). */
export const terminalStatus = (o: Pick<OutsideSession, "status">): TerminalStatus => TERMINAL[o.status];

/** "3 running · 1 stalled", "None running", or "—" while unknown. */
export function workersLine(running: number | undefined, stalled = 0): string {
  if (running === undefined) return "—";
  const parts = [running > 0 ? `${running} running` : "", stalled > 0 ? `${stalled} stalled` : ""].filter(Boolean);
  return parts.length ? parts.join(" · ") : "None running";
}
