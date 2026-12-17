import { isIP } from "node:net";
import type { Config } from "./config.ts";
import type { IpSource } from "./intake.ts";

// The address a relay request counts against (rate limits). Client-sent headers are not trusted by default: anyone who can
// reach the origin could invent them, which would bypass every per-address limit.
//   1. The socket address is the base.
//   2. Only when that address is loopback or private (so a proxy on this machine or network is the peer) can a header speak for the client:
//      - the header named by FEEDBACK_TRUSTED_IP_HEADER (e.g. cf-connecting-ip), when set: the owner says which one the proxy overwrites;
//      - otherwise the RIGHTMOST x-forwarded-for entry, which is the one the nearest proxy appended itself (entries to its left are client-controlled).
//   3. A value that is not a valid IP is ignored.
// `unknown` is returned when nothing is known. A missing socket (only happens in-process, in tests) counts as a proxy peer.

export const UNKNOWN_PEER = "unknown";

/** True for loopback, link-local, unique-local and RFC 1918 addresses (and IPv4-mapped forms of them). */
export function isPrivateAddress(addr: string): boolean {
  const a = addr.toLowerCase().replace(/^::ffff:/, "");
  if (isIP(a) === 4) {
    const [p, q] = a.split(".").map(Number) as [number, number];
    return p === 127 || p === 10 || (p === 172 && q >= 16 && q <= 31) || (p === 192 && q === 168) || (p === 169 && q === 254);
  }
  return a === "::1" || a.startsWith("fe80:") || /^f[cd][0-9a-f]{2}:/.test(a);
}

const valid = (v: string | null | undefined): string | null => {
  const s = v?.trim() ?? "";
  return s && isIP(s) ? s : null;
};

/** The client address for relay rate limits (see the rules above). */
export function peerIp(req: Request, server: IpSource | null | undefined, cfg: Pick<Config, "trustedIpHeader">): string {
  const socket = server?.requestIP(req)?.address ?? null;
  if (socket && !isPrivateAddress(socket)) return socket;
  if (cfg.trustedIpHeader) {
    const named = valid(req.headers.get(cfg.trustedIpHeader)?.split(",")[0]);
    if (named) return named;
  } else {
    const xff = req.headers.get("x-forwarded-for")?.split(",");
    const last = valid(xff?.[xff.length - 1]);
    if (last) return last;
  }
  return socket ?? UNKNOWN_PEER;
}
