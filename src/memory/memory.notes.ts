// Search over the notes, read live from their files and scored in memory. Nothing is written: no use is counted.

import { readGlobal } from "../brain/brain.global.store.ts";
import { listNotes } from "../brain/brain.memory.ts";
import type { MemoryItem } from "../brain/brain.memory.types.ts";
import { toNote } from "../brain/brain.notes.project.ts";
import { archivedIn } from "../brain/brain.ops.ts";
import { readBrain, readHistory } from "../brain/brain.store.ts";
import { lengthWeight, matched, rarity, tokensOf } from "./memory.words.ts";

export interface NoteEntry { note: MemoryItem; tokens: string[] }

const globalNotes = (): MemoryItem[] => {
  const { items, archived = [] } = readGlobal().brain;
  return [...items, ...archived.map((n) => ({ ...n, archived: true as const }))];
};

const notesOfProject = (key: string): MemoryItem[] => [
  ...listNotes({ scope: "project", key }),
  ...archivedIn(readHistory(key, Infinity), readBrain(key)).map((i) => ({ ...toNote(key, i.section, i, {}), archived: true as const })),
];

/** Every note a manager of the project can read, as `searchPage` (brain.memory.ts) collects them. */
export const allNotes = (key: string): MemoryItem[] => [...globalNotes(), ...notesOfProject(key)];

/** The notes of all projects and the given ones, each once. A store that can't be read is reported and left out. */
export function noteEntries(keys: readonly string[]): NoteEntry[] {
  const read = (what: string, notes: () => MemoryItem[]): MemoryItem[] => {
    try {
      return notes();
    } catch (err) {
      console.error(`memory: the notes of ${what} were not searched: ${(err as Error).message}`);
      return [];
    }
  };
  return [read("all projects", globalNotes), ...keys.map((k) => read(k, () => notesOfProject(k)))]
    .flat()
    .map((note) => ({ note, tokens: tokensOf(note.text) }));
}

/** Notes holding every word, newest first; when they are fewer than `want`, then those holding any, rare words counting most and long notes less. */
export function searchNotes(entries: readonly NoteEntry[], words: readonly string[], want: number): NoteEntry[] {
  const hits = entries.map((e) => ({ e, found: matched(e.tokens, words) })).filter((h) => h.found.length);
  const times = new Map(words.map((w) => [w, hits.filter((h) => h.found.includes(w)).length]));
  const average = entries.reduce((sum, e) => sum + e.tokens.length, 0) / entries.length;
  const score = ({ e, found }: (typeof hits)[number]) => found.reduce((sum, w) => sum + rarity(entries.length, times.get(w)!), 0) * lengthWeight(e.tokens.length, average);
  const ranked = hits
    .map((h) => ({ ...h, all: h.found.length === words.length, score: score(h) }))
    .sort((a, b) => Number(b.all) - Number(a.all) || b.score - a.score || b.e.note.createdAt.localeCompare(a.e.note.createdAt));
  const all = ranked.filter((h) => h.all).length;
  return ranked.slice(0, all >= want ? all : ranked.length).map((h) => h.e);
}
