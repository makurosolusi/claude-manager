import { MANAGER } from "@/lib/conversation.pause.ts";

// The words of the call "hai manager" (T-2760): pure, no microphone. A greeting directly followed by "manager" or by a manager's call
// name is a call; "manager" alone, a name alone or an unknown name is not.

const GREETINGS: ReadonlySet<string> = new Set(["hai", "hay", "hei", "hey", "hi", "halo", "hallo", "hello", "ok", "oke", "okay", "okey"]);
/** Alone after a call, these only end what runs: nothing is sent. */
const STOPS: ReadonlySet<string> = new Set(["berhenti", "stop", "diam", "cukup", "batal", "tidak jadi", "sudah"]);
/** Polite words around a stop word. */
const SOFT: ReadonlySet<string> = new Set(["ya", "dulu", "dong", "deh", "saja", "aja", "tolong", "please", "terima", "kasih", "makasih"]);
/** Words that may stand before a call at the start of a piece ("eh, hai manager"). */
const LEAD_MAX = 2;

export interface CallName { id: string; name: string }
/** `rest`: his words after the call ("" = only the call). `id`: the manager whose call name he used; null for "manager". */
export interface Call { rest: string; id: string | null }

interface Word { plain: string; end: number }
/** The words of `text` without accents and case, and where each ends; noise tags like "[music]" are blanked first. */
function wordsIn(text: string): Word[] {
  const shown = text.replace(/\*[^*]*\*|\[[^\]]*\]|\([^)]*\)/g, (tag) => " ".repeat(tag.length));
  return [...shown.matchAll(/[\p{L}\p{N}\p{M}'’]+/gu)].map((m) => ({
    plain: m[0].normalize("NFD").replace(/[\p{M}'’]/gu, "").toLowerCase(), end: m.index + m[0].length }));
}

/** How many words from `at` name a manager, and which one: the longest name wins, of equal ones the first in `names`. */
function nameAt(w: readonly Word[], at: number, names: readonly CallName[]): { n: number; id: string | null } | null {
  let best: { n: number; id: string | null } | null = MANAGER.has(w[at]?.plain ?? "") ? { n: 1, id: null } : null;
  for (const { id, name } of names) {
    const parts = wordsIn(name);
    if (!parts.length || parts.length <= (best?.n ?? 0)) continue;
    if (parts.every((p, i) => w[at + i]?.plain === p.plain)) best = { n: parts.length, id };
  }
  return best;
}

/** What follows a call, as a sentence of its own ("" = no word). */
function sentenceOf(after: string): string {
  const said = after.replace(/^[^\p{L}\p{N}("“‘@#/]+/u, "").trim();
  return wordsIn(said).length ? said.charAt(0).toUpperCase() + said.slice(1) : "";
}

/** The first call in `text` and what he said after it, or null. `names`: the call names, the likeliest manager first. `anywhere`: the
 *  call may come after other words (the piece began in the middle of a talk); else only after a word or two. */
export function callIn(text: string, names: readonly CallName[], anywhere = false): Call | null {
  const w = wordsIn(text);
  const last = anywhere ? w.length - 1 : Math.min(w.length - 1, LEAD_MAX + 1);
  for (let i = 1; i <= last; i++) {
    if (!GREETINGS.has(w[i - 1]!.plain)) continue;
    const name = nameAt(w, i, names);
    if (!name) continue;
    const rest = sentenceOf(text.slice(w[i + name.n - 1]!.end));
    const again = callIn(rest, names); // "hai manager, hai manager, cek ..."
    return again ? { rest: again.rest, id: again.id ?? name.id } : { rest, id: name.id };
  }
  return null;
}

/** `text` of a sentence that began with a call, without what is left of that call when its greeting was written down as something else
 *  ("Oh manager, buka ...", "Manajer, buka ..."). The name must stand apart: "tanya Amel soal laporan" stays whole. */
export function withoutCall(text: string, names: readonly CallName[]): string {
  const w = wordsIn(text);
  for (let i = 0; i <= Math.min(w.length - 1, LEAD_MAX); i++) {
    const name = nameAt(w, i, names);
    if (!name) continue;
    const rest = text.slice(w[i + name.n - 1]!.end);
    return /^\s*([,.!?:;]|$)/.test(rest) ? sentenceOf(rest) : text;
  }
  return text;
}

/** `text` without our own greeting, which the microphone may have heard before (or under) his first words: known by its last two words.
 *  A text with no other words than the greeting's is only the greeting. */
export function afterGreeting(text: string, greeting: string): string {
  const plain = (x: Word) => (x.plain === "iya" ? "ya" : x.plain);
  const w = wordsIn(text), said = w.map(plain), own = wordsIn(greeting).map(plain);
  if (said.length <= own.length && said.every((x) => own.includes(x))) return "";
  for (let i = Math.min(said.length, own.length + 1) - 1; i > 0; i--) {
    if (said[i] === own.at(-1) && said[i - 1] === own.at(-2)) return sentenceOf(text.slice(w[i]!.end));
  }
  return text;
}

/** His words are only a stop word: what runs ends and nothing is sent. */
export function onlyStop(text: string): boolean {
  const said = wordsIn(text).map((x) => x.plain).filter((x) => !SOFT.has(x));
  return said.length > 0 && (STOPS.has(said.join(" ")) || said.every((x) => STOPS.has(x)));
}
