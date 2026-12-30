import { echoOf, wordsOf } from "@/lib/conversation.bargein.ts";
import { CONV, endWords, phantomThanks } from "@/lib/conversation.vad.ts";
import { isStopWord } from "../../voice/quick.words.ts";

// What a sound over a spoken reply does once its words are known: the one place that decides it. Pure.

/** "on": the reply plays on; "stop": it stops for good; "+row": the words also wait as "Heard, not sent"; "turn": they are his turn, judged
 *  like any other (finishTurn). */
export type Outcome = "on" | "stop" | "stop+row" | "on+row" | "turn";

/** `clear`: its clear voice (addClear); `said`: the words of the reply's last clips; `brief`: it was too short to pause the reply. */
export interface Heard { text: string; clear: number | null; said: readonly string[]; brief: boolean }

/** The whole text is a word to stop, also said twice ("Stop, stop."). */
function stops(text: string): boolean {
  const said = [...new Set(wordsOf(text))].join(" ");
  return endWords(said) || /^hentikan(?: (?:dulu|ya))*$/.test(said);
}

/** The order of these lines is the rule: the first that matches wins. */
export function outcomeOf({ text, clear, said, brief }: Heard): Outcome {
  if (!wordsOf(text).length || phantomThanks(text, clear)) return "on";
  const stop = stops(text);
  if (stop && !brief) return "stop"; // it kept its level through the duck, so it is no echo, whatever the reply says
  const lone = stop || (brief && isStopWord(text));
  if (echoOf(text, said.slice(lone ? -2 : 0).join(" "))) return "on"; // a stop word the reply said long ago is his
  if (!brief) return "turn";
  if (lone) return stop ? "stop" : "stop+row"; // "jangan" may also be an answer
  return (clear ?? 0) >= CONV.CLEAR_MS ? "on+row" : "on";
}
