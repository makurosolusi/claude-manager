import type { Server } from "bun";
import { checkPage, isLoopbackRequest, type Access } from "./access.guard.ts";
import { APP_PREFIX, serveApp } from "./app.assets.ts";
import { deviceOf, wasPaired } from "./devices.store.ts";
import { viewBoot, withBootTag } from "./view.boot.ts";

// The app's page ("/") behind the access gate: it answers with the bundle's HTML only after the gate said yes, so an unpaired
// device gets no app. The script and style files it links (app.assets.ts) stay public: they are the published program and hold
// no data.

export type ShellRoute = (req: Request, server: Server<unknown>) => Promise<Response>;

/** The routes that serve `page` as "/" to loopback, the owner's tunnel and paired devices; anyone else gets the pair page or the "address isn't set up" page. */
export function appShell(page: () => Promise<string>, access: Access): Record<string, ShellRoute> {
  let shell: Promise<string> | undefined;
  return {
    [`${APP_PREFIX}*`]: serveApp,
    "/": async (req, server) => {
      const ip = server.requestIP(req)?.address ?? "";
      const refused = checkPage(req, ip, access, (r) => deviceOf(r) !== null, wasPaired);
      if (refused) return refused;
      try {
        // no-cache: the browser asks again on every load, so a removed device never opens a stored copy.
        // frame-ancestors: no other website can show the dashboard in a frame and trick the owner into clicking there. A copy of the
        // dashboard still opens in the preview: its proxy drops this rule (workspace.preview.proxy.ts).
        const here = isLoopbackRequest(req, ip, server.port ?? access.port);
        const html = withBootTag(await (shell ??= page()), viewBoot(deviceOf(req)?.id, here)); // per request: the cached page is for everyone
        return new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache", "content-security-policy": "frame-ancestors 'self'" } });
      } catch (err) {
        shell = undefined; // the next load tries again
        console.error(`dashboard: load the page: ${(err as Error).message}`);
        return new Response("The dashboard could not load its page. Reload to try again.", { status: 500 });
      }
    },
  };
}
