import type { Act, ActResult, Ask, AskDetail, Reason } from "../desktop/desktop.types.ts";
import { refusalText } from "../desktop/desktop.words.ts";
import { type Lang, words } from "../lang/lang.ts";

// What the Desktop broker says: the card's sentence to the owner, and to the agent why it was refused and what to do next.

/** The page's own sentence (SAY in src/web/lib/desktop.ts, which needs React); test/desktop.broker.test.ts keeps them equal. */
const CARD = words(
  {
    verb: { click: "Click", drag: "Drag", scroll: "Scroll", type: "Type into", key: "Press" } satisfies Record<Act["verb"], string>,
    question: (verb: string, name: string, app: string) => `${verb} "${name}" in ${app}?`,
    detail: { text: "Text", keys: "Shortcut", to: "To" } satisfies Record<AskDetail["kind"], string>,
    chars: (n: number) => `(${n} characters)`,
    allow: "Let agents use this Mac again?",
  },
  {
    verb: { click: "Klik", drag: "Seret", scroll: "Gulir", type: "Ketik di", key: "Tekan" },
    question: (verb, name, app) => `${verb} "${name}" di ${app}?`,
    detail: { text: "Teks", keys: "Shortcut", to: "Ke" },
    chars: (n) => `(${n} karakter)`,
    allow: "Izinkan agent memakai Mac ini lagi?",
  },
);

/** The line under the question: what he allows besides the name. */
export function detailLine(detail: AskDetail, lang: Lang): string {
  const say = CARD(lang);
  const text = detail.kind === "text" ? `“${detail.text}”` : detail.text;
  return `${say.detail[detail.kind]}: ${text}${detail.chars === undefined ? "" : ` ${say.chars(detail.chars)}`}`;
}

export const askTitle = (ask: Pick<Ask, "verb" | "name" | "app">, lang: Lang): string => CARD(lang).question(CARD(lang).verb[ask.verb], ask.name, ask.app);
export const allowTitle = (lang: Lang): string => CARD(lang).allow;

/** For the refusals whose shared text does not say what to do now. */
const NEXT: Partial<Record<Reason, string>> = {
  unsupported: "Do the task without the Mac's mouse, or report that you cannot.",
  secure: "Ask the owner to type it, then go on.",
  never: "Do not try another way; report what you needed there.",
  helper: "Run `desktop see` to try once more; if that fails too, report it.",
  "bad-input": "Correct it and run the command again.",
};

export type Refusal = Extract<ActResult, { refused: Reason }>;

export function refusal(reason: Reason, values: { name?: string; n?: number; typed?: number; what?: string } = {}): Refusal {
  const message = [refusalText(reason, values), NEXT[reason]].filter(Boolean).join(" ");
  return { ok: false, refused: reason, message, ...(values.typed === undefined ? {} : { typed: values.typed }) };
}

/** The helper went silent after the action was sent: "Nothing was done" would be a guess. */
export const halfDone = (typed?: number): Refusal => ({
  ok: false,
  refused: "helper",
  message: "The Mouse & keyboard helper stopped answering during the action, so part of it may be done. Run `desktop see` and check before you do anything else.",
  ...(typed === undefined ? {} : { typed }),
});
