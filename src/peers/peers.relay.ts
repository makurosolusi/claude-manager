import { createHash } from "node:crypto";
import { appDir } from "../app.paths.ts";
import { loadConfig } from "../config/config.store.ts";
import { assertUrlUsable, feedbackUrl } from "../feedback/feedback.config.ts";
import { sign } from "./peers.crypto.ts";
import { ensureIdentity } from "./peers.identity.ts";
import { boxBinding } from "./peers.keys.ts";
import type { Identity } from "./peers.types.ts";

// Signed calls to the relay that lives inside the feedback server (/v1/peers/*): no setup, the URL is the one feedback uses.
// Request signature: Ed25519 over `v1\nMETHOD\npath?query\ntime\nsha256hex(body)` (feedback-server/src/peers.auth.ts).

export const RELAY_PATH = "/v1/peers";
const REQUEST_TIMEOUT_MS = 15_000;
/** The relay holds a long poll at most this long (its own cap is 25 s). */
export const INBOX_WAIT_MAX_S = 25;
/** Extra time a long poll may take over its wait before the client gives up. */
const WAIT_SLACK_MS = 10_000;

/** What a caller passes around: where the app data lives and, for tests, the relay URL, fetch and an abort signal. */
export interface PeersCtx {
  dir?: string;
  /** The relay base URL; default: the feedback server URL from the config. */
  url?: string;
  fetch?: typeof fetch;
  signal?: AbortSignal;
  log?: (line: string) => void;
}

/** unsupported: the server has no /v1/peers (older than 0.6.0); unreachable: network or 5xx; refused: it answered no. */
export class RelayError extends Error {
  constructor(readonly kind: "unsupported" | "unreachable" | "refused", message: string, readonly status = 0, readonly code?: string) {
    super(message);
  }
}

export interface RelayReply { status: number; body: any }

export const ctxDir = (ctx: PeersCtx): string => ctx.dir ?? appDir();

async function relayBase(ctx: PeersCtx): Promise<string> {
  const url = (ctx.url ?? feedbackUrl(await loadConfig())).replace(/\/+$/, "");
  assertUrlUsable(url);
  return url;
}

let lastTime = 0;

async function once(ctx: PeersCtx, me: Identity, base: string, method: string, pathQuery: string, text: string, timeoutMs: number): Promise<RelayReply> {
  lastTime = Math.max(Date.now(), lastTime + 1); // strictly increasing, so two requests never share a signature (the relay refuses repeats)
  const time = String(lastTime);
  const sig = await sign(me, `v1\n${method}\n${pathQuery}\n${time}\n${createHash("sha256").update(text).digest("hex")}`);
  const signal = ctx.signal ? AbortSignal.any([AbortSignal.timeout(timeoutMs), ctx.signal]) : AbortSignal.timeout(timeoutMs);
  let res: Response;
  try {
    res = await (ctx.fetch ?? fetch)(`${base}${pathQuery}`, {
      method, redirect: "manual", signal, body: text || undefined,
      headers: { "x-cm-device": me.deviceId, "x-cm-time": time, "x-cm-sig": sig, "content-type": "application/json" },
    });
  } catch (err) {
    throw new RelayError("unreachable", `relay ${method} ${pathQuery.split("?")[0]}: ${(err as Error).name === "TimeoutError" ? "timed out" : (err as Error).message}`);
  }
  // An old server answers a 404 page that is not JSON: no body, judged by the status below.
  const body: any = await res.json().catch(() => null);
  // A relay answer always carries a `code` on 404; a bare 404 means the route does not exist (a server older than 0.6.0).
  if (res.status === 404 && !body?.code) throw new RelayError("unsupported", "the feedback server has no peer relay: update it to 0.6.0 or newer", 404);
  if (res.status >= 500) throw new RelayError("unreachable", `relay ${method} ${pathQuery.split("?")[0]}: server answered ${res.status}`, res.status, body?.code);
  return { status: res.status, body };
}

/** Registers (or refreshes) this device on the relay: the relay derives the id from the key and checks the box binding. */
export async function registerDevice(ctx: PeersCtx): Promise<void> {
  const me = await ensureIdentity(ctxDir(ctx));
  const body = JSON.stringify({ signPub: me.signPub, boxPub: me.boxPub, boxSig: await sign(me, boxBinding(me.deviceId, me.boxPub)), name: me.name });
  const r = await once(ctx, me, await relayBase(ctx), "POST", `${RELAY_PATH}/register`, body, REQUEST_TIMEOUT_MS);
  if (r.status !== 200) throw new RelayError("refused", `relay register: ${r.status} ${r.body?.error ?? ""}`.trim(), r.status, r.body?.code);
}

/** One signed call. A 401 `unauthorized` (device not known yet) registers once and retries once. Never throws for a 4xx: the caller reads `status`. */
export async function relayCall(ctx: PeersCtx, method: string, path: string, body?: unknown, o: { waitS?: number } = {}): Promise<RelayReply> {
  const me = await ensureIdentity(ctxDir(ctx));
  const base = await relayBase(ctx);
  const text = body === undefined ? "" : JSON.stringify(body);
  const pathQuery = `${RELAY_PATH}${path}`;
  const timeout = REQUEST_TIMEOUT_MS + (o.waitS ?? 0) * 1000 + (o.waitS ? WAIT_SLACK_MS : 0);
  const first = await once(ctx, me, base, method, pathQuery, text, timeout);
  if (first.status !== 401 || first.body?.code !== "unauthorized") return first;
  await registerDevice(ctx);
  return once(ctx, me, base, method, pathQuery, text, timeout);
}

/** The reply body when the status is 2xx; a RelayError("refused") naming `what` otherwise. */
export function expectOk(r: RelayReply, what: string): any {
  if (r.status >= 200 && r.status < 300) return r.body;
  throw new RelayError("refused", `${what}: ${r.status} ${r.body?.error ?? "refused"}`, r.status, r.body?.code);
}
