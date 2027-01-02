import type { Database } from "bun:sqlite";
import { knownProjects } from "../claude/claude.projects.ts";
import { previewCleanup, runCleanup } from "../machine/cleanup.service.ts";
import type { ClaudeProject } from "./claude.types.ts";
import type { ClaudeSummary, Orphan } from "../machine/orphans.ts";
import { killTargets } from "../machine/process.kill.ts";
import { getSystem } from "../machine/system.stats.ts";
import { trash } from "../machine/trash.store.ts";
import { usageJob } from "../machine/usage.job.ts";
import type { ApiModule } from "./api.routes.ts";
import { isMachineWriteRoute, machineError, routeMachineWrite } from "./machine.write.api.ts";
import { createMachineScanner, type MachineScanner } from "./machine.scanner.ts";
import { machineHistory } from "./machine.history.ts";
import { machineNow } from "./machine.now.ts";
import type { CleanupId, CleanupPreview, CleanupResult, KillResult, KillTarget, MachineNow, ProcRow, RestoreResult, SystemView, TrashItemId, TrashView, UsageView } from "./machine.types.ts";
import { fail, STATUS, trim } from "./policy.api.ts";
import { isPrivacy } from "./privacy.state.ts";
import { privateMachine } from "./machine.privacy.ts";

// Machine page (PLAN/18 §4): GET routes here, POST/DELETE in machine.write.api.ts. Reads work in read-only mode and only
// answer from caches or cheap samples; a disk scan never blocks a route.

export const MACHINE_PREFIX = "/api/machine";
const READ_PATHS = new Set(["system", "now", "processes", "usage", "trash", "history"].map((p) => `${MACHINE_PREFIX}/${p}`));
const NO_STORE = { "Cache-Control": "no-store" };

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
  /** Privacy mode: the lists above are empty on purpose and the page shows "Hidden in privacy mode". */
  privacy?: true;
}

/** True for every /api/machine path (unknown ones answer 404 here). */
export const isMachinePath = (pathname: string) => trim(pathname) === MACHINE_PREFIX || trim(pathname).startsWith(`${MACHINE_PREFIX}/`);

/** The known projects, from the db the route was given. */
export interface ProjectsDep { projects: () => ClaudeProject[] }

/** Everything the machine routes call; tests inject fakes. */
export interface MachineDeps {
  system: () => Promise<SystemView>;
  processes: MachineScanner;
  /** GET /api/machine/now (machine.now.ts), unless a test gives its own. */
  now?: (chat: string | null) => Promise<MachineNow>;
  usage: { view(projects?: ProjectsDep["projects"]): UsageView; start(projects?: ProjectsDep["projects"]): UsageView };
  trash: { view(): Promise<TrashView>; restore(batch: string): Promise<RestoreResult>; empty(batch: string, keep?: TrashItemId): Promise<TrashView> };
  /** `ctx.projects` reads the server's db (retention R needs every known project). */
  preview: (item: CleanupId, olderThanDays: number | undefined, ctx: ProjectsDep) => Promise<CleanupPreview>;
  run: (planId: string, ctx: ProjectsDep) => Promise<CleanupResult>;
  kill: (targets: KillTarget[]) => Promise<KillResult[]>;
}

async function routeRead(deps: MachineDeps, path: string, query: URLSearchParams, ctx: ProjectsDep): Promise<Response> {
  if (!READ_PATHS.has(path)) return fail(STATUS.notFound, `unknown endpoint ${path}`);
  try {
    const name = path.slice(MACHINE_PREFIX.length + 1);
    const body = name === "system" ? await deps.system() : name === "now" ? await (deps.now ?? machineNow)(query.get("chat")) : name === "processes" ? (isPrivacy() ? privateMachine() : await deps.processes()) : name === "usage" ? deps.usage.view(ctx.projects) : name === "history" ? machineHistory() : await deps.trash.view();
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
    read: (db: Database, url: URL) => routeRead(deps, trim(url.pathname), url.searchParams, { projects: () => knownProjects(db) }),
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
