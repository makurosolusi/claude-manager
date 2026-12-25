import { loadConfigSync } from "../config/config.store.ts";
import { hostCall } from "../host/host.client.ts";
import { sleepingNow } from "../policy/policy.sleep.ts";
import { TELL_HOST_MS } from "../sounds/sounds.hook.ts";
import { previewSound } from "../sounds/sounds.preview.ts";
import type { SeenView } from "./browser.seen.hub.ts";

// The "browser_open" sound: it plays on the server machine when a browser we did not know about appears. No sound for the browsers
// there at the first look (a restart), for one the owner started, for a detected browser with an unknown starter (the owner's own
// terminal script), nor while the owner is asleep.

/** How long after the start a detected browser is taken as already open (the scan runs every 5 s; its first answer is not "new"). */
export const SEEN_GRACE_MS = 15_000;

/** What the chime needs of a session. */
export interface ChimeSession { id: string; startedBy?: "agent" | "owner" }

export interface ChimeDeps {
  /** Plays the sound; a failure is the caller's to log. */
  play(): Promise<unknown>;
  /** Tells the host, so open dashboard pages ring too. A rejection is ignored. */
  tell?(): Promise<unknown>;
  /** The owner sleeps now. */
  sleeping(): boolean;
  /** A sound that did not play. */
  onError(err: Error): void;
}

/** Whether one browser that just appeared should chime: an agent's session, or a detected browser with a known starter. */
export const chimes = (b: { session: ChimeSession } | { seen: Pick<SeenView, "starter"> }): boolean =>
  "session" in b ? b.session.startedBy !== "owner" : b.seen.starter !== null;

/** The chime: call `observe` with the browsers there are now, at every scan. The first call only learns what is already open. */
export function createBrowserChime(deps: ChimeDeps, clock: () => number = Date.now) {
  let known: Set<string> | null = null;
  const born = clock();
  return {
    observe(sessions: readonly ChimeSession[], seen: readonly (Pick<SeenView, "starter"> & { id: string })[]): void {
      const now = new Set([...sessions.map((s) => s.id), ...seen.map((s) => s.id)]);
      const before = known;
      known = now;
      if (!before) return;
      // The process scan has its first answer a few seconds after the start: what it finds then was open already.
      const scanning = clock() - born < SEEN_GRACE_MS;
      const fresh = sessions.some((s) => !before.has(s.id) && chimes({ session: s })) || (!scanning && seen.some((s) => !before.has(s.id) && chimes({ seen: s })));
      if (!fresh || deps.sleeping()) return;
      deps.play().catch((err: unknown) => deps.onError(err instanceof Error ? err : new Error(String(err))));
      // Silent by design: no host, one without the verb, or a slow one only means the pages stay quiet this time.
      deps.tell?.().catch(() => undefined);
    },
  };
}

/** The real chime: the saved `browser_open` sound, silent in the test run (CLAUDE_MANAGER_NO_OS_NOTIFY=1, set by test/test.preload.ts). */
export function realChimeDeps(): ChimeDeps {
  return {
    play: () => (process.env.CLAUDE_MANAGER_NO_OS_NOTIFY === "1" ? Promise.resolve() : previewSound({ event: "browser_open" })),
    tell: () => (process.env.CLAUDE_MANAGER_NO_OS_NOTIFY === "1" ? Promise.resolve() : hostCall({ verb: "sound.rang", args: { event: "browser_open" } }, { timeoutMs: TELL_HOST_MS, gapRetry: false })),
    sleeping: () => {
      try {
        return sleepingNow(loadConfigSync().policy?.sleep, new Date());
      } catch (err) {
        console.warn(`dashboard: sleep mode unreadable, the browser sound plays as usual: ${(err as Error).message}`);
        return false;
      }
    },
    // "has no sound (off)" is the owner's choice, not a failure.
    onError: (err) => { if (!err.message.includes("has no sound")) console.warn(`dashboard: the browser sound did not play: ${err.message}`); },
  };
}
