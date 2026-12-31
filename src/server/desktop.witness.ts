import type { Witness } from "../desktop/desktop.audit.ts";
import { aboutOf, cutName, type Judged } from "../desktop/desktop.gate.ts";
import type { Act, AskChoice, Claim, Consequence, Probe, Risk } from "../desktop/desktop.types.ts";
import { tidy } from "../desktop/desktop.words.ts";
import { unsaid } from "../desktop/desktop.zones.ts";
import type { PressQuestion } from "./desktop.second.ts";

// What becomes of a verdict once the two witnesses are heard: the agent's claim, and the second look at the picture
// (docs/plans/ask-by-consequence-t2674.md). Pure. A witness may raise a question; none takes one away that a rule asks.

/** The kind of question each word is. */
const RISK_OF: Record<Exclude<Consequence, "none">, Risk> = { send: "send", call: "send", delete: "delete", pay: "pay", post: "publish", leave: "login", accept: "sign" };

const FIRST_WORD = `"none: …". The first word is one of none, send, call, delete, pay, post, leave, accept; none only when one more press puts it back.`;
const SAY_WHAT = `This has no name. Look at the picture and end the step with what it is and leads to, as ${FIRST_WORD}`;
const SAY_WHAT_KEY = `Nobody can tell what this key does here. Look at the picture and end the step with what it does and leads to, as ${FIRST_WORD}`;

export interface Heard {
  act: Act;
  probe: Probe;
  claim?: Claim;
  /** His Yes for this very action is there. */
  yes: boolean;
  choice: AskChoice;
  /** The second look's word about this probe; null: it had none. Undefined: it was not asked yet. */
  seen?: Consequence | null;
}
type Leads = { leads?: Consequence; by?: Witness };
/** look: the second look is to be asked first. lean: it stands on the picture, so what is around the target must stay the same. */
export type Settled = { go: true; lean?: true } & Leads | { ask: Risk; name: string } & Leads | { refuse: "bad-input"; what: string } | { look: true };

export function settle(judged: Exclude<Judged, { refuse: unknown }>, { act, probe, claim, yes, choice, seen }: Heard): Settled {
  if ("ask" in judged) return choice === "nothing" && !judged.ours ? { go: true } : { ask: judged.ask, name: judged.name };
  if (yes || choice === "nothing") return { go: true };
  const own = "unknown" in judged ? judged.name : ownName(act, probe);
  const asked = (word: Exclude<Consequence, "none">, by: Witness): Settled => ({ ask: RISK_OF[word], name: own || cutName(tidy(claim?.what ?? "")), leads: word, by });
  if (claim && claim.leads !== "none") return asked(claim.leads, "agent");
  if ("go" in judged) return judged;
  if (!claim) return { refuse: "bad-input", what: act.verb === "key" || act.verb === "type" ? SAY_WHAT_KEY : SAY_WHAT };
  if (choice === "risky") {
    if (seen === undefined) return { look: true };
    if (seen === "none") return { go: true, lean: true, leads: seen, by: "look" };
    if (seen !== null) return asked(seen, "look");
  }
  return { ask: judged.unknown, name: own || cutName(tidy(claim.what)) };
}

/** Never a window's title or a file's path. */
const ownName = (act: Act, probe: Probe): string => (act.verb === "window" || act.verb === "file" ? "" : (unsaid(probe) ?? cutName(aboutOf(act, probe.target))));

/** What the second look is asked: nothing of what the agent said. Null: an older helper gave no picture. */
export function pressOf(act: Act, { app, view }: Probe): PressQuestion | null {
  if (!view) return null;
  const press: PressQuestion["press"] = act.verb === "key" ? { do: "key", key: act.keys } : act.verb === "type" || act.verb === "fill" ? { do: "type", text: act.text } : { do: "click" };
  return { app, ...view, press };
}
