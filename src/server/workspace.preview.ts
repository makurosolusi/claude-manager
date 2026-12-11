import { statSync } from "node:fs";
import { createConnection } from "node:net";
import { join } from "node:path";
import { isTunnelOrigin, isTunnelRequest, LOCAL_HOSTS } from "./write.guard.ts";
import { allowlists, checkAccess, hostOf } from "./access.guard.ts";
import { CliError } from "../cli.error.ts";
import { detect, readScripts, staticEntryOf } from "./workspace.detect.ts";
import { CLIENT_PATH, CLIENT_SOURCE, EVENTS_PATH, injectClient } from "./workspace.preview.client.ts";
import { createProxy, type PipeData } from "./workspace.preview.proxy.ts";
import { confine, touchesGit } from "./workspace.path.ts";
import { watchRoot } from "./workspace.watch.ts";

// Web preview of a project (phase 4 decisions 2, 3, 5): one Bun.serve per target on a random port, so the page has
// its own origin. It serves a project folder or proxies a dev server, and tells the page to reload when files change.

export interface PreviewInfo { id: string; kind: "static" | "port"; target: number | null; port: number; state: "up" | "down"; hmr: boolean }
export type PreviewSpec = { kind: "static" } | { kind: "port"; port: number };

/** The preview listener answers on loopback only while phone development is on hold. */
const BIND = "127.0.0.1";
const PROBE_MS = 1000;
const NO_ACCESS = { allowedHosts: [], allowedOrigins: [] };
const noStore = { "cache-control": "no-store" };
const text = (status: number, body: string) => new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8", ...noStore } });

interface Entry { info: PreviewInfo; root: string; key: string; server: { stop(force?: boolean): unknown }; streams: Set<ReadableStreamDefaultController<string>>; off: () => void }

/** True when something accepts a TCP connection on 127.0.0.1 or ::1 at `port` within a second. */
export function listening(port: number): Promise<boolean> {
  const one = (host: string) => new Promise<boolean>((resolve) => {
    const s = createConnection({ port, host });
    const done = (ok: boolean) => (s.destroy(), resolve(ok));
    s.setTimeout(PROBE_MS, () => done(false));
    s.once("connect", () => done(true));
    s.once("error", () => done(false));
  });
  return one("127.0.0.1").then((ok) => ok || one("::1"));
}

