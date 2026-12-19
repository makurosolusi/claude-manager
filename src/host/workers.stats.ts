import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { hostDir } from "./host.paths.ts";
import { ledgerTime, type LedgerLine } from "./workers.ledger.ts";

// Typical worker run time per role, measured from the terminal ledgers (`host/term/*.jsonl`): the gap between a
// worker's SubagentStart and its SubagentStop. Plain file reads (no host), so a CLI call can use it.

/** Only runs that ended within this window count. */
export const STATS_WINDOW_MS = 14 * 86_400_000;

export interface RoleStats { role: string; runs: number; medianMs: number; p90Ms: number }

/** Nearest-rank percentile of an ascending list. */
const pct = (sorted: number[], p: number) => sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)]!;

/** Durations (ms) per role from ledger lines: a start opens a run, the next stop of that agent closes it. */
export function runDurations(lines: LedgerLine[], now: number, windowMs = STATS_WINDOW_MS): Map<string, number[]> {
  const open = new Map<string, number>();
  const out = new Map<string, number[]>();
  for (const l of lines) {
    const id = l.agent_id;
    if (!id) continue;
    const t = ledgerTime(l);
    if (l.ev === "subagent_start") open.set(id, t);
    else if (l.ev === "subagent_stop" && l.agent_type) {
      const from = open.get(id);
      open.delete(id);
      if (!from || !t || t < from || now - t > windowMs) continue;
      out.set(l.agent_type, [...(out.get(l.agent_type) ?? []), t - from]);
    }
  }
  return out;
}

/** Median and p90 per role, most runs first. */
export function roleStats(durations: Map<string, number[]>): RoleStats[] {
  return [...durations]
    .map(([role, ds]) => {
      const s = ds.toSorted((a, b) => a - b);
      return { role, runs: s.length, medianMs: pct(s, 0.5), p90Ms: pct(s, 0.9) };
    })
    .sort((a, b) => b.runs - a.runs || a.role.localeCompare(b.role));
}

/** Stats over every terminal ledger of this host; an unreadable ledger is skipped and reported through `log`. */
export function hostRoleStats(now = Date.now(), dir = join(hostDir(), "term"), log: (line: string) => void = () => {}): RoleStats[] {
  let files: string[];
  try {
    files = readdirSync(dir).filter((f) => f.endsWith(".jsonl"));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error(`list terminal ledgers ${dir}: ${(err as Error).message}`, { cause: err });
  }
  const all = new Map<string, number[]>();
  for (const f of files) {
    const lines: LedgerLine[] = [];
    try {
      for (const raw of readFileSync(join(dir, f), "utf8").split("\n")) {
        if (!raw) continue;
        try {
          lines.push(JSON.parse(raw) as LedgerLine);
        } catch (err) {
          log(`worker stats: ${f} line skipped: ${(err as Error).message}`);
        }
      }
    } catch (err) {
      log(`worker stats: ledger ${f} skipped: ${(err as Error).message}`);
      continue;
    }
    for (const [role, ds] of runDurations(lines, now)) all.set(role, [...(all.get(role) ?? []), ...ds]);
  }
  return roleStats(all);
}

/** "median 3 min, p90 8 min" for one role. */
export function rangeText(s: RoleStats): string {
  const t = (ms: number) => (ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))}s` : `${Math.round(ms / 60_000)} min`);
  return `median ${t(s.medianMs)}, p90 ${t(s.p90Ms)}`;
}
