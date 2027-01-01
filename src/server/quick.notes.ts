import type { QuickHalt, QuickWhy } from "../voice/quick.types.ts";
import { DESKTOP_NAME } from "../desktop/desktop.name.ts";

// What the manager is told about a quick order on the Mac, in plain words. He did not see it happen, so each text stands alone.

export interface OrderFacts {
  mac: string;
  words: string;
  /** He typed the words. */
  typed?: true;
  did: string[];
  unsure: string[];
  left: string[];
  why: QuickWhy | null;
  /** Who uses the Mac, when that is why. */
  who: string | null;
  /** Why it ended although no step failed. */
  halt: Halt | null;
}

/** `said`: the sentence that could not be spoken. */
export type Halt = { code: QuickHalt; said?: string };

const WORDS_MAX = 120;
/** How many answers of the session one order may take, the first one with them. */
export const ANSWERS_MAX = 7;

const HALT: Record<QuickHalt, (said?: string) => string> = {
  manager: () => "the rest is for the manager",
  "broke-off": () => "the quick answer broke off, so more may be missing",
  "too-long": () => `it was not over after ${ANSWERS_MAX} answers`,
  "no-screen": () => "the screen could not be read",
  unsaid: (said) => `this could not be said to him aloud: "${said}"`,
  closing: () => "the dashboard was closed",
  error: () => "an error in the dashboard",
};

// Shorter than the broker's own texts, which tell an agent which command to run next.
const WHY: Record<QuickWhy, string> = {
  off: `${DESKTOP_NAME} is off`,
  unsupported: "this computer can't be moved by voice yet",
  permission: "macOS turned off a permission",
  locked: "the Mac is locked",
  busy: "another agent is using the Mac",
  paused: "he has the mouse himself",
  asking: "a question to him is still open",
  stopped: "Stop was pressed for the Mac",
  "see-first": "the screen changed",
  changed: "the screen changed",
  secure: "that is a password field",
  never: "that window may not be touched",
  denied: "he did not allow it",
  helper: `the ${DESKTOP_NAME} helper did not answer`,
  "bad-input": "a step could not be carried out as written",
  "not-found": "nothing with that name is in the window",
  ambiguous: "more than one thing has that name",
  covered: "something else lies over it",
  disabled: "it is there but switched off",
  "not-as-typed": "it shows something else than was asked",
  "other-app": "another app came to the front",
  away: "its window is minimised, hidden or on another desktop",
  cancelled: "it was cancelled",
  "bad-line": "a step could not be read",
};

export const whyText = (why: QuickWhy): string => WHY[why];

function reasonText(o: Pick<OrderFacts, "why" | "who" | "halt">): string {
  if (o.why === "busy" && o.who) return `${o.who} is using the Mac`;
  if (o.why && !(o.why === "cancelled" && o.halt)) return WHY[o.why];
  return o.halt ? HALT[o.halt.code](o.halt.said) : "";
}

export const doneList = (o: Pick<OrderFacts, "did" | "unsure">): string[] => [...o.did, ...o.unsure.map((step) => `${step} (sent, not sure)`)];

const shortWords = (words: string): string => (words.length > WORDS_MAX ? `${words.slice(0, WORDS_MAX - 1)}…` : words);

export const CUT_OFF = "cut off, it began too late; if his words also reach you as a message, do not repeat what is done";

/** Why an order ended well for him although nobody saw the result. next-words: his next words came first. no-window: none could be read. */
export type Unseen = "next-words" | "no-window";
const UNSEEN: Record<Unseen, string> = {
  "next-words": "the steps were sent, but the result was not looked at, because his next words came",
  "no-window": "the steps were sent, but the result could not be seen, because no window could be read afterwards",
};
/** How it ended when no step failed; null: the screen showed what he wanted. */
export const sentText = (unseen: Unseen | null): string => (unseen ? UNSEEN[unseen] : "carried out, nothing more to do");

/** For words that gave up waiting: `words` are the earlier order's. */
export const waitingText = (mac: string, words: string, typed?: true): string =>
  `An earlier ${typed ? "" : "voice "}order is still running on his Mac (${mac}): "${shortWords(words)}". Nothing of these words was done.`;

/** `how`: what became of it, such as "he stopped it". */
export function orderText(o: OrderFacts, how: string): string {
  const words = shortWords(o.words);
  const parts = [`${o.typed ? "Order" : "Voice order"} on his Mac (${o.mac}), "${words}": ${how}.`];
  if (o.did.length) parts.push(`Done: ${o.did.join("; ")}.`);
  if (o.unsure.length) parts.push(`Sent, not sure it worked: ${o.unsure.join("; ")}.`);
  if (!o.did.length && !o.unsure.length) parts.push("Nothing was done.");
  if (o.left.length) parts.push(`Not done: ${o.left.join("; ")}.`);
  return parts.join(" ");
}

export const unfinishedText = (o: OrderFacts): string =>
  `${orderText(o, o.did.length || o.unsure.length ? "only partly carried out" : "not carried out")} Why: ${reasonText(o)}. Go on from here; do not repeat what is done.`;

export const saidNote = (line: string): string => `Already said to him aloud: "${line}". Do not repeat it; correct it only if it is wrong.`;

export const LOST_NOTE = "This voice order was begun on his Mac, but how far it came is not known. Look at the screen before doing it again.";
