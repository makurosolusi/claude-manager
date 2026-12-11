import type { Server, ServerWebSocket } from "bun";
import { injectClient } from "./workspace.preview.client.ts";

// Proxy of one dev server (phase 4 decision 3): Host/Origin rewritten to the target, framing headers dropped,
// the client script injected into HTML, and a WebSocket pipe that keeps the subprotocol.

/** Where a dev server may listen: IPv4 first, then IPv6 (Vite binds to ::1 on some machines). */
const HOSTS = ["127.0.0.1", "[::1]"];
const UPSTREAM_WS_MS = 5000;
/** Largest request body forwarded to a dev server; above it the answer is 413. */
export const MAX_PROXY_BODY_BYTES = 50 * 1024 * 1024;
/** WebSocket close reasons are limited to 123 bytes by the protocol. */
const MAX_CLOSE_REASON_BYTES = 123;
const DROP_RESPONSE = ["content-encoding", "content-length", "x-frame-options", "transfer-encoding", "connection"];
const DROP_REQUEST = ["host", "origin", "referer", "connection", "upgrade", "content-length"];
/** Requests that mean the dev server hot-reloads on its own. */
export const HMR_PATH = /^\/(@vite\/|@react-refresh|_next\/|__webpack_hmr|webpack-dev-server|_nuxt\/|__nuxt|@id\/|\.vite\/)/;

export interface PipeData { up: WebSocket; early: (string | ArrayBuffer)[]; browser: ServerWebSocket<PipeData> | null; upClosed: CloseEvent | null }
const sendTo = (ws: ServerWebSocket<PipeData>, m: string | ArrayBuffer) => void (ws.readyState === 1 && ws.send(m));
export interface Proxy {
  fetch(req: Request, server: Server<PipeData>): Promise<Response | undefined>;
  websocket: { open(ws: ServerWebSocket<PipeData>): void; message(ws: ServerWebSocket<PipeData>, m: string | Buffer): void; close(ws: ServerWebSocket<PipeData>, code: number): void };
}

const stripFrameAncestors = (csp: string) => csp.split(";").map((d) => d.trim()).filter((d) => d && !/^frame-ancestors\b/i.test(d)).join("; ");

class BodyTooLarge extends Error {}

