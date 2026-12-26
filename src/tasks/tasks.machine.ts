import { BOUNCE_WHY, isOpen, WHY_MAX, type HistoryKind, type RunEvidence, type Task, type TaskStatus } from "./tasks.types.ts";

// The task state machine (plan §7 as changed by §18). Pure: the host gathers the facts (runs, merge checks) and applies the
// result with a compare-and-set. `step` returns null when the event changes nothing.

/** A history row before the store stamps it with at and by. */
export interface HistoryDraft {
  kind: HistoryKind;
  field?: string | null;
  old?: string | null;
  new?: string | null;
  why?: string | null;
  ref?: string | null;
}

/** The new status, its `why` (null clears it), the unverified flag when it changes, and the history rows to write. */
export interface StepResult {
  status: TaskStatus;
  why: string | null;
  unverified?: boolean;
  /** What a close came to; without it applyStep stores a code. */
  result?: string;
  /** It takes back the task's last move: what that move closed with it opens again. */
  undo?: boolean;
  history: HistoryDraft[];
}

/** What the guard knows of one linked run. `merged`: every commit is in the base. `cleanInBase`: its files are clean and the base changed them since it started (§18.2). */
export interface GuardRun {
  runKey: string;
  role: string;
  live: boolean;
  evidence: RunEvidence | null;
  merged: boolean;
  cleanInBase: boolean;
  /** The run ended failed. Without a verify record it delivered nothing to check, so it holds the task only when no run has a record. */
  failed?: boolean;
}

export interface MachineCtx {
  /** Every run linked to the task, the event's own run included. */
  runs: GuardRun[];
}

/** E1-E9 plus the §18 cases: `lost` (an open run gone after a host restart, no record) and `removed` (the manager was deleted). Brain done/remove map to completed/deleted. */
export type TaskEvent =
  | { kind: "launch"; runKey: string; role: string }
  | { kind: "reported"; runKey: string; partial?: boolean }
  | { kind: "failed"; runKey: string; why?: string }
  | { kind: "stalled"; runKey: string; why: string }
  | { kind: "stopped"; runKey: string; by: string }
  | { kind: "lost"; runKey: string }
  | { kind: "complete" }
  | { kind: "completed" }
  | { kind: "mirror"; status: "todo" | "in_progress" }
  | { kind: "deleted" }
  | { kind: "removed" };

export type GuardFail = "running" | "no evidence" | "unverified" | "uncommitted" | "merge not detected";
/** Pass (with `unverified` when a record was labelled unverified) or the first reason it fails. */
export type GuardResult = { ok: true; unverified: boolean } | { ok: false; reason: GuardFail; unverified: boolean };

/** How a record counts as verified: a diff, check or review, or the manager's own `verify ok` with its evidence (manager-ok). */
export const VERIFIED_HOW: ReadonlySet<string> = new Set(["diff", "check", "review", "manager-ok"]);
const cutWhy = (s: string) => (s.length > WHY_MAX ? s.slice(0, WHY_MAX) : s);

/**
 * Done only when every linked run has ended and has a verify record (no record = "no evidence": the owner's rule is "evidence
 * verified and merged = Done"; a failed run without one is skipped once another run has a record), every record needs nothing or
 * was resolved by VERIFIED_HOW, no record has
 * files without commits, and every commit is merged. A run whose files are clean and in the base passes the last two (squash merges).
 */
export function completeGuard(runs: readonly GuardRun[]): GuardResult {
  let unverified = false;
  let fail: GuardFail | null = null;
  const order: GuardFail[] = ["running", "no evidence", "unverified", "uncommitted", "merge not detected"];
  const worse = (f: GuardFail) => { if (!fail || order.indexOf(f) < order.indexOf(fail)) fail = f; };
  const anyEvidence = runs.some((r) => r.evidence);
  for (const r of runs) {
    if (r.live) worse("running");
    const e = r.evidence;
    if (!e) {
      if (!(r.failed && !r.live && anyEvidence)) worse("no evidence");
      continue;
    }
    if (e.need === "verify" && !(e.resolved && VERIFIED_HOW.has(e.resolved.how))) {
      if (e.resolved?.how === "labelled-unverified") unverified = true;
      else worse("unverified");
    }
    if (r.cleanInBase) continue;
    if (e.files.length && !e.commits.length) worse("uncommitted");
    else if (!r.merged) worse("merge not detected");
  }
  return fail ? { ok: false, reason: fail, unverified } : { ok: true, unverified };
}

