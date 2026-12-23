/**
 * Completes the video page's offer for a viewer on another device (T-1169). Without a media permission Chrome names its
 * local addresses `<uuid>.local`, which another device cannot resolve, and that hiding stays on (sites would read the
 * owner's addresses). So the offer passed on to the owner's page also gets, for each such candidate, the same port on
 * each of this machine's own private addresses. The answer needs nothing: the sender learns the viewer's address from
 * its connection checks.
 */
import type { networkInterfaces } from "node:os";

/** One address of each kind is enough to be reached, and Chrome opens one port per network. */
const MAX_ADDRESSES = 4;
/** Per media section; bounds the offer on a machine with many networks. */
const MAX_ADDED_LINES = 16;
/** RFC 8445's type preference for a host candidate. */
const HOST_PREFERENCE = 126;
const VIRTUAL = /^(docker|bridge|br-|veth|virbr|vmnet|vboxnet|vnic)/i;

type Interfaces = ReturnType<typeof networkInterfaces>;

/** Lower is preferred: a direct LAN path over the tailnet, loopback last. Undefined: no viewer could reach it. */
function rank(address: string): number | undefined {
  if (address === "127.0.0.1") return 3;
  if (/^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(address)) return 0;
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(address)) return 1;
  // Unique local IPv6, which includes the tailnet's.
  if (/^f[cd][0-9a-f]{2}:/i.test(address)) return 2;
  return undefined;
}

/** This machine's addresses a viewer could reach, best first. */
export function reachableAddresses(interfaces: Interfaces): string[] {
  const own = Object.entries(interfaces)
    .filter(([name]) => !VIRTUAL.test(name))
    .flatMap(([, list]) => list ?? [])
    .filter((a) => !a.internal)
    .map((a) => a.address);
  return [...new Set([...own, "127.0.0.1"])]
    .filter((a) => rank(a) !== undefined)
    .sort((a, b) => rank(a)! - rank(b)!)
    .filter((a, i, all) => a === "127.0.0.1" || all.slice(0, i).filter((b) => rank(b) === rank(a)).length === 0)
    .slice(0, MAX_ADDRESSES);
}

/** The offer with its original lines kept and the reachable candidates after each hidden one. */
export function completeOffer(sdp: string, interfaces: Interfaces): string {
  const addresses = reachableAddresses(interfaces);
  let added = 0;
  let serial = 0;
  return sdp.split("\r\n").flatMap((line) => {
    if (line.startsWith("m=")) added = 0;
    if (!line.startsWith("a=candidate:")) return [line];
    const fields = line.split(" ");
    // foundation component transport priority address port "typ" type, then extensions. TCP host candidates only dial out.
    const [, component, transport, , address, , , type] = fields;
    if (type !== "host" || transport?.toLowerCase() !== "udp" || !address?.endsWith(".local")) return [line];
    const extra = addresses.slice(0, MAX_ADDED_LINES - added).map((own, i) => {
      // A local preference of its own for every added line, falling with the address's rank.
      const priority = HOST_PREFERENCE * 2 ** 24 + (65_535 - i * 64 - (serial % 64)) * 256 + (256 - Number(component));
      const copy = [...fields];
      copy[0] = `a=candidate:${9_000_000 + serial++}`;
      copy[3] = String(priority);
      copy[4] = own;
      return copy.join(" ");
    });
    added += extra.length;
    return [line, ...extra];
  }).join("\r\n");
}
