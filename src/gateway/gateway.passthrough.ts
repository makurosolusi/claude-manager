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

/** The index just past the JSON string that opens at `start`; -1 when it never closes. */
function stringEnd(raw: string, start: number): number {
  for (let i = start + 1; i < raw.length; i++) {
    if (raw[i] === "\\") i++;
    else if (raw[i] === '"') return i + 1;
  }
  return -1;
}

const skipSpace = (raw: string, i: number): number => {
  while (/\s/.test(raw[i] ?? "")) i++;
  return i;
};

/** Where the string value of the top-level `"model"` key sits in `raw` (quotes included); null when not found plainly. */
function modelSpan(raw: string): [number, number] | null {
  let depth = 0;
  let key = false; // the next string at depth 1 is a key
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (c === '"') {
      const end = stringEnd(raw, i);
      if (end < 0) return null;
      if (depth === 1 && key && raw.slice(i, end) === '"model"') {
        const colon = skipSpace(raw, end);
        if (raw[colon] !== ":") return null;
        const v = skipSpace(raw, colon + 1);
        const vEnd = raw[v] === '"' ? stringEnd(raw, v) : -1;
        return vEnd < 0 ? null : [v, vEnd];
      }
      key = false;
      i = end - 1;
    } else if (c === "{" || c === "[") key = ++depth === 1 && c === "{";
    else if (c === "}" || c === "]") depth--;
    else if (c === "," && depth === 1) key = true;
  }
  return null;
}

/**
 * The body with only the top-level `model` string replaced, every other byte kept (large integers, key order, spacing).
 * Not JSON or no string model: unchanged. A spot the scan cannot place plainly (an escaped or repeated key): re-serialised.
 */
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
  const model = mapModel(b.model, e.models);
  if (model === b.model) return raw;
  const span = modelSpan(raw);
  if (span) {
    const out = raw.slice(0, span[0]) + JSON.stringify(model) + raw.slice(span[1]);
    if ((JSON.parse(out) as { model?: unknown }).model === model) return out;
  }
  return JSON.stringify({ ...b, model });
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
