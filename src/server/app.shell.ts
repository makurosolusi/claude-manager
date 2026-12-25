import { get } from "node:http";
import type { Server } from "bun";
import { checkPage, isLoopbackRequest, type Access } from "./access.guard.ts";
import { deviceOf, wasPaired } from "./devices.store.ts";
import { viewBoot, withBootTag } from "./view.boot.ts";

// The app's page ("/") behind the access gate. Bun serves a bundled HTML import only from `routes`, before any code of ours
// runs, so an unpaired device used to get the whole app and an error in every component. The bundle now sits on a random path
// and "/" answers with its HTML after the gate said yes. The script and style files it links stay public, as before: they are
// the published program and hold no data.

export type ShellRoute = (req: Request, server: Server<unknown>) => Promise<Response>;

/** Reads the bundled HTML from this server itself. node:http and not fetch: fetch would send it through an HTTP_PROXY set in the environment. */
function readShell(host: string, port: number, path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const fail = (why: string, cause?: unknown) => reject(new Error(`read the dashboard page from ${host}:${port}: ${why}`, { cause }));
    get({ host, port, path }, (res) => {
      let html = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => (html += chunk));
      res.on("error", (err) => fail(err.message, err));
      res.on("end", () => (res.statusCode === 200 ? resolve(html) : fail(`HTTP ${res.statusCode}`)));
    }).on("error", (err) => fail(err.message, err));
  });
}

/** The routes that serve `bundle` as "/" to loopback, the owner's tunnel and paired devices; anyone else gets the pair page or the "address isn't set up" page. */
export function appShell(bundle: Bun.HTMLBundle, access: Access): Record<string, Bun.HTMLBundle | ShellRoute> {
  const path = `/_shell/${crypto.randomUUID()}`;
  const host = access.bind === "0.0.0.0" ? "127.0.0.1" : access.bind === "::" ? "::1" : access.bind;
  let shell: Promise<string> | undefined;
  return {
    [path]: bundle,
    "/": async (req, server) => {
      const ip = server.requestIP(req)?.address ?? "";
      const refused = checkPage(req, ip, access, (r) => deviceOf(r) !== null, wasPaired);
      if (refused) return refused;
      shell ??= readShell(host, server.port ?? access.port, path);
      try {
        // no-cache: the browser asks again on every load, so a removed device never opens a stored copy.
        // frame-ancestors: no other website can show the dashboard in a frame and trick the owner into clicking there. A copy of the
        // dashboard still opens in the preview: its proxy drops this rule (workspace.preview.proxy.ts).
        const here = isLoopbackRequest(req, ip, server.port ?? access.port);
        const html = withBootTag(await shell, viewBoot(deviceOf(req)?.id, here)); // per request: the cached page is for everyone
        return new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache", "content-security-policy": "frame-ancestors 'self'" } });
      } catch (err) {
        shell = undefined; // the next load tries again
        console.error(`dashboard: ${(err as Error).message}`);
        return new Response("The dashboard could not load its page. Reload to try again.", { status: 500 });
      }
    },
  };
}
