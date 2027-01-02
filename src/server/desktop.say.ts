import { cut, NAME_CUT } from "../desktop/desktop.look.ts";
import { leadTitle } from "../desktop/desktop.titles.ts";
import type { Act, ActResult, Ask, AskDetail, Count, Reason } from "../desktop/desktop.types.ts";
import { nearText, refusalText, type RefusalValues, tidy } from "../desktop/desktop.words.ts";
import { type Lang, words } from "../lang/lang.ts";
import { DESKTOP_NAME } from "../desktop/desktop.name.ts";

// What the Desktop broker says: the card's sentence to the owner, and to the agent why it was refused and what to do next.

/** The page's own sentence (SAY in src/web/lib/desktop.ts, which needs React); test/desktop.broker.test.ts keeps them equal. */
const CARD = words(
  {
    verb: { click: "Click", drag: "Drag", scroll: "Scroll", type: "Type into", key: "Press", fill: "Fill in", hover: "Point at", draw: "Draw in", set: "Set", select: "Select text in", pick: "Choose in", choose: "Choose", window: "Close the window", file: "Use a file in", clear: "Clear all notifications" } satisfies Record<Act["verb"], string>, // only closing a window is ever asked
    /** Where the verb above needs a name after it. */
    bare: { type: "Type", fill: "Type", hover: "Point", draw: "Draw", set: "Set a control", select: "Select text", pick: "Choose", window: "Close a window", file: "Use a file" } as Partial<Record<Act["verb"], string>>,
    question: (verb: string, name: string, app: string) => `${verb} "${name}" in ${app}?`,
    nameless: (verb: string, app: string) => `${verb} in ${app}?`,
    detail: { text: "Text", keys: "How", to: "To", value: "Choice" } satisfies Record<AskDetail["kind"], string>,
    allow: "Let agents use this Mac again?",
    nothing: "Let agents do everything without asking?",
  },
  {
    verb: { click: "Klik", drag: "Seret", scroll: "Gulir", type: "Ketik di", key: "Tekan", fill: "Isi", hover: "Arahkan ke", draw: "Gambar di", set: "Atur", select: "Pilih teks di", pick: "Pilih di", choose: "Pilih", window: "Tutup jendela", file: "Pakai file di", clear: "Tutup semua notifikasi" },
    bare: { type: "Ketik", fill: "Ketik", hover: "Arahkan", draw: "Gambar", set: "Atur kontrol", select: "Pilih teks", pick: "Pilih", window: "Tutup jendela", file: "Pakai file" },
    question: (verb, name, app) => `${verb} "${name}" di ${app}?`,
    nameless: (verb, app) => `${verb} di ${app}?`,
    detail: { text: "Teks", keys: "Cara", to: "Ke", value: "Pilihan" },
    allow: "Izinkan agent memakai Mac ini lagi?",
    nothing: "Biarkan agent mengerjakan semuanya tanpa bertanya?",
  },
);

/** The line under the question: what he allows besides the name. */
export function detailLine(detail: AskDetail, lang: Lang): string {
  const say = CARD(lang);
  const text = detail.kind === "text" ? `“${detail.text}”` : detail.text;
  return `${say.detail[detail.kind]}: ${text}`;
}

/** A name that is empty or only repeats the app's is left out, so the app is not said twice. */
export function askTitle({ verb, name, app, leads }: Pick<Ask, "verb" | "name" | "app" | "leads">, lang: Lang): string {
  const led = leadTitle(leads, name, app, lang);
  if (led) return led;
  const say = CARD(lang);
  const own = name.trim().toLowerCase();
  if (own && own !== app.trim().toLowerCase()) return say.question(say.verb[verb], name, app);
  return say.nameless(say.bare[verb] ?? say.verb[verb], app);
}
export const allowTitle = (lang: Lang): string => CARD(lang).allow;
/** The card before "nothing" is stored as what he wants to be asked before. */
export const nothingTitle = (lang: Lang): string => CARD(lang).nothing;

/** For the refusals whose shared text does not say what to do now. */
const NEXT: Partial<Record<Reason, string>> = {
  unsupported: "Do the task without the Mac's mouse, or report that you cannot.",
  secure: "Ask the owner to type it, then go on.",
  never: "Do not try another way; report what you needed there.",
  helper: "Run `desktop see` to try once more; if that fails too, report it.",
  "bad-input": "Correct it and run the command again.",
};

export type Refusal = Extract<ActResult, { refused: Reason }>;

