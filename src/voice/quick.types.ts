import type { Reason } from "../desktop/desktop.types.ts";

// What the page and the dashboard say to each other about a quick answer (docs/plans/voice-commands-build-t2373.md, Shape 4).

// The dashboard owes the manager every ending with a note. The page takes the note along with his words, but the debt is gone only when it
// says told; untold, or nothing for two minutes, and the dashboard tells the manager itself.

export interface QuickCall {
  /** start: he begins to speak, get ready. hint: the words so far. go: the pause is long enough. more: how far the steps are.
   *  drop: the answer is not wanted, steps that have begun go on. leave: the page waits no longer and his words go to the manager, so
   *  what began under this turn is cancelled. stop: he stops what moves, whatever the turn.
   *  told: the turn's note went out with his words. untold: it can't any more.
   *  words: `text` is all he said for this order, to be kept with it.
   *  on, off: the on screen mode is turned on or off by hand.
   *  ready: he is about to write, the waiting model may start. */
  do: "start" | "hint" | "go" | "more" | "drop" | "leave" | "stop" | "told" | "untold" | "words" | "on" | "off" | "ready";
  managerId: string;
  /** One conversation on one open page; turns are counted per page. */
  page: string;
  /** The number of the hint a go, more, drop or stop belongs to. */
  turn: number;
  text?: string;
  /** hint, go: ms since a voice other than his was heard; absent when none is known. */
  otherMs?: number;
  /** hint, go: he typed `text`, it was not spoken. */
  typed?: true;
  /** on: the program he works in, when known. */
  app?: string;
}

/** The on screen mode: follow-ups go to the program he is in. `app` null: the program is not known. `waits`, `who`: why no step
 *  can run now, and who uses the Mac. */
export interface QuickMode { managerId: string; app: string | null; mac: string; waits?: QuickWhy; who?: string }

/** Why a step was not done: the broker's own refusals, a cancelled order, a line nobody can read. */
export type QuickWhy = Reason | "cancelled" | "bad-line";
/** Why an order ended although no step ended it. manager: the rest is for the manager. broke-off: the quick answer broke off.
 *  too-long: not over after its last answer. unsaid: its closing sentence could not be spoken. closing: the dashboard was closed. */
export type QuickHalt = "manager" | "broke-off" | "too-long" | "no-screen" | "unsaid" | "closing" | "error";

/** pass without a note: his words go to the manager as always. A note: they go with it. Neither: nothing is sent.
 *  hold: the words are not for the manager, or that can't be told; never with a note. */
export interface QuickOut {
  kind: "say" | "steps" | "pass" | "hold";
  /** pass: nobody judged the words in time, or the answer failed; unlike a pass that was decided. */
  late?: true;
  /** pass: nobody judged the words because another order or another device's turn stood in the way. */
  busy?: true;
  /** For the manager, in English; the page shows it nowhere but behind the message's chip. */
  note?: string;
  /** say: the sentence. steps: the step that runs now, as written; absent once it is over. */
  line?: string;
  /** The Mac that is moved, by name. */
  mac: string;
  /** steps: what is done so far, as written, in order. */
  did?: string[];
  /** steps: sent, but nothing shows that it worked; absent when there is none. */
  unsure?: string[];
  /** Over before all was done: why. The page has the words for it. */
  why?: QuickWhy | QuickHalt;
  /** Who uses the Mac, when `why` is "busy" and it is known. */
  who?: string;
  /** The step that failed, as written, when `why` is about a thing: not-found, ambiguous, covered or disabled. */
  about?: string;
  /** steps: not over yet; ask again with "more". */
  more?: boolean;
  /** The sentence said after steps. */
  said?: string;
  /** The on screen mode after this answer; null: it is off; absent: nothing is told about it. */
  mode?: QuickMode | null;
}

/** An ended order as his chat shows it later. It is kept exactly when no message with his words went to the manager, so the chat
 *  never shows the same words twice. GET /api/quick?manager=<id> answers { orders: QuickPast[], open }, oldest first; open: an
 *  order of that chat still runs or its note is still owed, so the list may grow. */
export interface QuickPast {
  /** With `turn`: the page's own row of it, while that still stands. */
  page: string;
  turn: number;
  /** When he said it, ISO. */
  at: string;
  words: string;
  mac: string;
  /** The program it worked in, by macOS's name; left out when not known. */
  app?: string;
  /** done: all of it. stopped: he stopped it. handed: the manager was told to go on. */
  end: "done" | "stopped" | "handed";
  /** As in QuickOut, with typed text left out: `type "…"`, `fill "Name" "…"`. */
  did: string[];
  unsure: string[];
  /** handed: as in QuickOut. */
  why?: QuickWhy | QuickHalt;
  who?: string;
  about?: string;
  /** As in QuickOut. */
  said?: string;
  /** He typed the words. */
  typed?: true;
}
