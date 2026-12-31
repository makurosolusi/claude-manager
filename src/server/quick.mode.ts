import { machineName } from "../host/manager.label.ts";
import type { QuickMode, QuickWhy } from "../voice/quick.types.ts";
import type { QuickWorks } from "../voice/quick.words.ts";
import { desktop, type DesktopBroker } from "./desktop.broker.ts";
import { QUICK_AGENT } from "./quick.steps.ts";

// The on screen mode: which manager this Mac is used with now, and in which program (docs/plans/on-screen-mode-t2674.md, D1).
// One mode per Mac, in memory only.

const IDLE_MS = 5 * 60_000, QUIET_MS = 2 * 60_000, DID_MAX = 6, PASSES_MAX = 2;
const DONE_WORDS = new Set(["selesai", "sudah", "cukup", "udah", "sudah selesai", "sudah cukup", "done", "that's all", "stop"]);
const POLITE = "(?:ya|ok|oke)";
const AROUND = new RegExp(`^(?:${POLITE} )+|(?: ${POLITE})+$`, "g");

/** His whole message says that he is done with the program. A question mark is kept: "sudah?" asks. */
export const saysDone = (text: string): boolean =>
  DONE_WORDS.has(text.toLowerCase().replace(/[’‘]/g, "'").replace(/[.,!…;:]+/g, " ").replace(/\s+/g, " ").trim().replace(AROUND, ""));

export interface QuickModeDeps {
  broker: Pick<DesktopBroker, "view" | "status">;
  mac(): string;
  now(): number;
}
export interface Closed { why: QuickWhy; sure: boolean }
export type QuickModeStore = ReturnType<typeof createQuickMode>;

export function createQuickMode(d: QuickModeDeps) {
  let on: { managerId: string; app: string | null; usedAt: number; did: string[]; didAt: number | null; passes: number } | null = null;
  let ends = 0;
  /** Managers whose mode he ended: when, or when their last list after that was over. */
  const ended = new Map<string, number>();

  function held(managerId: string): typeof on {
    if (on?.managerId !== managerId) return null;
    const { state } = d.broker.view();
    if (d.now() - on.usedAt >= IDLE_MS || state === "off" || state === "unsupported") on = null;
    return on;
  }

  function waits(): Pick<QuickMode, "waits" | "who"> {
    const { state, user } = d.broker.view();
    if (state === "locked" || state === "stopped") return { waits: state };
    if (user && user.id !== QUICK_AGENT.id) return { waits: "busy", who: user.name };
    return state === "paused" ? { waits: "paused" } : {};
  }

  function end(managerId: string): void {
    if (on?.managerId !== managerId) return;
    on = null;
    ends++;
  }

  return {
    /** Something was done for this manager, or he turned it on. `app` null: not known, the one of before stays. */
    use(managerId: string, app: string | null, did: string[] = []): void {
      ended.delete(managerId);
      const was = held(managerId);
      const now = d.now();
      on = {
        managerId, app: app ?? was?.app ?? null, usedAt: now, passes: 0,
        did: [...(was?.did ?? []), ...did].slice(-DID_MAX), didAt: did.length ? now : (was?.didAt ?? null),
      };
    },
    /** His words were judged to be for the manager. */
    passed(managerId: string): void {
      const it = held(managerId);
      if (it && ++it.passes >= PASSES_MAX) end(managerId);
    },
    end,
    /** He ended it himself. */
    endedByHim(managerId: string): void {
      end(managerId);
      ended.set(managerId, d.now());
    },
    /** A list of this manager's own that came at `came` leaves the mode off: he ended it, and this is still the same work. */
    quiet(managerId: string, came: number): boolean {
      const at = ended.get(managerId);
      if (at === undefined) return false;
      if (came - at < QUIET_MS) return (ended.set(managerId, d.now()), true);
      ended.delete(managerId);
      return false;
    },
    /** The program is not there any more. */
    gone(managerId: string, app: string): void {
      if (on?.app === app) end(managerId);
    },
    /** Goes up when a mode was ended: an order from before does not turn it on again. */
    ends: () => ends,
    works(managerId: string): QuickWorks | undefined {
      const it = held(managerId);
      return it ? { app: it.app, mac: d.mac(), lastMs: it.didAt === null ? null : d.now() - it.didAt, did: [...it.did] } : undefined;
    },
    of(managerId: string): QuickMode | null {
      const it = held(managerId);
      return it && { managerId, app: it.app, mac: d.mac(), ...waits() };
    },
    /** Why this Mac can't be used at all; null when it can. `sure`: not only for want of an answer. */
    async closed(): Promise<Closed | null> {
      let v = d.broker.view();
      // Without an answer of the helper the view says needs-grant with no grant: only `status` finds out, as it does whether a lost one is back.
      const unknown = () => v.state === "needs-grant" && !v.grants.ax && !v.grants.screen;
      if (unknown() || v.lost) v = await d.broker.status();
      if (v.state === "off" || v.state === "unsupported") return { why: v.state, sure: true };
      return v.lost || v.state === "needs-grant" ? { why: "permission", sure: !!v.lost || !unknown() } : null;
    },
  };
}

/** The one of this process. */
export const quickMode = createQuickMode({ broker: desktop, mac: () => machineName(), now: () => Date.now() });
