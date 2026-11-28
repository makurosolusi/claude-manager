import type { Database } from "bun:sqlite";
import { isAgentsPath, routeAgents } from "./agents.api.ts";
import { isAgentsWriteRoute, routeAgentsWrite } from "./agents.write.api.ts";
import { isApprovalsPath, isApprovalsWriteRoute, routeApprovalsRead, routeApprovalsWrite } from "./approvals.api.ts";
import { brainModule } from "./brain.api.ts";
import { isDevicesPath, isDevicesWriteRoute, routeDevicesRead, routeDevicesWrite } from "./devices.api.ts";
import { isMachinePath, routeMachineRead, routeMachineWrite } from "./machine.api.ts";
import { isManagersPath, isManagersWriteRoute, routeManagersRead, routeManagersWrite } from "./managers.api.ts";
import { isPolicyPath, routePolicyRead } from "./policy.api.ts";
import { policyRequestsModule } from "./policy.requests.api.ts";
import { isPolicyWriteRoute, routePolicyWrite } from "./policy.write.api.ts";
import { isProjectsPath, isProjectsWriteRoute, routeProjectsRead, routeProjectsWrite } from "./projects.api.ts";
import { isSessionsPath, isSessionsWriteRoute, routeSessionsRead, routeSessionsWrite } from "./sessions.api.ts";
import { isTiersPath, isTiersWriteRoute, routeTiersRead, routeTiersWrite } from "./tiers.api.ts";
import { workersModule } from "./workers.api.ts";
import type { WriteSession } from "./write.guard.ts";

/** An async /api module: GET goes to `read`, a write method to `write` (after the Host guard in dashboard.api.ts). */
export interface ApiModule {
  matches(pathname: string): boolean;
  isWrite(method: string, pathname: string): boolean;
  read(db: Database, url: URL): Response | Promise<Response> | undefined;
  write(req: Request, db: Database, pathname: string, session: WriteSession, port: number): Promise<Response>;
}

export const API_MODULES: readonly ApiModule[] = [
  { matches: isAgentsPath, isWrite: isAgentsWriteRoute, read: (db, url) => routeAgents(db, url.pathname), write: routeAgentsWrite },
  { matches: isTiersPath, isWrite: isTiersWriteRoute, read: (db, url) => routeTiersRead(db, url.pathname), write: (req, _db, p, s, port) => routeTiersWrite(req, p, s, port) },
  policyRequestsModule, // before the policy module, whose /api/policy/* prefix would swallow /api/policy/requests
  { matches: isPolicyPath, isWrite: isPolicyWriteRoute, read: routePolicyRead, write: routePolicyWrite },
  { matches: isProjectsPath, isWrite: isProjectsWriteRoute, read: routeProjectsRead, write: routeProjectsWrite },
  { matches: isSessionsPath, isWrite: isSessionsWriteRoute, read: routeSessionsRead, write: routeSessionsWrite },
  { matches: isMachinePath, isWrite: () => false, read: (db, url) => routeMachineRead(db, url), write: routeMachineWrite },
  { matches: isDevicesPath, isWrite: isDevicesWriteRoute, read: (_db, url) => routeDevicesRead(url), write: (req, _db, p, s, port) => routeDevicesWrite(req, p, s, port) },
  workersModule, // before the managers module, whose /api/managers/* prefix would swallow /api/managers/:id/workers
  brainModule, // before the managers module, whose /api/managers/* prefix would swallow /api/managers/:id/checkpoint
  { matches: isManagersPath, isWrite: isManagersWriteRoute, read: routeManagersRead, write: routeManagersWrite },
  { matches: isApprovalsPath, isWrite: isApprovalsWriteRoute, read: routeApprovalsRead, write: routeApprovalsWrite },
];

/** True when method + path is any module's write route. */
export const isWriteRoute = (method: string, pathname: string) => API_MODULES.some((m) => m.isWrite(method, pathname));
