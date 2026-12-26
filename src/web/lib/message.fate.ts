// What became of a message, and what a request cost, in the few words the page has room for. Pure; the host sends the facts.
import type { FateState, MessageFate, RequestCost } from "../../board/journey.types.ts";
import { fmtInt, fmtUsd, plural } from "./format.ts";
import { words } from "../../lang/lang.ts";
import { REQUEST_WORDS } from "./requests.words.ts";
import { journeyWord } from "./workspace.journey.ts";

/** A message nobody filed for this long is not picked up yet. */
export const NOT_PICKED_UP_MS = 10 * 60_000;

const SAY = words(
  {
    noted: "Noted", cancelled: "Cancelled", notPickedUp: "Not picked up yet",
    cost: (about: boolean, usd: string, helpers: number) => `This request: ${about ? "about " : ""}${usd}${helpers ? `, ${plural(helpers, "helper")}` : ""}`,
  },
  {
    noted: "Dicatat", cancelled: "Dibatalkan", notPickedUp: "Belum diambil",
    cost: (about, usd, helpers) => `Permintaan ini: ${about ? "sekitar " : ""}${usd}${helpers ? `, ${fmtInt(helpers)} helper` : ""}`,
  },
);

/** The same words as on the request's card. */
function wordOf(state: FateState): string {
  if (state === "unfiled" || state === "next") return SAY().noted;
  if (state === "cancelled") return SAY().cancelled;
  // Its chat is there to check it, so it is not put on the reader.
  return state === "checking" ? REQUEST_WORDS().beingChecked : journeyWord(state);
}

/** `answering`: the turn that runs now is this message's. */
export function fateWord(f: Pick<MessageFate, "state" | "at">, now: number, answering: boolean): string {
  if (answering && (f.state === "unfiled" || f.state === "next")) return wordOf("working");
  return f.state === "unfiled" && now - f.at >= NOT_PICKED_UP_MS ? SAY().notPickedUp : wordOf(f.state);
}

/** The owner has a reason to look: nobody took it up, it waits for him, or it is stuck. */
export const fateWarns = (word: string): boolean => word === SAY().notPickedUp || word === wordOf("waiting") || word === wordOf("stuck");

/** "This request: about $4.10, 2 helpers". */
export const requestCostText = (c: RequestCost): string => SAY().cost(c.about, fmtUsd(c.usd), c.helpers ?? 0);
