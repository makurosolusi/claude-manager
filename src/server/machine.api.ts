import type { Database } from "bun:sqlite";
import { basename, resolve } from "node:path";
import { knownProjects } from "../claude/claude.projects.ts";
import { previewCleanup, runCleanup } from "../machine/cleanup.service.ts";
import type { ClaudeProject } from "./claude.types.ts";
import { classify, type ClaudeSummary, type ClassifyContext, type Orphan } from "../machine/orphans.ts";
import { scanProcesses } from "../machine/process.context.ts";
import { killTargets } from "../machine/process.kill.ts";
import { listPsRows, type PsRow, type RowsResult } from "../machine/process.scan.ts";
import { getSystem } from "../machine/system.stats.ts";
import { trash } from "../machine/trash.store.ts";
import { usageJob } from "../machine/usage.job.ts";
import type { ApiModule } from "./api.routes.ts";
import { isMachineWriteRoute, machineError, routeMachineWrite } from "./machine.write.api.ts";
import type { CleanupId, CleanupPreview, CleanupResult, KillResult, KillTarget, ProcClass, ProcRow, RestoreResult, SystemView, TrashView, UsageView } from "./machine.types.ts";
import { fail, STATUS, trim } from "./policy.api.ts";

// Machine page (PLAN/18 §4): GET routes here, POST/DELETE in machine.write.api.ts. Reads work in read-only mode and only
// answer from caches or cheap samples; a disk scan never blocks a route.

export const MACHINE_PREFIX = "/api/machine";
const READ_PATHS = new Set(["system", "processes", "usage", "trash"].map((p) => `${MACHINE_PREFIX}/${p}`));
/** A scan is reused for this long, so polling clients don't fork `ps` on every refresh. */
export const MACHINE_CACHE_MS = 10_000;
const NO_STORE = { "Cache-Control": "no-store" };

/** Classes counted as Claude Code processes, and as manager-owned, in the totals. */
const CLAUDE_CLASSES: readonly ProcClass[] = ["manager", "manager-leftover", "interactive", "claude-detached"];
const MANAGER_CLASSES: readonly ProcClass[] = ["manager", "manager-child"];

/** GET /api/machine/processes (also the Overview card). */
export interface MachineResponse {
  supported: boolean;
  orphans: Orphan[];
  claude: ClaudeSummary;
  /** Every classified process of this user (§6). */
  procs: ProcRow[];
  totals: { orphans: number; orphanRssMb: number; claudeRssMb: number; managerRssMb: number; leftoverRssMb: number };
  scannedAt: string;
  error?: string;
}

const classifyRows = (rows: PsRow[]) => scanProcesses({ rows: async () => rows });

/** True for every /api/machine path (unknown ones answer 404 here). */
export const isMachinePath = (pathname: string) => trim(pathname) === MACHINE_PREFIX || trim(pathname).startsWith(`${MACHINE_PREFIX}/`);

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

/** The known projects, from the db the route was given. */
export interface ProjectsDep { projects: () => ClaudeProject[] }

/** Everything the machine routes call; tests inject fakes. */
export interface MachineDeps {
  system: () => Promise<SystemView>;
  processes: MachineScanner;
  usage: { view(): UsageView; start(): UsageView };
  trash: { view(): Promise<TrashView>; restore(batch: string): Promise<RestoreResult>; empty(batch: string): Promise<TrashView> };
  /** `ctx.projects` reads the server's db (retention R needs every known project). */
  preview: (item: CleanupId, olderThanDays: number | undefined, ctx: ProjectsDep) => Promise<CleanupPreview>;
  run: (planId: string, ctx: ProjectsDep) => Promise<CleanupResult>;
  kill: (targets: KillTarget[]) => Promise<KillResult[]>;
}

async function routeRead(deps: MachineDeps, path: string): Promise<Response> {
  if (!READ_PATHS.has(path)) return fail(STATUS.notFound, `unknown endpoint ${path}`);
  try {
    const name = path.slice(MACHINE_PREFIX.length + 1);
    const body = name === "system" ? await deps.system() : name === "processes" ? await deps.processes() : name === "usage" ? deps.usage.view() : await deps.trash.view();
    return Response.json(body, { headers: NO_STORE });
  } catch (err) {
    return machineError(err, `GET ${path}`);
  }
}

/** The /api/machine module with its services injectable. */
export function makeMachineModule(deps: MachineDeps): ApiModule {
  return {
    matches: isMachinePath,
    isWrite: isMachineWriteRoute,
    read: (_db: Database, url: URL) => routeRead(deps, trim(url.pathname)),
    write: (req, db, pathname, session, port) => routeMachineWrite(req, trim(pathname), session, port, deps, { projects: () => knownProjects(db) }),
  };
}

const defaultScanner = createMachineScanner();

export const machineModule: ApiModule = makeMachineModule({
  system: () => getSystem(),
  processes: defaultScanner,
  usage: usageJob,
  trash,
  preview: previewCleanup,
  run: runCleanup,
  kill: killTargets,
});
