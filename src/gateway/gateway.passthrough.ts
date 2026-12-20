import type { ConnEntry } from "../claude/connections.types.ts";
import { mapModel } from "./gateway.models.ts";

// An Anthropic-type connection with a saved model map (plan §11 phase 2: Z.ai GLM, Kimi, MiniMax, Qwen): Claude Code
// asks for claude-* names, this rewrites `model` to the provider's and forwards everything else unchanged: the path and
// query, the anthropic-version and anthropic-beta headers, the rest of the body and the streamed bytes. The real status
// and error body come back as they are, so failover classifies them as on the direct path. Nothing is logged.

/** Hop-by-hop and per-connection headers, plus the local secret: never forwarded upstream. */
const DROP_REQUEST = new Set(["host", "authorization", "x-api-key", "content-length", "connection", "keep-alive", "transfer-encoding", "te", "upgrade", "proxy-authorization", "proxy-connection"]);
/** `fetch` already decoded the body, so its encoding and length no longer describe the bytes sent on. */
const DROP_RESPONSE = new Set(["content-encoding", "content-length", "transfer-encoding", "connection", "keep-alive"]);
const UNREACHABLE = "Anthropic-type upstream could not be reached";

const trimSlash = (s: string) => s.trim().replace(/\/+$/, "");

/** The body with `model` mapped; any other body (not JSON, no model) goes on byte for byte. */
function mapped(raw: string, e: ConnEntry): string {
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return raw; // not JSON: the provider answers it as on the direct path
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return raw;
  const b = body as { model?: unknown };
  if (typeof b.model !== "string") return raw;
  return JSON.stringify({ ...b, model: mapModel(b.model, e.models) });
}

function upstreamHeaders(req: Request, token: string): Headers {
  const out = new Headers();
  req.headers.forEach((v, k) => {
    if (!DROP_REQUEST.has(k)) out.set(k, v);
  });
  out.set("authorization", `Bearer ${token}`); // what the direct path sends (`ANTHROPIC_AUTH_TOKEN`, connection.env.ts)
  return out;
}

/**
 * Forwards `req` (a POST to `/c/<id>/v1/messages[/count_tokens]`) to `e`'s base URL at `upstreamPath`. The client's
 * `req.signal` aborts the upstream call; redirects are refused so the key only reaches the configured base URL.
 */
export async function passthrough(e: ConnEntry, req: Request, upstreamPath: string, f: typeof fetch): Promise<Response> {
  let res: Response;
  try {
    const body = mapped(await req.text(), e);
    const url = `${trimSlash(e.baseUrl ?? "")}${upstreamPath}${new URL(req.url).search}`;
    res = await f(url, { method: "POST", headers: upstreamHeaders(req, e.token ?? ""), body, signal: req.signal, redirect: "error" });
  } catch {
    // fetch failed, DNS, refused, a redirect, or the client went away
    return Response.json({ type: "error", error: { type: "api_error", message: UNREACHABLE } }, { status: 502 });
  }
  const headers = new Headers();
  res.headers.forEach((v, k) => {
    if (!DROP_RESPONSE.has(k)) headers.append(k, v);
  });
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}
