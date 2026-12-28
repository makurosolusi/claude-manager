import { isIP } from "node:net";
import { callerOfRequest, PROXY_HEADERS, requestInfo } from "./access.guard.ts";
import { deviceOf } from "./devices.store.ts";
import { addressBook, isLoopbackAddress, plainAddress } from "./own.computer.ts";

/** This Mac's addresses, read anew each time: a kept list could miss the one it just got, and its own call would pass. */
const readNow = (): Set<string> => addressBook()();

/**
 * Whether this request comes from a paired device that is not this Mac: only such a one may see the live picture of the Mac
 * or say Yes away from it. It trusts the TCP peer and the pairing cookie, never a header for where the caller is; any doubt
 * or error is false.
 */
export function ownerElsewhere(req: Request, addresses: () => Set<string> = readNow): boolean {
  try {
    // A request built in this process has a "device" too (deviceOf), so it is ruled out first.
    if (callerOfRequest(req) || !deviceOf(req)) return false;
    if (PROXY_HEADERS.some((h) => req.headers.has(h))) return false;
    const peer = plainAddress(requestInfo(req).ip);
    if (!isIP(peer) || isLoopbackAddress(peer)) return false;
    const own = addresses();
    return own.size > 0 && !own.has(peer);
  } catch (err) {
    console.warn(`dashboard: cannot tell whether a paired device is away from this Mac, so it counts as here: ${(err as Error).message}`);
    return false;
  }
}
