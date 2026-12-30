import { echoOf, wordsOf } from "@/lib/conversation.bargein.ts";
import { sendsIt } from "@/lib/conversation.gate.ts";
import { pauseWords } from "@/lib/conversation.pause.ts";
import { CONV, endWords, phantomThanks } from "@/lib/conversation.vad.ts";
import { isStopWord } from "../../voice/quick.words.ts";

// What a sound over a spoken reply does once its words are known: the one place that decides it. Pure.

/** "on": the reply plays on; "stop": it stops for good; "+row": the words also wait as "Heard, not sent"; "send": the row goes out and
 *  "pause": the conversation pauses, and both stop the reply; "turn": they are his turn, judged like any other (finishTurn). */
export type Outcome = "on" | "stop" | "stop+row" | "on+row" | "send" | "pause" | "turn";

/** `clear`: its clear voice (addClear); `said`: the words of the reply's last clips; `brief`: it was too short to pause the reply; `row`:
 *  other words of his wait in the row already (asked only for a brief sound). */
export interface Heard { text: string; clear: number | null; said: readonly string[]; brief: boolean; row?: boolean }

/** The whole text is a word to stop, also said twice ("Stop, stop."). */
function stops(text: string): boolean {
  const said = [...new Set(wordsOf(text))].join(" ");
  return endWords(said) || /^hentikan(?: (?:dulu|ya))*$/.test(said);
}

/** The order of these lines is the rule: the first that matches wins. */
export function outcomeOf({ text, clear, said, brief, row = false }: Heard): Outcome {
  if (!wordsOf(text).length || phantomThanks(text, clear)) return "on";
  const stop = stops(text);
  if (stop && !brief) return "stop"; // it kept its level through the duck, so it is no echo, whatever the reply says
  const lone = stop || (brief && isStopWord(text));
  if (echoOf(text, said.slice(lone ? -2 : 0).join(" "))) return "on"; // a stop word the reply said long ago is his
  if (!brief) return "turn";
  if (stop) return "stop";
  const his = (clear ?? 0) >= CONV.CLEAR_MS;
  if (his && pauseWords(text)) return "pause";
  if (his && row && sendsIt(text)) return "send";
  // "jangan" may also be an answer. A brief word never takes the place of a sentence that waits.
  if (lone) return row ? "stop" : "stop+row";
  return his && !row ? "on+row" : "on";
}
