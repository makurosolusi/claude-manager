import { networkInterfaces } from "node:os";
import { PROXY_HEADERS } from "./access.guard.ts";

// Whether a dashboard page is open on the computer this server runs on. The answer is for sounds only (that computer already
// plays them): never for access or trust, since it believes a forwarded-for header a local proxy sent.

/** Addresses change (another network, Tailscale up or down): how long one read of the interfaces is kept. */
export const INTERFACES_TTL_MS = 30_000;

const plain = (address: string): string => address.trim().toLowerCase().replace(/^::ffff:(?=\d+\.)/, "").replace(/%.*$/, "");
const isLoopback = (address: string): boolean => address === "::1" || address.startsWith("127.");

/** This computer's interface addresses, read again once the kept list is older than `INTERFACES_TTL_MS`. */
export function addressBook(read = networkInterfaces, now: () => number = Date.now): () => Set<string> {
  let kept: Set<string> | null = null;
  let at = 0;
  return () => {
    if (!kept || now() - at >= INTERFACES_TTL_MS) {
      kept = new Set(Object.values(read()).flatMap((list) => list?.map((i) => plain(i.address)) ?? []));
      at = now();
    }
    return kept;
  };
}

const machine = addressBook();

/**
 * True or false when the connection says where the page is; undefined when it cannot (a loopback peer nothing forwarded: a page
 * here, or an ssh tunnel from elsewhere), and the page then judges by its own address (sound.ring.ts).
 */
export function ownComputer(req: Request, peer: string, addresses: () => Set<string> = machine): boolean | undefined {
  const isOwn = (address: string) => isLoopback(address) || addresses().has(address);
  const from = plain(peer);
  const forwarded = req.headers.get("x-forwarded-for");
  const proxied = PROXY_HEADERS.some((h) => req.headers.has(h));
  if (isLoopback(from) && !proxied) return undefined;
  if (!proxied) return isOwn(from);
  // Every hop, not just one: behind two proxies on this computer the last entry is the first proxy, not the visitor.
  return isOwn(from) && !!forwarded && forwarded.split(",").every((hop) => isOwn(plain(hop)));
}
