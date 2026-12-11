import { timingSafeEqual } from "node:crypto";
import { hostLabels } from "../nodes/remotes.names.ts";
import { callerOfRequest, hostOf, LOOPBACK_IPS, PROXY_HEADERS, requestInfo, type Access } from "./access.guard.ts";

export const MAX_BODY_BYTES = 64 * 1024;
export const TOKEN_HEADER = "x-cm-token";
const ORIGIN_HEADER = "origin";
const FETCH_SITE_HEADER = "sec-fetch-site";
const SAME_ORIGIN = "same-origin";
const JSON_TYPE = "application/json";
const TOKEN_BYTES = 32;
/** Loopback host names the dashboard answers to (Host allowlist) and accepts as write Origin. */
export const LOCAL_HOSTS = ["127.0.0.1", "localhost"];
const WRITE_METHODS = ["POST", "PATCH", "PUT", "DELETE"];
const BODY_METHODS = ["POST", "PATCH", "PUT"];
const STATUS = { badRequest: 400, forbidden: 403, notAllowed: 405, tooLarge: 413, unsupported: 415 } as const;

/** Per-process write settings; `token` is null in read-only mode. `access` holds the bind's allowlists (absent = loopback only). */
export type WriteSession = { token: string | null; readOnly: boolean; access?: Access };

/** `tokenless`: the route's own credential replaces the token (only POST /api/devices/pair, whose one-time code is the credential). */
export type WriteOpts = WriteSession & { port: number; isWriteRoute: boolean; tokenless?: boolean; maxBytes?: number; raw?: boolean };
/** `body` is the parsed JSON, or the raw bytes when `opts.raw` is set. */
export type WriteCheck = { ok: true; body: unknown } | { ok: false; res: Response };

/**
 * Host names a tunnelled browser may use, on any port: localhost, 127.0.0.1, or `<label>.localhost` for one label the owner registered
 * here with `nodes label` (remotes.names.ts). Not any *.localhost: a browser that asks DNS for *.localhost (Safari on a Mac whose resolver lacks *.localhost)
 * could be handed 127.0.0.1 by a hostile resolver for a name the attacker picked (DNS rebinding); registered names keep that to the
 * owner's own labels. No trailing dot, userinfo, brackets, extra labels or non-ASCII; the name is matched case-insensitively.
 */
const TUNNEL_HOST = /^(?:(127\.0\.0\.1|localhost)|([a-z0-9-]{1,63})\.localhost)(?::\d{1,5})?$/;

/** True when `host` (as sent) is a TUNNEL_HOST. */
function isTunnelHost(host: string): boolean {
  const m = TUNNEL_HOST.exec(host.toLowerCase());
  if (!m) return false;
  return m[1] !== undefined || hostLabels().has(m[2]!);
}

/**
 * True for a browser reaching this dashboard through the owner's own ssh tunnel (laptop localhost:L -> this machine's dashboard):
 * the TCP peer is loopback, no proxy header is present and the Host is a TUNNEL_HOST on any port: loopback or a label the owner
 * registered, so a foreign name (DNS rebinding) is refused. isLocal stays strict: a tunnelled browser is not the owner's computer.
 * The peer comes from the access gate (or `peer`, for a server that has not run it yet), so a request that never passed it (unit tests, in-process callers) is not a tunnel.
 */
export function isTunnelRequest(req: Request, peer?: string): boolean {
  if (callerOfRequest(req)) return false;
  const ip = peer ?? requestInfo(req).ip;
  if (!ip.startsWith("127.") && !LOOPBACK_IPS.includes(ip)) return false;
  if (PROXY_HEADERS.some((h) => req.headers.has(h))) return false;
  return isTunnelHost(hostOf(req));
}

/** A tunnelled request whose Origin equals its own Host: the same-origin test for a page served through a tunnel. */
export const isTunnelOrigin = (req: Request, origin: string, peer?: string): boolean => origin === `http://${hostOf(req)}` && isTunnelRequest(req, peer);

