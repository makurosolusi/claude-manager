import { sendJson } from "./api.write.ts";
import { DEVICES_HREF } from "./devices.add.ts";

// The old page's half of "Apply now": ask the dashboard to restart on the saved address, then open the new address the
// moment it answers. The new page confirms by itself (bind.confirm.ts); no confirm in 30 s and the old address returns.

export const REBIND_PATH = "/api/dashboard/rebind";
export const CHECK_EVERY_MS = 1000;
const CHECK_TIMEOUT_MS = 2000;
const ANY = "*";

/** POST /api/dashboard/rebind: the URLs the dashboard will answer on, and how long the new page has to confirm. */
export interface RebindAnswer { urls: string[]; confirmWithinMs: number }

export const applyBind = () => sendJson<RebindAnswer>("POST", REBIND_PATH, {}, ANY);

/** The URL to show first: a LAN address when there is one, since a phone can't use 127.0.0.1. */
export const shareUrl = (urls: string[]): string | undefined => urls.find((u) => !u.startsWith("http://127.")) ?? urls[0];

const LOOPBACK_NAMES = ["localhost", "127.0.0.1", "[::1]"];
const sameName = (a: string, b: string) => a === b || (LOOPBACK_NAMES.includes(a) && LOOPBACK_NAMES.includes(b));

/**
 * Whether this page can follow the dashboard to one of `urls`: not through an ssh tunnel (the URLs are the server's own
 * addresses; the laptop would poll its own localhost) and not under a name none of them has (a proxy's name).
 */
export const canFollow = (urls: string[], tunnel: boolean, hostname: string): boolean =>
  !tunnel && urls.some((u) => sameName(new URL(u).hostname, hostname));

/** The port of the first URL: what an ssh tunnel must point at after the change. */
export const portOf = (urls: string[]): string => (urls[0] ? new URL(urls[0]).port : "");

/** What the waiting loop needs; tests pass fakes. */
export interface OpenDeps { reachable: (url: string) => Promise<boolean>; sleep: (ms: number) => Promise<void>; now: () => number; open: (url: string) => void }

export const REAL_OPEN: OpenDeps = {
  // no-cors: an opaque answer is enough to know something listens there; a refused connection rejects.
  reachable: (url) => fetch(url, { mode: "no-cors", cache: "no-store", signal: AbortSignal.timeout(CHECK_TIMEOUT_MS) }).then(() => true, () => false),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  now: Date.now,
  open: (url) => window.location.assign(url),
};

/** Opens the new address on Settings › System, at Other devices: adding one is the next step. The same address with another hash would not load again, so that one reloads. */
export function openInSettings(url: string): void {
  if (new URL(url).origin !== window.location.origin) return window.location.assign(`${url}/${DEVICES_HREF}`);
  window.location.hash = DEVICES_HREF;
  window.location.reload();
}

/** Checks every URL once a second until one answers, then opens it. False when none did within `withinMs` (the old address is back by then). */
export async function openWhenUp(urls: string[], withinMs: number, d: OpenDeps = REAL_OPEN): Promise<boolean> {
  for (const end = d.now() + withinMs; d.now() < end; await d.sleep(CHECK_EVERY_MS)) {
    for (const url of urls) {
      if (await d.reachable(url)) { d.open(url); return true; }
    }
  }
  return false;
}
