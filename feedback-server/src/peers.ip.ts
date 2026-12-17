import { BlockList, isIP } from "node:net";
import type { Config } from "./config.ts";
import type { IpSource } from "./intake.ts";

// The address a relay request counts against (rate limits). Client-sent headers are not trusted by default: anyone who can
// reach the origin could invent them, which would bypass every per-address limit.
//   1. A public socket address is the client (direct): headers are ignored.
//   2. Otherwise the peer is a proxy on this machine or network. If FEEDBACK_TRUSTED_IP_HEADER names a header, that wins (the
//      owner says which one the proxy overwrites). Else x-forwarded-for is walked from the RIGHT, skipping loopback/private
//      addresses and Cloudflare's published ranges (those are proxies that appended themselves); the first address left is the
//      client. This works for cloudflared (client is the last entry), nginx behind Cloudflare (nginx appends the Cloudflare edge,
//      which is skipped) and direct. Entries left of the first non-proxy one are client-controlled and never reached.
//   3. A value that is not a valid IP is ignored. `unknown` is returned when nothing is known. A missing socket (only in-process, in tests) counts as a proxy peer.

export const UNKNOWN_PEER = "unknown";

// Cloudflare's published edge ranges, https://www.cloudflare.com/ips-v4 and https://www.cloudflare.com/ips-v6 (fetched 2026-12-18).
// They change rarely; FEEDBACK_TRUSTED_IP_HEADER is the override when they do.
const CLOUDFLARE_V4 = ["173.245.48.0/20", "103.21.244.0/22", "103.22.200.0/22", "103.31.4.0/22", "141.101.64.0/18", "108.162.192.0/18", "190.93.240.0/20", "188.114.96.0/20", "197.234.240.0/22", "198.41.128.0/17", "162.158.0.0/15", "104.16.0.0/13", "104.24.0.0/14", "172.64.0.0/13", "131.0.72.0/22"];
const CLOUDFLARE_V6 = ["2400:cb00::/32", "2606:4700::/32", "2803:f800::/32", "2405:b500::/32", "2405:8100::/32", "2a06:98c0::/29", "2c0f:f248::/32"];

const proxies = new BlockList();
for (const c of CLOUDFLARE_V4) { const [a, p] = c.split("/") as [string, string]; proxies.addSubnet(a, Number(p), "ipv4"); }
for (const c of CLOUDFLARE_V6) { const [a, p] = c.split("/") as [string, string]; proxies.addSubnet(a, Number(p), "ipv6"); }

/** Strips the IPv4-mapped prefix; the address family and the normalised text. */
const norm = (addr: string): { ip: string; family: "ipv4" | "ipv6" } | null => {
  const a = addr.trim().toLowerCase().replace(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/, "$1");
  const v = isIP(a);
  return v === 0 ? null : { ip: a, family: v === 4 ? "ipv4" : "ipv6" };
};

/** True for loopback, link-local, unique-local and RFC 1918 addresses (and IPv4-mapped forms of them). */
export function isPrivateAddress(addr: string): boolean {
  const n = norm(addr);
  if (!n) return false;
  if (n.family === "ipv4") {
    const [p, q] = n.ip.split(".").map(Number) as [number, number];
    return p === 127 || p === 10 || (p === 172 && q >= 16 && q <= 31) || (p === 192 && q === 168) || (p === 169 && q === 254);
  }
  return n.ip === "::1" || n.ip.startsWith("fe80:") || /^f[cd][0-9a-f]{2}:/.test(n.ip);
}

/** True for a loopback/private address or one of Cloudflare's edge addresses: a proxy, not a client. */
export function isProxyAddress(addr: string): boolean {
  const n = norm(addr);
  return !!n && (isPrivateAddress(n.ip) || proxies.check(n.ip, n.family));
}

/** The client address for relay rate limits (see the rules above). */
export function peerIp(req: Request, server: IpSource | null | undefined, cfg: Pick<Config, "trustedIpHeader">): string {
  const socket = server?.requestIP(req)?.address ?? null;
  if (socket && !isPrivateAddress(socket)) return socket;
  if (cfg.trustedIpHeader) {
    const named = norm(req.headers.get(cfg.trustedIpHeader)?.split(",")[0] ?? "");
    if (named) return named.ip;
  } else {
    const xff = (req.headers.get("x-forwarded-for") ?? "").split(",").map(norm);
    for (let i = xff.length - 1; i >= 0; i--) {
      const e = xff[i];
      if (!e) break; // an invalid entry ends the trustworthy part of the chain
      if (!isProxyAddress(e.ip)) return e.ip;
    }
  }
  return socket ?? UNKNOWN_PEER;
}
