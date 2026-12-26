import { fmtDuration, plural } from "../web/lib/format.ts";
import type { ApprovalKind } from "./approvals.ts";
import type { WorkerView } from "./workers.types.ts";

// What a "waiting" manager waits on, derived from state the host already holds (pending approvals, the worker list, the
// crash-resume timer). Pure, no node imports. No ETA: only the time a worker has run (`startedAt`) is honest.

/** Workers still running, a pending owner answer, or a timer; absent/null when unknown. */
export type WaitingOn =
  | { kind: "workers"; workers: { name: string; role: string; task: string; startedAt: string }[] }
  | { kind: "owner"; what: ApprovalKind; tool: string; since: string }
  | { kind: "timer"; due: string; label: string };

export interface WaitingInput {
  status: string;
  approvals: readonly { kind: ApprovalKind; tool: string; createdAt: string }[];
  workers: readonly Pick<WorkerView, "name" | "type" | "description" | "status" | "startedAt">[];
  resumeAt?: string;
}

const RUNNING = new Set(["running", "stopping"]);
const SHOWN = 3;

/** The owner's pending answer first, then running workers, then the timer; null when none applies. */
export function waitingOnOf(i: WaitingInput): WaitingOn | null {
  if (i.status === "needs_you" || i.status === "waiting") {
    const a = i.approvals[0];
    if (a) return { kind: "owner", what: a.kind, tool: a.tool, since: a.createdAt };
  }
  if (i.status === "waiting") {
    const workers = i.workers.filter((w) => RUNNING.has(w.status)).map((w) => ({ name: w.name || w.type, role: w.type, task: w.description, startedAt: w.startedAt }));
    if (workers.length) return { kind: "workers", workers };
  }
  return i.resumeAt ? { kind: "timer", due: i.resumeAt, label: "automatic resume" } : null;
}

const elapsed = (iso: string, now: number) => fmtDuration(now - (Date.parse(iso) || now));

/** "Waiting on 2 workers: coder (12m), reviewer (3m)", "Waiting for your approval (Bash, 4m)", "Waiting for automatic resume in 45s". */
export function waitingText(w: WaitingOn | null | undefined, now: number): string | null {
  if (!w) return null;
  if (w.kind === "owner") return `Waiting for your ${w.what === "question" ? "answer" : "approval"} (${w.tool}, ${elapsed(w.since, now)})`;
  if (w.kind === "timer") return `Waiting for ${w.label} in ${fmtDuration(Date.parse(w.due) - now)}`;
  const shown = w.workers.slice(0, SHOWN).map((x) => `${x.name} (${elapsed(x.startedAt, now)})`);
  const more = w.workers.length - SHOWN;
  return `Waiting on ${plural(w.workers.length, "helper")}: ${shown.join(", ")}${more > 0 ? ` +${more}` : ""}`;
}
