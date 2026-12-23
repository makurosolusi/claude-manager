import type { Database } from "bun:sqlite";
import { localDate, type GoOnSettings } from "../config/config.smart.ts";
import type { ManagerRecord } from "./host.types.ts";
import type { ManagerRegistry } from "./manager.registry.ts";
import { anchorFor } from "./task.mode.ts";

// S10: a chat the spending limit cut in the middle of his request goes on by itself once the limit is over. That starts a paid turn, so
// it is decided once, at the moment the limit lets go, and every doubt means no: the chat then keeps its "Go on" button.

/** A cut older than this is not gone on with: what it was about may be old by now. */
export const GO_ON_MAX_MS = 12 * 3_600_000;

export interface GoOnFacts {
  now: Date;
  /** When the owner himself pressed "+$5 for today" last, today. */
  pressedAt?: string;
  settings: GoOnSettings;
  /** The request it was cut in is still open. */
  open: boolean;
}

/** Whether the limit that cut `m` ended in a way that lets it go on: his own press after the cut, or a new day. Null = it waits for him. */
export function goesOn(m: ManagerRecord, f: GoOnFacts): "added" | "new-day" | null {
  const { exit } = m;
  if (m.status !== "suspended" || m.pid !== null || exit?.reason !== "budget" || exit.wentOn) return null; // also: running again, or tried before
  if (exit.problem !== "interrupted" || !m.note) return null; // it had finished
  if (exit.cut?.by === "owner" || m.ownerStopHeld) return null; // he stopped it
  if (m.mode === "terminal" || m.unattended || m.continuedIn || !f.open) return null;
  const at = Date.parse(exit.at);
  if (!(f.now.getTime() - at <= GO_ON_MAX_MS)) return null;
  if (f.settings.afterAdd && f.pressedAt !== undefined && Date.parse(f.pressedAt) > at) return "added";
  return f.settings.newDay && localDate(new Date(at)) < localDate(f.now) ? "new-day" : null;
}

/** The request chat `id` was working on is still open: his last filed message, or the task it became. */
export const requestOpen = (db: Database | null, id: string): boolean => !!db && anchorFor(db, id, true).running;

export interface GoOnDeps {
  reg: Pick<ManagerRegistry, "goOn">;
  db: () => Database | null;
  settings: () => GoOnSettings;
  paused: (id: string) => boolean;
  log: (line: string) => void;
  now?: () => Date;
}

/** The budget's `onLift`: called once for each chat whose limit just let go. Never throws. */
export function goOnAfterPause(d: GoOnDeps): (m: ManagerRecord, pressedAt?: string) => Promise<void> {
  return async (m, pressedAt) => {
    try {
      const why = goesOn(m, { now: (d.now ?? (() => new Date()))(), pressedAt, settings: d.settings(), open: requestOpen(d.db(), m.id) });
      if (!why || d.paused(m.id)) return;
      d.log(`manager ${m.id}: the spending limit let go (${why === "added" ? "the owner added to today's limit" : "a new day"}); going on with its request`);
      await d.reg.goOn(m.id, m.exit!.at);
    } catch (err) {
      d.log(`manager ${m.id}: going on after the spending limit failed, it waits for the owner: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
}
