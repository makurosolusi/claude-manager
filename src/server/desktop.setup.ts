import { ASK_MS, type DesktopStatus, type Grants, type Which } from "../desktop/desktop.types.ts";
import { type BrokerDeps, errorText } from "./desktop.deps.ts";
import type { Link } from "./desktop.link.ts";

// The two macOS permissions: what is on, what was lost, and the help while the owner turns them on.

const POLL_MS = 1_000;
const RESTART_MS = 3_000;
/** A switch still off this long after [Open settings] is taken for a dead one. */
const DEAD_MS = 20_000;
/** How long one press of [Open settings] keeps the helper connected and looking. */
const SETUP_MS = ASK_MS;
const WHICH: readonly Which[] = ["ax", "screen"];

export interface Setup {
  /** The last known answer; null = never asked. */
  grants(): Grants | null;
  /** Both were on at once since this process knows the helper. */
  complete(): boolean;
  lost(): Which | null;
  hint(): Extract<DesktopStatus["hint"], "dead" | "old-row"> | null;
  take(g: Grants): void;
  reset(): void;
  /** Asks the helper again, once a second at most. Never throws. */
  poll(): Promise<void>;
  open(which: Which): Promise<void>;
  repair(which: Which): Promise<void>;
  /** The owner is turning the switches on. */
  active(): boolean;
  /** `quiet`: nobody uses the Mac, so the helper may be restarted. */
  tick(quiet: boolean): void;
}

export function createSetup(deps: Pick<BrokerDeps, "now" | "resetGrant" | "oldRowOn" | "openPane">, link: Link): Setup {
  let grants: Grants | null = null;
  let complete = false;
  let opened: Partial<Record<Which, number>> = {};
  let polledAt = -Infinity;
  let restartedAt = -Infinity;

  const missing = (which: Which) => grants !== null && !grants[which];
  const openedFor = (which: Which) => deps.now() - (opened[which] ?? Infinity);
  const active = () => WHICH.some((w) => !grants?.[w] && openedFor(w) >= 0 && openedFor(w) < SETUP_MS);

  function take(g: Grants) {
    grants = { ax: g.ax === true, screen: g.screen === true };
    if (grants.ax && grants.screen) complete = true;
    for (const w of WHICH) if (grants[w]) delete opened[w];
  }

  async function open(which: Which) {
    opened[which] = restartedAt = deps.now();
    try {
      await (await link.ensure()).call("ask-grant", { which });
    } catch (err) {
      console.error(`desktop: ask macOS for ${which}: ${errorText(err)}`); // the pane below still helps
    }
    await deps.openPane(which);
  }

  return {
    grants: () => grants,
    complete: () => complete,
    lost: () => (complete ? (WHICH.find(missing) ?? null) : null),
    hint() {
      if (WHICH.some((w) => missing(w) && openedFor(w) >= DEAD_MS)) return "dead";
      return !complete && missing("ax") && deps.oldRowOn() === true ? "old-row" : null;
    },
    take,
    reset() {
      grants = null;
      complete = false;
      opened = {};
      polledAt = restartedAt = -Infinity;
    },
    async poll() {
      if (deps.now() - polledAt < POLL_MS) return;
      polledAt = deps.now();
      const helper = await link.ensure().catch(() => null); // logged by the link
      if (!helper) return;
      try {
        const g = await helper.call<Grants>("grants");
        if (link.live() === helper) take(g);
      } catch (err) {
        console.warn(`desktop: read the permissions: ${errorText(err)}`);
      }
    },
    open,
    async repair(which) {
      try {
        take(await (await link.ensure()).call<Grants>("grants"));
      } catch (err) {
        throw new Error(`ask the helper for the permission ${which} before a reset: ${errorText(err)}`, { cause: err });
      }
      if (grants?.[which]) return; // it works, and a reset would take it away
      if (!(await deps.resetGrant(which))) throw new Error(`macOS did not reset the permission ${which}`);
      delete opened[which];
      await link.restart().catch(() => {}); // logged by the link; the pane still helps
      await open(which);
    },
    active,
    tick(quiet) {
      if (!quiet || !missing("screen") || !active() || opened.screen === undefined || link.opening() || deps.now() - restartedAt < RESTART_MS) return;
      restartedAt = deps.now();
      link.restart().catch(() => {}); // logged by the link
    },
  };
}
