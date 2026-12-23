// Makes any note fit instead of rejecting it: split, merge, and pick what rolls to the archive. Pure and node-free.
import { nearDuplicate } from "./brain.score.ts";
import { checkText } from "./brain.text.ts";
import { BRAIN_CAPS } from "./brain.types.ts";

interface Fittable {
  id: string;
  text: string;
  pinned?: boolean;
}

/** Pieces of one note kept in the brain; the rest of a very long one goes straight to the archive, so it can't flush a section. */
export const LIVE_PIECES_MAX = 5;

/** `text` in pieces of at most `max` characters: whole sentences, then whole words, then a hard cut. */
export function splitNote(text: string, max: number = BRAIN_CAPS.itemChars): string[] {
  const out: string[] = [];
  let rest = text.trim();
  while (rest.length > max) {
    const head = rest.slice(0, max + 1);
    const sentence = Math.max(...[". ", "! ", "? ", "; "].map((e) => head.lastIndexOf(e) + 1));
    const hard = /[\uD800-\uDBFF]/.test(rest[max - 1]!) ? max - 1 : max; // never cut a surrogate pair
    const at = [sentence, head.lastIndexOf(" ")].find((n) => n > 0) ?? hard;
    out.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  return rest ? [...out, rest] : out;
}

/** The pieces to store, each with the note of `others` it repeats; only an empty text or a secret is refused. */
export function fitNote<T extends Fittable>(raw: string, others: readonly T[]): { reason: string } | { pieces: { text: string; dup?: T }[] } {
  const c = checkText(raw, Infinity);
  if ("reason" in c) return c;
  return { pieces: splitNote(c.text).map((text) => ({ text, dup: others.find((o) => o.text === text) ?? others.find((o) => nearDuplicate(o.text, text)) })) };
}

const num = (id: string) => Number(id.slice(1));

/**
 * What rolls next: the oldest unpinned note, open tasks last and the goal just before them; then, when all the rest is
 * kept, this call's own notes (`fresh`). A pinned note is kept, and so is any the owner wrote (`owned`) when someone
 * else is writing.
 */
export function nextToRoll<T extends Fittable & { section?: string }>(items: readonly T[], fresh: ReadonlySet<string>, owned: (i: T) => boolean): T | undefined {
  const rank = (i: T) => (fresh.has(i.id) ? (i.pinned ? 4 : 3) : i.section === "tasks" ? 2 : i.section === "goal" ? 1 : 0);
  return items.filter((i) => fresh.has(i.id) || !(i.pinned || owned(i))).sort((a, b) => rank(a) - rank(b) || num(a.id) - num(b.id))[0];
}

/** The one-line result of a write that rolled `n` notes. */
export const savedLine = (n: number, inArchive = false) =>
  inArchive ? "Saved in the archive: the notes here are pinned or the owner's" : n ? `Saved; archived ${n} older note${n === 1 ? "" : "s"}` : "Saved";
