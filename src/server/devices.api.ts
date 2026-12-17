import { boundUrls, cookieSecure, LOOPBACK_IPS, PAIR_API, PAIR_PAGE, requestInfo } from "./access.guard.ts";
import { DEVICE_COOKIE, DEVICE_COOKIE_MAX_AGE_S, listDevices, pair, pairCode, revoke } from "./devices.store.ts";
import { checkWrite, type WriteSession } from "./write.guard.ts";

// Device pairing routes (PLAN/10 §10.2). Host guard and the device gate run before these (dashboard.api.ts, access.guard.ts).

const PAIR_CODE_API = "/api/devices/pair-code";
const LIST_API = "/api/devices";
const ID_RE = /^\/api\/devices\/([0-9a-f]{12})$/;
const HTTP = { ok: 200, created: 201, badRequest: 400, forbidden: 403, notFound: 404 } as const;

const clean = (p: string) => p.replace(/\/+$/, "") || "/";
const fail = (status: number, error: string, headers?: HeadersInit) => Response.json({ error }, { status, headers });

export const isDevicesPath = (p: string) => clean(p) === PAIR_PAGE || clean(p) === LIST_API || clean(p).startsWith(`${LIST_API}/`);

export function isDevicesWriteRoute(method: string, p: string): boolean {
  const path = clean(p);
  return (method === "POST" && (path === PAIR_API || path === PAIR_CODE_API)) || (method === "DELETE" && ID_RE.test(path));
}

/**
 * The pair URL a phone opens; the first network address when the bind has one, else loopback. The code rides in the
 * fragment, which browsers never send, so it stays out of server and proxy access logs and Referer headers.
 * With a proxy name configured (`allowedHosts`) the URL is that name over https, as the proxy serves it.
 */
export function pairUrl(bind: string, port: number, code: string, proxyHost?: string): string {
  if (proxyHost) return `https://${proxyHost}${PAIR_PAGE}#c=${code}`;
  const urls = boundUrls(bind, port);
  return `${urls.find((u) => !u.startsWith("http://127.")) ?? urls[0]}${PAIR_PAGE}#c=${code}`;
}

