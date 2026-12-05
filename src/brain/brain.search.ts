import { CliError } from "../cli.error.ts";
import { readGlobal } from "./brain.global.store.ts";
import { normalizeText } from "./brain.score.ts";
import { listBrains, readBrain } from "./brain.store.ts";
import { BRAIN_SECTIONS, type BrainSearchHit } from "./brain.types.ts";

/** Most hits one search returns. */
export const BRAIN_SEARCH_MAX = 50;
/** The key a global note's hit carries. */
export const GLOBAL_HIT_KEY = "_global";

/**
 * Live notes of every project brain and the global notes holding every word of `query` (case and punctuation
 * ignored), global first. Read-only: unlike `searchNotes` it records no use, so browsing never changes what is injected.
 * ponytail: reads every brain.md per call; index them if a machine ever holds hundreds of brains.
 */
export function searchAllBrains(query: string, max = BRAIN_SEARCH_MAX): BrainSearchHit[] {
  const words = normalizeText(query).split(" ").filter(Boolean);
  if (!words.length) throw new CliError("search needs at least one word");
  const match = (text: string) => { const t = normalizeText(text); return words.every((w) => t.includes(w)); };
  const hits: BrainSearchHit[] = readGlobal().brain.items.filter((n) => match(n.text)).map((n) => ({ key: GLOBAL_HIT_KEY, id: n.id, text: n.text }));
  for (const { key } of listBrains()) {
    if (hits.length >= max) break;
    const view = readBrain(key);
    for (const section of BRAIN_SECTIONS) for (const i of view.sections[section]) if (match(i.text)) hits.push({ key, id: i.id, text: i.text, section });
  }
  return hits.slice(0, max);
}
