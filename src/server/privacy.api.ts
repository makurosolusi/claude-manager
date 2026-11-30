import type { ApiModule } from "./api.routes.ts";
import { recordPrivacy } from "./dashboard.registry.ts";
import { isPrivacy,setPrivacy } from "./privacy.state.ts";
import { checkWrite } from "./write.guard.ts";

// GET /api/privacy and PUT /api/privacy { on }: the privacy-mode switch of this dashboard process (not saved to config;
// start with --privacy or config "dashboardPrivacy" to begin in privacy mode).

export const PRIVACY_PATH = "/api/privacy";
const clean = (p: string) => p.replace(/\/+$/, "") || "/";
const NO_STORE = { "Cache-Control": "no-store" };
const HTTP_BAD_REQUEST = 400;

/** GET /api/privacy and PUT /api/privacy body and answer. */
export interface PrivacyView { on: boolean }

export const privacyModule: ApiModule = {
  matches: (p) => clean(p) === PRIVACY_PATH,
  isWrite: (method, p) => method === "PUT" && clean(p) === PRIVACY_PATH,
  read: () => Response.json({ on: isPrivacy() } satisfies PrivacyView, { headers: NO_STORE }),
  write: async (req, _db, _pathname, session, port) => {
    const checked = await checkWrite(req, { ...session, port, isWriteRoute: true });
    if (!checked.ok) return checked.res;
    const on = (checked.body as { on?: unknown } | null)?.on;
    if (typeof on !== "boolean") return Response.json({ error: "Could not change privacy mode. The body must be {\"on\": true} or {\"on\": false}. Send it again with a boolean." }, { status: HTTP_BAD_REQUEST });
    setPrivacy(on);
    recordPrivacy(on);
    return Response.json({ on } satisfies PrivacyView, { headers: NO_STORE });
  },
};