export function createPreviewRegistry(bind: string = BIND, watch: typeof watchRoot = watchRoot) {
  const entries = new Map<string, Entry>();

  function staticResponse(root: string, pathname: string, search: string): Response | Promise<Response> {
    let rel: string;
    try {
      rel = decodeURIComponent(pathname).replace(/^\/+/, "");
    } catch {
      return text(400, "Preview: bad path");
    }
    if (touchesGit(rel)) return text(404, "Preview: not found");
    let file: string;
    try {
      file = confine(root, rel, false);
    } catch (err) {
      return text(err instanceof CliError ? 403 : 500, `Preview: ${(err as Error).message}`);
    }
    let st: ReturnType<typeof statSync> | null = null;
    try {
      st = statSync(file);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT" && (err as NodeJS.ErrnoException).code !== "ENOTDIR") return text(500, `Preview: ${(err as Error).message}`);
    }
    if (st?.isDirectory()) {
      if (!pathname.endsWith("/")) return new Response(null, { status: 308, headers: { location: `/${pathname.replace(/^\/+/, "")}/${search}` } });
      file = join(file, "index.html");
      if (rel === "" && !Bun.file(file).size) {
        const entry = staticEntryOf(root); // no index.html at the top: open the one detect found
        if (entry) return new Response(null, { status: 302, headers: { location: `/${entry}` } });
      }
    } else if (!st) {
      return text(404, "Preview: not found");
    }
    return serveFile(file);
  }

  async function serveFile(file: string): Promise<Response> {
    const f = Bun.file(file);
    if (!(await f.exists())) return text(404, "Preview: not found");
    if (!f.type.startsWith("text/html")) return new Response(f, { headers: noStore });
    return new Response(injectClient(await f.text()), { headers: { "content-type": "text/html; charset=utf-8", ...noStore } });
  }

  function events(e: Entry): Response {
    let c: ReadableStreamDefaultController<string>;
    const body = new ReadableStream<string>({
      start(ctrl) {
        c = ctrl;
        e.streams.add(ctrl);
        ctrl.enqueue(": cm preview\n\n");
      },
      cancel: () => void e.streams.delete(c),
    });
    return new Response(body.pipeThrough(new TextEncoderStream()), { headers: { "content-type": "text/event-stream", ...noStore } });
  }

  /** `dashboardPort` is the dashboard's own port: its page may call the preview, no other website may. */
  function start(root: string, spec: PreviewSpec, dashboardPort?: number): PreviewInfo {
    const key = `${root}\0${spec.kind === "port" ? spec.port : "static"}`;
    const had = [...entries.values()].find((e) => e.key === key);
    if (had) return { ...had.info };
    const id = `pv-${crypto.randomUUID().slice(0, 8)}`;
    const info: PreviewInfo = { id, kind: spec.kind, target: spec.kind === "port" ? spec.port : null, port: 0, state: "up", hmr: spec.kind === "port" && readScripts(root).some((s) => s.hmr) };
    const proxy = spec.kind === "port" ? createProxy(spec.port, () => void (info.hmr = true)) : null;
    const entry = { info, root, key, streams: new Set(), off: () => {} } as unknown as Entry;
    const server = Bun.serve<PipeData>({
      hostname: bind,
      port: 0,
      idleTimeout: 0, // SSE and dev-server long polls are quiet for long stretches
      async fetch(req, srv) {
        const own = allowlists(NO_ACCESS, bind, srv.port ?? 0);
        // The Host check also guards a loopback bind: it is what stops DNS rebinding. No device is ever accepted here.
        const peer = srv.requestIP(req)?.address ?? "";
        if (!own.hosts.includes(hostOf(req)) && !isTunnelRequest(req, peer)) return text(403, "forbidden host");
        // CSRF and cross-site WebSocket: a website must not drive the dev server (or its proxied sockets) through this port.
        const origin = req.headers.get("origin");
        const okOrigins = [srv.port, dashboardPort].flatMap((p) => (p === undefined ? [] : LOCAL_HOSTS.map((h) => `http://${h}:${p}`)));
        if ((origin !== null && !okOrigins.includes(origin) && !isTunnelOrigin(req, origin, peer)) || req.headers.get("sec-fetch-site") === "cross-site") return text(403, "forbidden origin");
        const denied = checkAccess(req, peer, own, () => false);
        if (denied) return denied;
        const { pathname } = new URL(req.url);
        if (pathname === CLIENT_PATH) return new Response(CLIENT_SOURCE, { headers: { "content-type": "text/javascript; charset=utf-8", ...noStore } });
        if (pathname === EVENTS_PATH) return events(entry);
        if (proxy) return proxy.fetch(req, srv);
        return req.method === "GET" || req.method === "HEAD" ? staticResponse(root, pathname, new URL(req.url).search) : text(405, "Preview: method not allowed");
      },
      websocket: proxy?.websocket ?? { open: (ws) => ws.close(), message: () => {} },
    });
    info.port = server.port ?? 0;
    entry.server = server;
    entry.off = watch(root, () => {
      if (info.kind === "port" && info.hmr) return;
      for (const c of entry.streams) c.enqueue("event: reload\ndata: 1\n\n");
    });
    entries.set(id, entry);
    return { ...info };
  }

  async function list(root: string): Promise<PreviewInfo[]> {
    const mine = [...entries.values()].filter((e) => e.root === root);
    return Promise.all(mine.map(async (e) => ({ ...e.info, state: e.info.target === null || (await listening(e.info.target)) ? ("up" as const) : ("down" as const) })));
  }

  function close(id: string, root?: string): boolean {
    const e = entries.get(id);
    if (!e || (root !== undefined && e.root !== root)) return false;
    entries.delete(id);
    e.off();
    for (const c of e.streams) c.close();
    void e.server.stop(true);
    return true;
  }

  return {
    start,
    list,
    close,
    detect,
    /** True for the listener ports of previews, which must not be previewed themselves. */
    owns: (port: number) => [...entries.values()].some((e) => e.info.port === port),
    stopAll: () => [...entries.keys()].forEach((id) => close(id)),
  };
}

export type PreviewRegistry = ReturnType<typeof createPreviewRegistry>;

/** The dashboard's registry; the SIGINT handler calls `stopAll()`. */
export const previews = createPreviewRegistry();
export const stopAll = () => previews.stopAll();