const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Pair this device</title><style>
:root{color-scheme:light dark;--bg:#fff;--fg:#111;--muted:#666;--line:#ccc;--accent:#2563eb}
@media (prefers-color-scheme:dark){:root{--bg:#111;--fg:#eee;--muted:#999;--line:#444}}
body{margin:0;background:var(--bg);color:var(--fg);font:16px system-ui,sans-serif;display:grid;place-items:center;min-height:100dvh}
form{width:min(360px,100% - 32px);display:grid;gap:12px}label{display:grid;gap:4px;color:var(--muted);font-size:14px}
input{font:inherit;padding:10px;border:1px solid var(--line);border-radius:8px;background:transparent;color:var(--fg);min-height:44px;box-sizing:border-box}
#code{font:600 28px ui-monospace,monospace;letter-spacing:.2em;text-transform:uppercase;text-align:center}
button{font:inherit;min-height:44px;border:0;border-radius:8px;background:var(--accent);color:#fff}#err{color:#dc2626;min-height:1.2em;margin:0}
</style></head><body><form id="f"><h1>Pair this device</h1>
<label>Code from <code>claude-manager devices pair</code><input id="code" autocomplete="one-time-code" maxlength="12" required></label>
<label>Device name<input id="name" value="iPhone" maxlength="40" required></label><button>Pair</button><p id="err" role="alert"></p></form>
<script>const q=new URLSearchParams(location.hash.slice(1)),c=document.getElementById("code");c.value=q.get("c")||"";history.replaceState(null,"",location.pathname);
document.getElementById("f").onsubmit=async(e)=>{e.preventDefault();const err=document.getElementById("err");err.textContent="";
const r=await fetch("${PAIR_API}",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({code:c.value,name:document.getElementById("name").value})});
if(r.ok){location.href="/#/managers";return}err.textContent=(await r.json().catch(()=>({}))).error||"Pairing failed ("+r.status+")"};</script></body></html>`;

/** GET /pair (HTML) and GET /api/devices; undefined for other GETs (404 upstream). */
export function routeDevicesRead(url: URL): Response | undefined {
  const path = clean(url.pathname);
  if (path === PAIR_PAGE) return new Response(PAGE, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
  if (path === LIST_API) return Response.json({ devices: listDevices() });
  return undefined;
}

function cookie(token: string, secure: boolean): string {
  return `${DEVICE_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${DEVICE_COOKIE_MAX_AGE_S}${secure ? "; Secure" : ""}`;
}

const MAX_CLIENT_KEY = 64;
const FORWARDED_FOR = /for="?\[?([^\];,"\s]+)/i;

const FORWARDED_FOR_ALL = new RegExp(FORWARDED_FOR.source, "gi");

/**
 * The rate-limit key of a pairing attempt. Only a loopback socket peer is a proxy we run, so only then is the address it
 * appended (the rightmost X-Forwarded-For / Forwarded entry; earlier ones are client-supplied) the key; any other peer is
 * keyed on its socket ip whatever headers it sends. Without a header the key is the socket ip, so one proxied guesser
 * can still lock everyone out; the global cap (PAIR_GLOBAL_MAX_FAILURES, cancels every live code) bounds guessing.
 */
function limitKey(req: Request): string {
  const { ip } = requestInfo(req);
  if (!LOOPBACK_IPS.includes(ip) && !ip.startsWith("127.")) return ip;
  const xff = req.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim();
  const fwd = [...(req.headers.get("forwarded") ?? "").matchAll(FORWARDED_FOR_ALL)].at(-1)?.[1];
  return (xff || fwd || ip).slice(0, MAX_CLIENT_KEY);
}

async function pairRoute(req: Request, body: unknown, session: WriteSession): Promise<Response> {
  const { code, name } = (body ?? {}) as { code?: unknown; name?: unknown };
  if (typeof code !== "string" || code.trim() === "") return fail(HTTP.badRequest, "code is required");
  if (name !== undefined && typeof name !== "string") return fail(HTTP.badRequest, "name must be a string");
  const r = await pair(code, name ?? "", limitKey(req), req.headers.get("user-agent") ?? "");
  if (!r.ok) return fail(r.status, r.error, r.retryAfterS ? { "retry-after": String(r.retryAfterS) } : undefined);
  const secure = session.access ? cookieSecure(req, session.access) : false;
  return Response.json({ device: r.device }, { status: HTTP.created, headers: { "set-cookie": cookie(r.token, secure), "cache-control": "no-store" } });
}

/** POST /api/devices/pair (code is the credential, no token), POST /api/devices/pair-code (loopback only), DELETE /api/devices/:id. */
export async function routeDevicesWrite(req: Request, pathname: string, session: WriteSession, port: number): Promise<Response> {
  const path = clean(pathname);
  const checked = await checkWrite(req, { ...session, port, isWriteRoute: isDevicesWriteRoute(req.method, path), tokenless: path === PAIR_API });
  if (!checked.ok) return checked.res;
  if (path === PAIR_API) return pairRoute(req, checked.body, session);
  if (path === PAIR_CODE_API) {
    if (!requestInfo(req).loopback) return fail(HTTP.forbidden, "pair new devices from the laptop running the dashboard");
    const c = await pairCode();
    return Response.json({ ...c, url: pairUrl(session.access?.bind ?? "127.0.0.1", port, c.code, session.access?.proxyHosts[0]) }, { status: HTTP.created });
  }
  const id = ID_RE.exec(path)![1]!;
  return (await revoke(id)).length ? Response.json({ revoked: id }, { status: HTTP.ok }) : fail(HTTP.notFound, `device ${id} not found`);
}
