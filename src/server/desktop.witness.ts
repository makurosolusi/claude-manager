import type { Witness } from "../desktop/desktop.audit.ts";
import { aboutOf, cutName, hasDot, isDots, isProtected, isTextField, type Judged, nameOf, NEWLINE_RE } from "../desktop/desktop.gate.ts";
import { type Act, type AskChoice, type Claim, type Closes, CONSEQUENCES_MEAN, type Consequence, type Probe, type Risk } from "../desktop/desktop.types.ts";
import { tidy } from "../desktop/desktop.words.ts";
import { unsaid } from "../desktop/desktop.zones.ts";
import type { PressQuestion } from "./desktop.second.ts";

// What becomes of a verdict once the two witnesses are heard: the agent's claim, and the second look at the picture
// (docs/plans/ask-by-consequence-t2674.md). Pure. A witness may raise a question; none takes one away that a rule asks.

/** The kind of question each word is. */
const RISK_OF: Record<Exclude<Consequence, "none">, Risk> = { send: "send", call: "send", delete: "delete", pay: "pay", post: "publish", leave: "login", accept: "sign", run: "protected-app" };

const FIRST_WORD = `"none: …". The first word is one of these: ${CONSEQUENCES_MEAN}. The words after it are the question the owner reads, in his language: what goes out and to whom, not how the button looks.`;
const SAY_WHAT = `This has no name. Look at the picture and end the step with what it leads to, as ${FIRST_WORD}`;
const SAY_WHAT_KEY = `Nobody can tell what this key does here. Look at the picture and end the step with what it leads to, as ${FIRST_WORD}`;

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
export type Settled = { go: true; lean?: true } & Leads | { ask: Risk; name: string; closes?: Closes; /** In claude-manager's own window. */ ours?: true } & Leads | { refuse: "bad-input"; what: string } | { look: true };

export function settle(judged: Exclude<Judged, { refuse: unknown }>, { act, probe, claim, yes, choice, seen }: Heard): Settled {
  if ("ask" in judged) return choice === "nothing" && !judged.ours ? { go: true } : { ask: judged.ask, name: judged.name, ...(judged.closes ? { closes: judged.closes } : {}), ...(judged.ours ? { ours: true } : {}) };
  if (yes || choice === "nothing") return { go: true };
  const own = "unknown" in judged ? judged.name : ownName(act, probe);
  const asked = (word: Exclude<Consequence, "none">, by: Witness): Settled => ({ ask: RISK_OF[word], name: own || cutName(tidy(claim?.what ?? "")), leads: word, by });
  if (claim && claim.leads !== "none") return asked(claim.leads, "agent");
  if ("go" in judged) return judged;
  // In a protected program the second look decides alone about what has a name.
  if (!claim && !(judged.unknown === "protected-app" && judged.name)) return { refuse: "bad-input", what: act.verb === "key" || act.verb === "type" ? SAY_WHAT_KEY : SAY_WHAT };
  if (choice === "risky") {
    if (seen === undefined) return { look: true };
    if (seen === "none") return { go: true, lean: true, leads: seen, by: "look" };
    if (seen !== null) return asked(seen, "look");
  }
  return { ask: judged.unknown, name: own || cutName(tidy(claim?.what ?? "")) };
}

/** Never a window's title or a file's path. */
const ownName = (act: Act, probe: Probe): string => (act.verb === "window" || act.verb === "file" ? "" : (unsaid(probe) ?? cutName(aboutOf(act, probe.target))));

/** The most outside text a question quotes; a longer one is no question, as nobody would have judged its end. */
const QUOTED_MAX = 1_000;
/** Outside text as it stands in the question; null when any of it would be missing there. Its own quotes are turned, so that they never end ours. */
const quoted = (text: string): string | null => (Array.from(text).length <= QUOTED_MAX && !/\p{Cc}/u.test(text) ? `"${text.replaceAll('"', "”")}"` : null);
const seconds = (ms: number): string => {
  const n = Math.max(1, Math.ceil(ms / 1_000));
  return n === 1 ? "1 second" : `${n} seconds`;
};

function clickWords({ button, count = 1, hold = [], ms }: Extract<Act, { verb: "click" }>): string | null {
  const ways: (string | false)[] = [
    button === "right" && "right-clicking it", button === "middle" && "clicking it with the middle button",
    count === 2 && "double-clicking it", count === 3 && "clicking it 3 times", hold.length > 0 && `clicking it with ${[...hold].sort().join(" and ")} held down`,
    ms !== undefined && `holding the mouse button down on it for ${seconds(ms)}`,
  ];
  const [way = "pressing it", ...more] = ways.filter((w) => w !== false);
  return more.length ? null : way; // two at once have no words that were tried
}

/** The beginning of a name, as an agent may write it: what it stands for is not said. */
const isCut = (name: string): boolean => /(?:…|\.\.\.)\s*$/u.test(name);

/** The words between "What does" and "lead to?", each tried on pictures: change none without a new trial. Null: there are none for this act. */
function wordsOf(act: Act, probe: Probe): PressQuestion["press"] | null {
  const says = (on: PressQuestion["press"]["on"], words: string | null) => (words === null ? null : { on, words });
  const around = (before: string, text: string, after = "") => {
    const q = quoted(text);
    return q && `${before} ${q}${after}`;
  };
  switch (act.verb) {
    case "click": return says("control", clickWords(act));
    case "key": {
      const key = act.keys.replace(/\s+/g, "");
      return says("field", act.ms !== undefined ? `holding ${key} down for ${seconds(act.ms)} there` : act.times !== undefined ? `pressing ${key} ${act.times} times there` : `pressing ${key} there`);
    }
    case "type": case "fill":
      if (!act.text) return null; // it empties the field
      if (!NEWLINE_RE.test(act.text)) return says("field", around("typing", act.text, " there"));
      return isTextField(probe.target) ? says("field", "pressing enter there") : null; // in a field only its Enter is unknown
    case "drag": return probe.end || act.hold?.length ? null : says("control", "dragging it to another place in this window");
    case "draw": return (isProtected(probe) ? isDots(act) : hasDot(act)) ? says("control", "pressing it") : null; // elsewhere its long strokes need no look
    case "set": return says("control", around("setting it to", act.value));
    case "pick": return act.rows.length === 1 && !isCut(act.rows[0]!) ? says("control", around("choosing", act.rows[0]!, " in it")) : null;
    case "choose": {
      const found = nameOf(probe.target), last = found || act.path.at(-1)!; // as the menu says it, not as it was asked for
      return found || !isCut(last) ? says("menu", around("choosing", [...act.path.slice(0, -1), last].join(" > "), " in the menu bar")) : null;
    }
    default: return null;
  }
}

/** What the second look is asked: nothing of what the agent said. Null: it cannot be asked exactly this, or an older helper gave no picture. */
export function pressOf(act: Act, probe: Probe): PressQuestion | null {
  const { app, view } = probe, press = view ? wordsOf(act, probe) : null;
  if (!view || !press) return null;
  const guarded = isProtected(probe) && { guarded: true as const };
  if (press.on === "menu") return { app, image: view.image, size: view.size, press, ...guarded };
  return view.px && view.crop ? { app, ...view, press, ...guarded } : null;
}
