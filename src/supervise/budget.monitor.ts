import { budgetVerdict, kTokens, type BudgetVerdict } from "./budget.rules.ts";
import { newWasteState, observeWaste, wastedTokens, type WasteState } from "./waste.detect.ts";
import type { Finding } from "./watchdog.detect.ts";
import { readTrace } from "./worker.trace.ts";

// Cumulative work tokens of each running worker, read from its own transcript from byte 0 (the watchdog's detectors
// start at the tail, a budget cannot). Each request (message id) is counted once; cache reads are never counted. The
// same pass feeds the waste detector. In memory only: a restarted host re-reads the transcript, one chunk per tick.

/** Request ids remembered per worker for the once-per-id count. */
const SEEN_MAX = 5000;

interface Entry { role: string; offset: number; seq: number; used: number; seen: Map<string, number>; waste: WasteState }

export interface BudgetStep extends BudgetVerdict {
  /** The finding for the watchdog ladder, null while under budget. */
  finding: Finding | null;
}

export function budgetFinding(v: BudgetVerdict): Finding | null {
  if (v.level === "ok") return null;
  return {
    kind: "over-budget", clear: v.level === "drain",
    detail: `over-budget: ${kTokens(v.used)}/${kTokens(v.budget)} work tokens${v.own ? " (over its own estimate)" : ""}`,
    suggest: "wrap up with STATUS PARTIAL, or TaskStop it and relaunch with a smaller brief",
  };
}

export class BudgetMonitor {
  private readonly entries = new Map<string, Entry>();

  /** Reads the next chunk of the transcript (`path` null = none yet) and returns where `role` stands against its budget (the declared one when given). */
  step(key: string, path: string | null, role: string, declaredTokens?: number): BudgetStep {
    const e = this.entries.get(key) ?? { role, offset: 0, seq: 0, used: 0, seen: new Map(), waste: newWasteState() };
    this.entries.set(key, e);
    if (path) {
      const r = readTrace(path, e.offset, e.seq);
      for (const ev of r.events) {
        if (ev.kind !== "usage") continue;
        const before = e.seen.get(ev.id) ?? 0;
        if (ev.work > before) {
          e.used += ev.work - before;
          e.seen.set(ev.id, ev.work);
        }
        if (e.seen.size > SEEN_MAX) e.seen.delete(e.seen.keys().next().value!);
      }
      observeWaste(e.waste, r.events);
      [e.offset, e.seq] = [r.offset, r.seq];
    }
    const v = budgetVerdict(role, e.used, declaredTokens);
    return { ...v, finding: budgetFinding(v) };
  }

  /** Tokens spent on polling by this worker so far. */
  wasted(key: string): number {
    const e = this.entries.get(key);
    return e ? wastedTokens(e.waste) : 0;
  }

  /** The worker ended: its entry goes, and its last total is returned. */
  close(key: string): { role: string; used: number; wasted: number } | null {
    const e = this.entries.get(key);
    this.entries.delete(key);
    return e ? { role: e.role, used: e.used, wasted: wastedTokens(e.waste) } : null;
  }
}