/** A status change to `to`; the status history row carries `histWhy` (defaults to `why`) and the run key as ref. */
const move = (t: Task, to: TaskStatus, why: string | null, extra: Partial<StepResult> = {}, ref?: string, histWhy = why): StepResult => ({
  status: to, why, ...extra,
  history: [...(extra.history ?? []), { kind: "status", field: "status", old: t.status, new: to, why: histWhy, ...(ref ? { ref } : {}) }],
});
const othersLive = (ctx: MachineCtx, runKey: string) => ctx.runs.some((r) => r.live && r.runKey !== runKey);

/**
 * A re-entry is a bounce (§18.4) when a run with the same role already ran on the task, or an earlier run reported FAILED or
 * BLOCKED; written as history why = BOUNCE_WHY.
 */
function isBounce(ctx: MachineCtx, runKey: string, role: string): boolean {
  const prior = ctx.runs.filter((r) => r.runKey !== runKey);
  return prior.some((r) => r.role === role || r.evidence?.status === "FAILED" || r.evidence?.status === "BLOCKED");
}

/**
 * E7: the manager (or brain) says completed. No runs: done. Else the guard; only "merge not detected" and "no evidence" may be
 * overridden (held, then done; a run without a record leaves the task flagged unverified).
 */
function completedStep(t: Task, ctx: MachineCtx): StepResult | null {
  if (t.status !== "todo" && t.status !== "in_progress" && t.status !== "review" && t.status !== "backlog") return null;
  if (!ctx.runs.length) return move(t, "done", null);
  const g = completeGuard(ctx.runs);
  if (g.ok) return move(t, "done", null, { unverified: g.unverified });
  const held: HistoryDraft = { kind: "held", why: g.reason };
  if (g.reason === "merge not detected") return move(t, "done", null, { unverified: g.unverified, history: [held] });
  if (g.reason === "no evidence") return move(t, "done", null, { unverified: true, history: [held] });
  return { status: t.status, why: t.why, history: [held] };
}

/** The next state of `t` after `ev`, or null when nothing changes. */
export function step(t: Task, ev: TaskEvent, ctx: MachineCtx): StepResult | null {
  const s = t.status;
  switch (ev.kind) {
    case "launch":
      if (s === "cancelled" || s === "in_progress") return null;
      return move(t, "in_progress", null, {}, ev.runKey, isBounce(ctx, ev.runKey, ev.role) ? BOUNCE_WHY : null);
    case "reported":
      if ((s !== "in_progress" && s !== "blocked") || othersLive(ctx, ev.runKey)) return null;
      return move(t, "review", ev.partial ? "partial" : null, {}, ev.runKey);
    case "failed":
      if ((s !== "in_progress" && s !== "review") || othersLive(ctx, ev.runKey)) return null;
      return move(t, "blocked", cutWhy(ev.why || "worker failed"), {}, ev.runKey);
    case "stalled":
      return s === "in_progress" ? move(t, "blocked", cutWhy(ev.why), {}, ev.runKey) : null;
    case "stopped":
      if (s !== "in_progress" || othersLive(ctx, ev.runKey)) return null;
      return move(t, "todo", cutWhy(`stopped by ${ev.by}`), {}, ev.runKey);
    case "lost":
      if ((s !== "in_progress" && s !== "review") || othersLive(ctx, ev.runKey)) return null;
      return move(t, "blocked", "worker lost (host restart)", {}, ev.runKey);
    case "complete": {
      // No runs = no evidence to check: the guard would pass on nothing. Only an owner move puts a run-less task in Review; it stays
      // there until the owner or the manager moves it.
      if (s !== "review" || ctx.runs.length === 0) return null;
      const g = completeGuard(ctx.runs);
      return g.ok ? move(t, "done", null, { unverified: g.unverified }) : null;
    }
    case "completed":
      return completedStep(t, ctx);
    case "mirror":
      if (s === ev.status || (ev.status === "in_progress" && s === "review")) return null;
      return move(t, ev.status, null);
    case "deleted":
      return isOpen(s) ? move(t, "cancelled", null) : null;
    case "removed":
      return isOpen(s) && s !== "blocked" ? move(t, "blocked", "manager removed") : null;
  }
}
