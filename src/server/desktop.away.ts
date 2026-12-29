import type { Agent, Reason, Step } from "../desktop/desktop.types.ts";
import { lookBehind, refusal, type Refusal } from "./desktop.say.ts";
import type { NotDone, Turn } from "./desktop.step.ts";

// A window behind that the owner put away: minimised, hidden or on another desktop (docs/plans/desktop-build-t2081.md, section 17).
// Its agent waits. Nothing here, and nothing it asks the helper for, brings a window back.

/** The shortest time between two looks whether a window is back. Only the agent's own `wait` causes them. */
const LOOK_MS = 1_000;
/** A look that ended with one of these says nothing about the window: the next one asks again. */
const UNKNOWN: ReadonlySet<Reason> = new Set(["away", "paused", "locked", "busy", "asking"]);
/** So may one look answer while the window comes back: it is drawn before its program tells of it. More in a row mean what they say. */
const ODD: ReadonlySet<Reason> = new Set(["changed", "helper"]);
const ODD_MAX = 5;

/** `odd`: how many looks in a row were. */
interface Away { app: string; behind: NonNullable<Turn["behind"]>; looked: number; odd: number }

export interface AwayHost {
  now(): number;
  /** Asks the helper for that window, or the program while no window was found. Null: it is on the screen. */
  look(agent: Agent, behind: Away["behind"], app: string): Promise<Refusal | null>;
}

export function createAway(host: AwayHost) {
  const all = new Map<string, Away>();
  return {
    /** A step or call of this agent was refused for it. */
    found({ agent, behind, app = "" }: Turn) {
      if (behind !== undefined) all.set(agent.id, { app, behind, looked: host.now(), odd: 0 });
    },
    /** The program's own name, while the window this agent works in is away. */
    app: (agentId: string): string | null => all.get(agentId)?.app ?? null,
    drop: (agentId: string) => void all.delete(agentId),
    clear: () => all.clear(),
    /** What `wait` answers for it; null when this agent waits for no window. */
    async waits(agent: Agent): Promise<Refusal | null> {
      const it = all.get(agent.id);
      if (!it) return null;
      const since = host.now() - it.looked;
      if (since >= 0 && since < LOOK_MS) return refusal("away", { name: it.app }); // a clock set back never makes it wait
      it.looked = host.now();
      const no = await host.look(agent, it.behind, it.app);
      if (all.get(agent.id) === it) { // a newer entry belongs to a newer call
        if (no?.refused === "away") it.odd = 0;
        else if (no && (ODD.has(no.refused) || (typeof it.behind === "string" && noWindow(no))) && ++it.odd <= ODD_MAX) return refusal("away", { name: it.app });
        // Closed, ended or back: there is nothing to wait for.
        if (!(no && UNKNOWN.has(no.refused))) all.delete(agent.id);
      }
      return no && lookBehind(no, it.app);
    },
  };
}

/** The helper's sentence for a pinned window whose program ended says so, but with the code of a closed window. */
export const ended = (err: unknown): boolean => /\bis not running\b/.test((err as Error).message);
/** By name (`windowOf` in native/desktop/Behind.swift) the helper refuses a program that ended, one that runs twice and one without a window with the same code: only the sentence tells them apart. */
const noWindow = (no: Refusal): boolean => no.refused === "bad-input" && /" has no window on the screen\./.test(no.message);

/**
 * What is left of a step that the window's going cut short, so that nothing is typed twice; "done" when nothing is. Null: whatever else had
 * begun may have happened, and is not repeated.
 */
export function restOf(step: Step, why: NotDone, app: string): { step: Step; why: Refusal } | "done" | null {
  if (!("refused" in why) || why.refused !== "away" || !why.began || step.do !== "act") return null;
  const { act } = step, { typed, presses } = why;
  const told = (more: string): Refusal => {
    const no = refusal("away", { name: app, typed, presses });
    return { ...no, message: `${no.message} ${more}` };
  };
  if (act.verb === "fill") return { step, why: told("The rest of the list fills the field anew.") }; // it replaces what is there
  if (act.verb !== "type" || typed === undefined) return null;
  const left = [...act.text].slice(typed).join(""); // the helper counts code points, as this does
  return left ? { step: { ...step, act: { ...act, text: left } }, why: told(`${typed} characters were typed; the rest of the list types only the others.`) } : "done";
}
