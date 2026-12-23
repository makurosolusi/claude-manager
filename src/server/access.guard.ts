import { networkInterfaces } from "node:os";
import type { ManagersSettings } from "../config/config.managers.ts";
import type { Caller } from "../control/control.caller.ts";
import { GATE_HEADER, PAIR_API, PAIR_PAGE, REMOVED_PARAM, type DeviceAddress, type GateReason } from "./gate.contracts.ts";
import { hostPage } from "./gate.pages.ts";
import { isTunnelRequest, LOCAL_HOSTS } from "./write.guard.ts";

// Phone access (PLAN/10 §10): Host/Origin allowlists for the bind address, and the per-request device gate.

/** Allowlists for one bind; `proxyHosts` are the configured `allowedHosts` (the only hosts that may get a `Secure` cookie). */
export interface Access { bind: string; port: number; hosts: string[]; origins: string[]; proxyHosts: string[] }

/** Paths a non-loopback request may reach without a paired device (the pair page and its POST). */
const UNPAIRED_OK = [PAIR_PAGE, PAIR_API];
/** Peer addresses that are this computer (TCP peer of a request). */
export const LOOPBACK_IPS = ["127.0.0.1", "::1", "::ffff:127.0.0.1"];
/** Any of these means a proxy relayed the request, so a loopback peer is not the owner's own browser. */
export const PROXY_HEADERS = ["x-forwarded-for", "forwarded", "x-real-ip", "x-forwarded-host", "via"];
const WILDCARD_BINDS =["0.0.0.0", "::"];
const HTTP = { found: 302, unauthorized: 401, forbidden: 403 } as const;

const isIPv6 = (a: string) => a.split(":").length > 2 && !a.startsWith("[");
/** `a` as it appears in a Host header (IPv6 bracketed). */
const hostForm = (a: string) => (isIPv6(a) ? `[${a}]` : a);
const hasPort = (h: string) => /^\[.*\]:\d+$|^[^:[\]]+:\d+$/.test(h);

export const isLoopbackBind = (bind: string) => bind === "localhost" || bind === "::1" || bind.startsWith("127.");

/** Every address the bind answers on: all interface addresses for 0.0.0.0 / ::, else the bind itself. */
export function bindAddresses(bind: string): string[] {
  if (!WILDCARD_BINDS.includes(bind)) return [bind];
  const all = Object.values(networkInterfaces()).flat().filter((n) => n !== undefined);
  return all.filter((n) => bind === "::" || n.family === "IPv4").map((n) => n.address);
}

/** `http://…:port` per non-loopback bind address, loopback first when the bind covers it. */
export function boundUrls(bind: string, port: number): string[] {
  const addrs = bindAddresses(bind);
  const lan = addrs.filter((a) => !isLoopbackBind(a)).map((a) => `http://${hostForm(a)}:${port}`);
  return isLoopbackBind(bind) || WILDCARD_BINDS.includes(bind) ? [`http://127.0.0.1:${port}`, ...lan] : lan;
}