/** 32 random bytes as 64 hex chars; the caller must never log it. */
export function createSessionToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(TOKEN_BYTES));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function deny(status: number, error: string): WriteCheck {
  return { ok: false, res: Response.json({ error }, { status }) };
}

const forbid = (error: string) => Response.json({ error }, { status: STATUS.forbidden });

function tokenMatches(given: string | null, token: string): boolean {
  if (given === null) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Reads at most `cap` bytes (default MAX_BODY_BYTES) from the stream; null when the cap is exceeded. */
export async function readCapped(req: Request, cap = MAX_BODY_BYTES): Promise<Uint8Array | null> {
  if (!req.body) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of req.body as unknown as AsyncIterable<Uint8Array>) {
    total += chunk.byteLength;
    if (total > cap) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/**
 * The read counterpart for GETs that expose project files: token plus same-origin (or no Fetch Metadata). A read-only
 * dashboard has no token, so it gets 403 (PLAN/workspace.phase2 decision 2). Undefined when allowed.
 */
export function checkRead(req: Request | undefined, opts: WriteSession | undefined): Response | undefined {
  if (!req || !opts) return forbid("missing request context");
  if (opts.readOnly || opts.token === null) return forbid("dashboard is read-only (started with --read-only)");
  const site = req.headers.get(FETCH_SITE_HEADER);
  if (site !== null && site !== SAME_ORIGIN) return forbid("forbidden origin");
  if (!tokenMatches(req.headers.get(TOKEN_HEADER), opts.token)) return forbid("missing or invalid token");
  return undefined;
}

/**
 * Spec 4.2 checks 2-8, in order. Check 1 (Host allowlist) runs earlier in dashboard.api.ts guard().
 * Nothing is read from the body until every header check has passed.
 */
export async function checkWrite(req: Request, opts: WriteOpts): Promise<WriteCheck> {
  if (!opts.isWriteRoute || !WRITE_METHODS.includes(req.method)) return deny(STATUS.notAllowed, "method not allowed");
  if (opts.readOnly || opts.token === null) return deny(STATUS.forbidden, "dashboard is read-only (started with --read-only)");
  const origin = req.headers.get(ORIGIN_HEADER);
  // Through a tunnel the browser's port is the laptop's, so the Origin only has to equal the (loopback) Host.
  const sameOrigin = (o: string) => LOCAL_HOSTS.some((h) => o === `http://${h}:${opts.port}`) || (opts.access?.origins.includes(o) ?? false) || isTunnelOrigin(req, o);
  if (!origin || !sameOrigin(origin)) return deny(STATUS.forbidden, "forbidden origin");
  const site = req.headers.get(FETCH_SITE_HEADER);
  if (site !== null && site !== SAME_ORIGIN) return deny(STATUS.forbidden, "forbidden origin");
  if (!opts.tokenless && !tokenMatches(req.headers.get(TOKEN_HEADER), opts.token)) return deny(STATUS.forbidden, "missing or invalid token");
  if (!BODY_METHODS.includes(req.method)) return { ok: true, body: undefined };

  const cap = opts.maxBytes ?? MAX_BODY_BYTES;
  const tooLarge = deny(STATUS.tooLarge, `body exceeds ${cap} bytes`);
  if (opts.raw) {
    // Raw bodies (file uploads) skip JSON parsing and the content-type check; the header checks above still ran.
    if (Number(req.headers.get("content-length") ?? 0) > cap) return tooLarge;
    const raw = await readCapped(req, cap);
    return raw ? { ok: true, body: raw } : tooLarge;
  }
  const type = (req.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
  if (type !== JSON_TYPE) return deny(STATUS.unsupported, `content-type must be ${JSON_TYPE}`);
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > cap) return tooLarge;
  const bytes = await readCapped(req, cap);
  if (!bytes) return tooLarge;
  try {
    return { ok: true, body: JSON.parse(new TextDecoder().decode(bytes)) };
  } catch {
    return deny(STATUS.badRequest, "invalid JSON body");
  }
}
