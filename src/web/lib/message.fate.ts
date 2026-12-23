// What became of a message, and what a request cost, in the few words the page has room for. Pure; the host sends the facts.
import type { FateState, MessageFate, RequestCost } from "../../board/journey.types.ts";
import { fmtUsd, plural } from "./format.ts";
import { JOURNEY_WORD, STEP_WORD } from "./workspace.journey.ts";

/** A message nobody filed for this long is not picked up yet. */
export const NOT_PICKED_UP_MS = 10 * 60_000;

/** The same words as on the request's card. */
const WORD: Record<FateState, string> = { ...JOURNEY_WORD, unfiled: "Noted", next: "Noted", checking: STEP_WORD.checking, cancelled: "Cancelled" };
const NOT_PICKED_UP = "Not picked up yet";

/** `answering`: the turn that runs now is this message's. */
export function fateWord(f: Pick<MessageFate, "state" | "at">, now: number, answering: boolean): string {
  if (answering && (f.state === "unfiled" || f.state === "next")) return WORD.working;
  return f.state === "unfiled" && now - f.at >= NOT_PICKED_UP_MS ? NOT_PICKED_UP : WORD[f.state];
}

/** The owner has a reason to look: nobody took it up, it waits for him, or it is stuck. */
export const fateWarns = (word: string): boolean => word === NOT_PICKED_UP || word === WORD.waiting || word === WORD.stuck;

/** "This request: about $4.10, 2 helpers". */
export const requestCostText = (c: RequestCost): string =>
  `This request: ${c.about ? "about " : ""}${fmtUsd(c.usd)}${c.helpers ? `, ${plural(c.helpers, "helper")}` : ""}`;