const closeCode = (c: number) => (c === 1000 || (c >= 3000 && c <= 4999) || [1001, 1002, 1003, 1007, 1008, 1009, 1010, 1011].includes(c) ? c : 1000);
const closeReason = (r: string) => Buffer.from(r).subarray(0, MAX_CLOSE_REASON_BYTES).toString();
const charsetOf = (type: string) => /charset=["']?([\w-]+)/i.exec(type)?.[1]?.toLowerCase() ?? "utf-8";

/** `target` is a dev server port; `onHmr` fires when a request shows it hot-reloads itself. */
export function createProxy(target: number, onHmr: () => void): Proxy {
  let host = 0; // index into HOSTS that last answered
  const origin = (h: string) => `http://${h}:${target}`;

  async function forward(req: Request, path: string): Promise<Response> {
    let last: unknown;
    if (Number(req.headers.get("content-length") ?? 0) > MAX_PROXY_BODY_BYTES) throw new BodyTooLarge();
    const body = req.method === "GET" || req.method === "HEAD" ? undefined : await req.arrayBuffer();
    if (body && body.byteLength > MAX_PROXY_BODY_BYTES) throw new BodyTooLarge();
    for (let i = 0; i < HOSTS.length; i++) {
      const h = HOSTS[(host + i) % HOSTS.length]!;
      const headers = new Headers(req.headers);
      for (const k of DROP_REQUEST) headers.delete(k);
      headers.set("host", `${h}:${target}`);
      if (req.headers.has("origin")) headers.set("origin", origin(h));
      if (req.headers.has("referer")) headers.set("referer", `${origin(h)}/`);
      try {
        const res = await fetch(`${origin(h)}${path}`, { method: req.method, headers, body, redirect: "manual" });
        host = (host + i) % HOSTS.length;
        return res;
      } catch (err) {
        last = err;
      }
    }
    throw new Error(`nothing is listening on port ${target}: ${(last as Error).message}`);
  }

  async function answer(req: Request, path: string): Promise<Response> {
    const res = await forward(req, path);
    const headers = new Headers(res.headers);
    for (const k of DROP_RESPONSE) headers.delete(k);
    const csp = headers.get("content-security-policy");
    if (csp) {
      const kept = stripFrameAncestors(csp);
      if (kept) headers.set("content-security-policy", kept);
      else headers.delete("content-security-policy");
    }
    const loc = headers.get("location");
    if (loc) headers.set("location", loc.replace(/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d+/, ""));
    if ((headers.get("content-type") ?? "").toLowerCase().includes("text/html") && req.method !== "HEAD") {
      const type = headers.get("content-type") ?? "";
      const html = new TextDecoder(charsetOf(type)).decode(await res.arrayBuffer());
      headers.set("content-type", type.replace(/charset=["']?[\w-]+["']?/i, "charset=utf-8")); // re-encoded as UTF-8 below
      return new Response(injectClient(html), { status: res.status, headers });
    }
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
  }

  /** Opens the upstream socket first, so the client's subprotocol is the one the dev server chose. */
  function openUpstream(req: Request, path: string, h: string): Promise<WebSocket> {
    const protocols = (req.headers.get("sec-websocket-protocol") ?? "").split(",").map((p) => p.trim()).filter(Boolean);
    const up = new WebSocket(`ws://${h}:${target}${path}`, { protocols, headers: { host: `${h}:${target}`, origin: origin(h) } } as unknown as string[]);
    up.binaryType = "arraybuffer";
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => (up.close(), reject(new Error("timed out"))), UPSTREAM_WS_MS);
      up.onopen = () => (clearTimeout(timer), resolve(up));
      up.onerror = () => (clearTimeout(timer), reject(new Error("refused")));
    });
  }

  return {
    async fetch(req, server) {
      const url = new URL(req.url);
      const path = url.pathname + url.search;
      if (HMR_PATH.test(url.pathname)) onHmr();
      if (req.headers.get("upgrade")?.toLowerCase() !== "websocket") {
        try {
          return await answer(req, path);
        } catch (err) {
          if (err instanceof BodyTooLarge) return new Response(`Preview: request body is over ${MAX_PROXY_BODY_BYTES} bytes`, { status: 413 });
          return new Response(`Preview: ${(err as Error).message}`, { status: 502, headers: { "content-type": "text/plain; charset=utf-8" } });
        }
      }
      let up: WebSocket | undefined;
      for (let i = 0; i < HOSTS.length && !up; i++) up = await openUpstream(req, path, HOSTS[(host + i) % HOSTS.length]!).catch(() => undefined);
      if (!up) return new Response(`Preview: the dev server on port ${target} refused the WebSocket`, { status: 502 });
      const headers = up.protocol ? { "sec-websocket-protocol": up.protocol } : undefined;
      const early: PipeData["early"] = []; // frames the dev server sends before the browser side is open
      const data: PipeData = { up, early, browser: null, upClosed: null };
      up.onmessage = (e) => (data.browser ? sendTo(data.browser, e.data as string | ArrayBuffer) : early.push(e.data as string | ArrayBuffer));
      up.onclose = (e) => (data.browser ? data.browser.close(closeCode(e.code), closeReason(e.reason)) : (data.upClosed = e));
      if (server.upgrade(req, { data, headers })) return undefined;
      up.close();
      return new Response("Preview: WebSocket upgrade failed", { status: 400 });
    },
    websocket: {
      open(ws) {
        const d = ws.data;
        d.browser = ws;
        for (const m of d.early) sendTo(ws, m);
        d.early.length = 0;
        if (d.upClosed) ws.close(closeCode(d.upClosed.code), closeReason(d.upClosed.reason));
      },
      message: (ws, m) => void (ws.data.up.readyState === WebSocket.OPEN && ws.data.up.send(typeof m === "string" ? m : new Uint8Array(m))),
      close: (ws, code) => ws.data.up.close(closeCode(code)),
    },
  };
}
