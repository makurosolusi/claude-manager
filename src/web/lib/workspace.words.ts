// The words the workspace page uses, one per thing (F10). A new string uses `say`; test/web.words.test.ts fails on a word of `not`.

/** `say`: the page's word. `not`: other words for the same thing; a lower-case one counts in any case and as a plural, one with a capital only as written. */
export interface PageWord { say: string; means: string; not: readonly string[] }

export const WORDS: readonly PageWord[] = [
  { say: "helper", means: "an agent a manager gave a part of the work to", not: ["worker", "subagent", "sub-agent"] },
  { say: "Overview", means: "the column of widgets beside the chat", not: ["the dock", "right rail"] },
  { say: "Needs you", means: "the list of what waits on the owner", not: ["needs attention", "action required"] },
  { say: "Working now", means: "who and what runs at this moment", not: ["running now"] },
  { say: "Schedule", means: "the window with everything that runs on its own", not: ["Jobs"] },
  { say: "memory", means: "how much more a chat can hold", not: ["context window", "context left"] },
  { say: "Don't ask", means: "the mode in which Claude runs without asking", not: ["bypass permission", "skip permission", "yolo"] },
];

const pattern = (twin: string) => new RegExp(`(?<![\\w-])${twin}${/^[A-Z]/.test(twin) ? "" : "s?"}(?![\\w-])`, /^[A-Z]/.test(twin) ? "g" : "gi");

/** The banned twins in `text`, with the word to use instead. */
export const twinsIn = (text: string): { found: string; say: string }[] =>
  WORDS.flatMap((w) => w.not.flatMap((n) => [...text.matchAll(pattern(n))].map((m) => ({ found: m[0], say: w.say }))));
