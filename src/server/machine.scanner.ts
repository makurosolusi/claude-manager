import { basename, resolve } from "node:path";
import { classify, type ClassifyContext } from "../machine/orphans.ts";
import { scanProcesses } from "../machine/process.context.ts";
import { listPsRows, type PsRow, type RowsResult } from "../machine/process.scan.ts";
import type { MachineResponse } from "./machine.api.ts";
import type { ProcClass, ProcRow } from "./machine.types.ts";

// The cached process scan behind GET /api/machine/processes (split out of machine.api.ts for its line limit).

/** A scan is reused for this long, so polling clients don't fork `ps` on every refresh. */
export const MACHINE_CACHE_MS = 10_000;

/** Classes counted as Claude Code processes, and as manager-owned, in the totals. */
const CLAUDE_CLASSES: readonly ProcClass[] = ["manager", "manager-leftover", "interactive", "claude-detached"];
const MANAGER_CLASSES: readonly ProcClass[] = ["manager", "manager-child"];

const classifyRows = (rows: PsRow[]) => scanProcesses({ rows: async () => rows });

/** This process, its parent and the paths a stray bun must mention to count as ours (checkout; the compiled binary when not running under bun). */
export function selfContext(): ClassifyContext {
  const installed = basename(process.execPath).startsWith("bun") ? [] : [process.execPath];
  return { selfPid: process.pid, selfPpid: process.ppid, roots: [resolve(import.meta.dir, "../.."), ...installed] };
}

/** Injectable pieces so tests don't run `ps` or wait on the clock. One `ps` listing feeds both the orphans and the §6 rows. */
export interface ScannerDeps {
  scan?: () => Promise<RowsResult>;
  procs?: (rows: PsRow[]) => Promise<ProcRow[]>;
  now?: () => number;
  ctx?: () => ClassifyContext;
  ttlMs?: number;
}

/** A cached scan; `clear()` drops the cache (after a kill). */
export type MachineScanner = (() => Promise<MachineResponse>) & { clear(): void };

const sumMb = (rows: ProcRow[], keep: (r: ProcRow) => boolean) => rows.filter(keep).reduce((s, r) => s + r.rssMb, 0);

/** A scan function that caches its answer (and a scan in flight) for `ttlMs`. */
export function createMachineScanner({ scan = listPsRows, procs = classifyRows, now = Date.now, ctx = selfContext, ttlMs = MACHINE_CACHE_MS }: ScannerDeps = {}): MachineScanner {
  let cached: { at: number; value: Promise<MachineResponse> } | undefined;
  const run = async (at: number): Promise<MachineResponse> => {
    const r = await scan();
    let rows: ProcRow[] = [];
    let error = r.error;
    try {
      rows = await procs(r.rows);
    } catch (err) {
      error ??= `process classify: ${err instanceof Error ? err.message : String(err)}`;
    }
    const c = classify(r.rows, ctx());
    const totals = {
      ...c.totals,
      claudeRssMb: sumMb(rows, (x) => CLAUDE_CLASSES.includes(x.cls)),
      managerRssMb: sumMb(rows, (x) => MANAGER_CLASSES.includes(x.cls)),
      leftoverRssMb: sumMb(rows, (x) => x.killable),
    };
    return { supported: r.supported, ...c, procs: rows, totals, scannedAt: new Date(at).toISOString(), ...(error ? { error } : {}) };
  };
  const get = () => {
    const t = now();
    if (!cached || t - cached.at >= ttlMs || t < cached.at) cached = { at: t, value: run(t) };
    return cached.value;
  };
  return Object.assign(get, { clear: () => { cached = undefined; } });
}
