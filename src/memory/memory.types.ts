// What memory.db holds: the searchable pieces of project documents and tasks.

export type MemorySource = "document" | "task";

/** One searchable piece; its source, project and ref come with the write. */
export interface Piece {
  title: string;
  text: string;
  /** When it was written, ms. */
  at: number;
  cwd: string | null;
  state: string | null;
  hash: string;
}

/** A document as it was last read; `path` is also the `ref` of its pieces. */
export interface KnownFile {
  project: string;
  path: string;
  mtime: number;
  size: number;
  hash: string;
}

/** What the index holds: its projects, each document's piece count and each task's `hash:count`, the last two by `idOf`. */
export interface Held { projects: Set<string>; files: Map<string, number>; tasks: Map<string, string> }

export const idOf = (project: string, ref: string): string => `${project}\0${ref}`;

export interface MemoryQuery {
  /** Each word matches the start of a word of the title or the text. One wording per query: each is ranked as its own list. */
  words: readonly string[];
  /** Whether a piece must hold every word (the default) or any of them. */
  match?: "all" | "any";
  /** The only projects looked into; none means nothing is found. */
  projects: readonly string[];
  sources: readonly MemorySource[];
  limit: number;
}

export interface MemoryFound extends Piece {
  id: number;
  source: MemorySource;
  project: string;
  ref: string;
  /** Place in the results, 1 is best. */
  rank: number;
}