/** The helper says `typed` for the presses of a key and the notifications closed too; those last are told in words of their own. */
export const countOf = (verb: Act["verb"] | undefined, n: number | undefined): Count => (n === undefined || verb === "clear" ? {} : verb === "key" ? { presses: n } : { typed: n });
/** Only the counts that are there, out of whatever holds them. */
export const counted = ({ typed, presses }: Count): Count => ({ ...(typed === undefined ? {} : { typed }), ...(presses === undefined ? {} : { presses }) });

/** `near` is told in the message. `own`: the helper's sentence, which says more than the shared one. After a helper's failure with something begun nobody is told to try again. */
export function refusal(reason: Reason, values: RefusalValues & { began?: true; own?: string } = {}): Refusal {
  const next = reason === "helper" && (values.began || values.typed || values.presses) ? undefined : NEXT[reason];
  const why = values.own === undefined ? refusalText(reason, values) : values.own + nearText(values.near);
  const message = [why, next].filter(Boolean).join(" ");
  return { ok: false, refused: reason, message, ...counted(values), ...(values.began ? { began: true } : {}) };
}

/** The dashboard or the helper does not know what the command sent. Trying again does not help, so the sentence stands alone. */
export const tooOld = (reason: "helper" | "bad-input", message: string): Refusal => ({ ok: false, refused: reason, message });

/** The helper went silent after the action was sent: "Nothing was done" would be a guess. */
export const halfDone = (count: Count = {}): Refusal => ({
  ok: false,
  refused: "helper",
  message: `The ${DESKTOP_NAME} helper stopped answering during the action, so part of it may be done. Run \`desktop see\` and check before you do anything else.`,
  ...counted(count),
});

export const CLOSE_TOO = "claude-manager desktop release --close";
export const KEEP_IT = "claude-manager desktop release --keep";
/** Names in the note to a chat: it is one line of the alert queue, cut at ALERT_TEXT_MAX, and how to decide must stay whole. */
const NOTE_NAMES_MAX = 95;
/** What an agent opened and typed in, and has not decided about. `name`: its title in quotes, or what it is. */
export interface Undecided { name: string; kind: "window" | "tab"; app: string }

const howMany = (all: readonly Undecided[]): string => `${all.length} ${all.every((u) => u.kind === "tab") ? "tab" : "window"}${all.length > 1 ? "s" : ""}`;
const named = ({ name, app }: Undecided): string => `${name} in ${app}`;

/** The answer to a release that leaves it to the agent what becomes of its text. */
export const undecidedText = (all: readonly Undecided[]): string =>
  `Released, but ${howMany(all)} still hold${all.length > 1 ? "" : "s"} text you typed: ${all.map(named).join(", ")}. Was it a trial? ${CLOSE_TOO}. Did the owner ask for it? ${KEEP_IT}.`;

/** The one note to its chat when nobody decided. */
export function leftNote(all: readonly Undecided[]): string {
  const [first, ...others] = all.map(named);
  let names = cut(first ?? "", NOTE_NAMES_MAX - 15), shown = 1; // room for "and 99 more"
  for (const next of others) {
    if (`${names}, ${next}`.length > NOTE_NAMES_MAX - 15) break;
    names += `, ${next}`;
    shown++;
  }
  const more = all.length - shown, them = all.length > 1 ? "them" : "it";
  return `You left ${howMany(all)} open on the Mac with text you typed: ${names}${more > 0 ? ` and ${more} more` : ""}. Close ${them} (release --close) or say that the owner asked for ${them} (release --keep).`;
}

/** Sentences that send the agent to a command. */
const COMMANDS = / ?(?:Run `(?:claude-manager )?desktop [^.]*|Correct it and run the command again)\./g;

/** A program's name, or the agent's words for it, fit to stand between quotes in a command. */
export const behindName = (name: string): string => cut(tidy(name.replace(/[\p{Cc}"`$\\]/gu, " ")), NAME_CUT) || "<app>";

type NotDone = Exclude<ActResult, { ok: true }>;

/** The text of a refusal of a turn behind: the look it asks for is the one behind. */
export function lookBehind<T extends NotDone>(why: T, name: string): T {
  return "held" in why ? why : { ...why, message: (why as Refusal).message.replace(/desktop see(?=`)/g, () => `desktop see --behind "${behindName(name)}"`) };
}

/**
 * Why a list stopped, without those: a list ends with its own look and its own next line. test/desktop.runs.test.ts tries every text.
 * `behind`: the program of a list behind. Its sentence about the look stays, unless the next line names it (a silent helper).
 */
export function inList(why: NotDone, behind?: string): NotDone {
  if ("held" in why) return why;
  const keep = behind !== undefined && !(why.refused === "helper" && !why.began);
  const short = { ...why, message: why.message.replace(COMMANDS, (s) => (keep && s.includes("desktop see`") ? s : "")).trim() };
  return behind === undefined ? short : lookBehind(short, behind);
}