const TAILSCALE = /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|^fd7a:115c:a1e0:/i;
const PRIVATE_NET = /^(?:10|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.|^f[cd][0-9a-f]{2}:/i;
/** Addresses a device gives itself without a network; another device can't open them. */
const LINK_LOCAL = /^169\.254\.|^fe[89ab][0-9a-f]:/i;

/** What to call an address of this computer: "Tailscale", "Home or office network", else the address itself. */
export const addressLabel = (a: string): string => (TAILSCALE.test(a) ? "Tailscale" : PRIVATE_NET.test(a) ? "Home or office network" : a);

/** The addresses another device can open, Tailscale first, then the owner's own proxy names (https); empty = the dashboard answers on this computer only. */
export function deviceAddresses(access: Access, addresses = bindAddresses(access.bind)): DeviceAddress[] {
  const rank = (a: string) => (TAILSCALE.test(a) ? 0 : PRIVATE_NET.test(a) ? 1 : 2);
  const own = addresses.filter((a) => !isLoopbackBind(a) && !LINK_LOCAL.test(a)).sort((a, b) => rank(a) - rank(b));
  const names = access.proxyHosts.filter((h) => !access.proxyHosts.some((bare) => h === `${bare}:${access.port}`));
  return [
    ...own.map((a) => ({ label: addressLabel(a), url: `http://${hostForm(a)}:${access.port}`, ready: access.hosts.includes(`${hostForm(a)}:${access.port}`) })),
    ...names.map((h) => ({ label: "Your own name (https)", url: `https://${h}`, ready: true })),
  ];
}

/**
 * Host and Origin allowlists: loopback names always; config `allowedHosts`/`allowedOrigins` for any bind (a local reverse
 * proxy such as Caddy on a loopback bind needs them); a non-loopback bind also adds its own addresses. `hosts` and `origins`
 * are worked out on each read, so a wildcard bind follows the computer to a new network and drops the address it left.
 */
export function allowlists(cfg: Pick<ManagersSettings, "allowedHosts" | "allowedOrigins">, bind: string, port: number, addresses = () => bindAddresses(bind)): Access {
  const proxyHosts: string[] = [];
  // A proxy usually sends its own name without a port (https default), so a bare name matches both ways.
  for (const h of cfg.allowedHosts) proxyHosts.push(...(hasPort(h) ? [h] : [hostForm(h), `${hostForm(h)}:${port}`]));
  const hosts = () => {
    const own = isLoopbackBind(bind) ? [] : addresses().map((a) => `${hostForm(a)}:${port}`);
    return [...new Set([...LOCAL_HOSTS.map((h) => `${h}:${port}`), ...own, ...proxyHosts])];
  };
  return {
    bind,
    port,
    proxyHosts,
    get hosts() { return hosts(); },
    get origins() { return [...new Set([...hosts().flatMap((h) => [`http://${h}`, `https://${h}`]), ...cfg.allowedOrigins])]; },
  };
}

/** The Host header (Bun builds req.url from it, so url.host is the fallback when absent). */
export const hostOf = (req: Request) => req.headers.get("host") ?? new URL(req.url).host;

/** Set the cookie `Secure` only behind an https proxy: an https Origin and a configured allowedHosts Host. X-Forwarded-Proto is never trusted. */
export function cookieSecure(req: Request, access: Access): boolean {
  return (req.headers.get("origin") ?? "").startsWith("https://") && access.proxyHosts.includes(hostOf(req));
}

/** Loopback peer, loopback Host and no proxy headers: a local proxy forwarding a phone is not loopback. */
export function isLoopbackRequest(req: Request, ip: string, port: number): boolean {
  if (!LOOPBACK_IPS.includes(ip) && !ip.startsWith("127.")) return false;
  if (PROXY_HEADERS.some((h) => req.headers.has(h))) return false;
  return LOCAL_HOSTS.some((h) => hostOf(req) === `${h}:${port}`);
}

/** What the access gate learned about a request, for handlers further in (pair-code is loopback only, pair is rate-limited by IP). */
export interface RequestInfo { ip: string; loopback: boolean }
const INFO = new WeakMap<Request, RequestInfo>();
/** Handlers called without the gate (unit tests on a loopback bind) see a loopback request. */
export const requestInfo = (req: Request): RequestInfo => INFO.get(req) ?? { ip: "unknown", loopback: true };

const ACTORS = new WeakMap<Request, Caller>();
/** Names who sends a request built in this process (`claude-manager app`, MCP); never set for one that came over HTTP. */
export const markActor = (req: Request, by: string, caller: Caller = { agent: by.startsWith("manager:"), id: null, by }): void => {
  ACTORS.set(req, caller);
  INFO.set(req, { ip: "local", loopback: false });
};
export const actorOf = (req: Request): string | undefined => ACTORS.get(req)?.by;
/** The sender of a request built in this process; undefined = it came over HTTP, so it counts as the owner's page. */
export const callerOfRequest = (req: Request): Caller | undefined => ACTORS.get(req);

const fail = (status: number, error: string, gate: GateReason) => Response.json({ error }, { status, headers: { [GATE_HEADER]: gate } });
const pathOf = (req: Request) => new URL(req.url).pathname.replace(/\/+$/, "") || "/";
/** A person opening a page, not a call of a script. */
const wantsPage = (req: Request) => !pathOf(req).startsWith("/api") && (req.headers.get("accept") ?? "").includes("text/html");
const refuseHost = (req: Request) => (wantsPage(req) ? hostPage(hostOf(req)) : fail(HTTP.forbidden, "forbidden host", "host"));

/**
 * checkAccess for the app's own page ("/"). It also refuses a Host the API refuses on a loopback bind (dashboard.api.ts guard()),
 * so nobody gets a page whose every call then fails.
 */
export function checkPage(req: Request, ip: string, access: Access, hasDevice: (req: Request) => boolean, wasPaired: (req: Request) => boolean): Response | undefined {
  return checkAccess(req, ip, access, hasDevice, wasPaired) ?? (access.hosts.includes(hostOf(req)) || isTunnelRequest(req, ip) ? undefined : refuseHost(req));
}

/**
 * The gate in front of every request but the bundled script and style files. A loopback bind lets every request without proxy headers
 * through. Otherwise (a non-loopback bind, or a proxied request on a loopback bind): unknown Host → 403; loopback requests and the
 * pair page/POST pass; else a paired device is required (401 on /api, redirect to /pair for HTML; `wasPaired` = it was removed).
 */
export function checkAccess(req: Request, ip: string, access: Access, hasDevice: (req: Request) => boolean, wasPaired: (req: Request) => boolean = () => false): Response | undefined {
  // Proxy headers, or a Host that is one of allowedHosts: a proxy that sends no headers (nginx without proxy_set_header) is still a proxy.
  const proxied = PROXY_HEADERS.some((h) => req.headers.has(h)) || access.proxyHosts.includes(hostOf(req));
  const loopbackBind = isLoopbackBind(access.bind);
  // The owner's ssh tunnel (loopback peer, no proxy header, loopback or registered <label>.localhost Host on any port) is as local on a
  // wildcard bind as on a loopback one; its Host never matches access.hosts, which holds the bound port only.
  // A proxy (Caddy) on a loopback bind is a remote visitor: the proxy headers take it out of loopback so it must pair.
  const loopback = loopbackBind ? !proxied : isLoopbackRequest(req, ip, access.port) || isTunnelRequest(req, ip);
  INFO.set(req, { ip, loopback });
  if (loopbackBind && !proxied) return undefined;
  if (!loopback && !access.hosts.includes(hostOf(req))) return refuseHost(req);
  if (loopback || UNPAIRED_OK.includes(pathOf(req)) || hasDevice(req)) return undefined;
  if (wantsPage(req)) {
    const location = wasPaired(req) ? `${PAIR_PAGE}?${REMOVED_PARAM}=1` : PAIR_PAGE;
    return new Response(null, { status: HTTP.found, headers: { location, "cache-control": "no-store" } });
  }
  return fail(HTTP.unauthorized, "pair this device first", "pair");
}
