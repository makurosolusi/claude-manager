import type { ApiModule } from "./api.routes.ts";
import { outsideKeysState } from "./keys.child.ts";
import { fail, STATUS, trim } from "./policy.api.ts";

// GET /api/shortcuts/outside : whether this dashboard hears the voice keys in other apps, and which keys it cannot have
// (OutsideKeysState). Read-only, works on a read-only dashboard.

export const SHORTCUTS_OUTSIDE_PATH = "/api/shortcuts/outside";

export const shortcutsOutsideModule: ApiModule = {
  matches: (p) => trim(p) === SHORTCUTS_OUTSIDE_PATH,
  isWrite: () => false,
  read: () => Response.json(outsideKeysState()),
  write: async () => fail(STATUS.notFound, "not found"),
};
