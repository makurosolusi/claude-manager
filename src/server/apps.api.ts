import { scanApps } from "../machine/apps.scan.ts";
import type { ApiModule } from "./api.routes.ts";
import type { AppsView } from "./machine.types.ts";
import { fail, trim } from "./policy.api.ts";
import { isPrivacy } from "./privacy.state.ts";
import { checkRead } from "./write.guard.ts";

// GET /api/machine/apps: which apps use the memory and which of them could be closed (read-only; nothing here closes anything).
// A manager reads it too (`machine apps`, so it can tell the owner what to close); privacy mode answers with an empty list instead of reading the apps.

export const APPS_PATH = "/api/machine/apps";
const FORBIDDEN = 403;
const NO_STORE = { "Cache-Control": "no-store" };

const hidden = (): AppsView => ({ supported: true, apps: [], availableBytes: 0, cap: 1, ratio: 1, activitySince: null, metric: "footprint", scannedAt: new Date().toISOString(), privacy: true });

/** The module; the scan is injectable for tests. */
export function makeAppsModule(scan: () => Promise<AppsView> = scanApps): ApiModule {
  return {
    matches: (p) => trim(p) === APPS_PATH,
    isWrite: () => false,
    read: async (_db, _url, req, session) => {
      const refused = checkRead(req, session);
      if (refused) return refused;
      return Response.json(isPrivacy() ? hidden() : await scan(), { headers: NO_STORE });
    },
    write: async () => fail(FORBIDDEN, "read-only endpoint"),
  };
}

export const appsModule: ApiModule = makeAppsModule();
