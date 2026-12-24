// The one search over notes, chats, tasks and documents. A question and its other wordings (other words, the other language) are
// each asked of every source; the lists are fused. It only reads, and a source that can't be read leaves the others answering.

import type { MemoryItem } from "../brain/brain.memory.types.ts";
import { isValid } from "../brain/brain.types.ts";
import { projectKeyOf } from "../host/pins.ts";
import { redactSecrets } from "../policy/secret.redact.ts";
import { ChatIndex, chatsDbPath, timeOf, type Found } from "../search/search.index.ts";
import { SEARCH_MAX_CHARS } from "../search/search.types.ts";
import { realPath } from "../storage/path.real.ts";
import { searchChats } from "./memory.chats.ts";
import { MemoryIndex, memoryKey } from "./memory.index.ts";
import { noteEntries, searchNotes, type NoteEntry } from "./memory.notes.ts";
import { fuse, type Candidate, type Hit, type HitSource } from "./memory.rank.ts";
import type { MemoryFound, MemorySource } from "./memory.types.ts";
import { around, held, queryWords, tokensOf } from "./memory.words.ts";

export type { Hit, HitSource } from "./memory.rank.ts";

export interface MemorySearchRequest {
  query: string;
  /** Other ways to ask: other words, the other language. */
  wordings?: readonly string[];
  /** Root folders of the only projects searched; none means nothing is found. Notes of all projects come with any. */
  projects: readonly string[];
  /** Only results of these kinds; all when left out. */
  sources?: readonly HitSource[];
  limit?: number;
  /** false where chat words may not go: the chats are then not even opened, the owner's words in them included. */
  chats?: boolean;
}

/** `reading`: documents and tasks were not (all) read, so a missing hit is no proof. */
export interface MemorySearchResult { hits: Hit[]; reading?: true }

const WORDINGS_MAX = 6;
/** Pieces asked of the index per list: several of one document count once. */
const PIECES = 40;

const masked = (text: string, words: readonly string[]): string => around(redactSecrets(text), words);

const noteSource = ({ note }: NoteEntry): HitSource => (note.source.by === "owner" ? "owner" : note.section === "decisions" ? "decision" : "note");

function noteLists(keys: ReadonlyMap<string, string>, asks: readonly string[][], shown: readonly string[], limit: number, wants: (s: HitSource) => boolean): Candidate[][] {
  if (!(["owner", "decision", "note"] as const).some(wants)) return [];
  const entries = noteEntries([...keys.keys()]).filter((e) => wants(noteSource(e)));
  const today = new Date().toISOString().slice(0, 10);
  const candidate = (entry: NoteEntry, words: readonly string[]): Candidate => {
    const { note, tokens } = entry;
    const project = keys.get(note.source.project ?? "");
    const own = note.scope === "project" ? project ?? "" : "";
    const source = noteSource(entry);
    return {
      key: `note:${own}:${note.id}`, source, stale: !isValid(note, today), at: Date.parse(note.createdAt), held: held(tokens, words),
      hit: () => ({
        source, text: masked(note.text, shown), at: note.createdAt, ref: note.id, project: own,
        ...(note.until ? { until: note.until } : {}), ...(note.replacedBy ? { replacedBy: note.replacedBy } : {}),
      }),
    };
  };
  return asks.map((words) => searchNotes(entries, words, limit).map((e) => candidate(e, words)));
}

const chatSource = (f: Found): HitSource => (f.role === "user" ? "owner" : "chat");

function chatLists(folders: ReadonlyMap<string, string>, asks: readonly string[][], shown: readonly string[], limit: number, wants: (s: HitSource) => boolean): Candidate[][] {
  if (!wants("owner") && !wants("chat")) return [];
  const role: Found["role"] | undefined = wants("owner") && wants("chat") ? undefined : wants("owner") ? "user" : "assistant";
  const candidate = (f: Found, words: readonly string[]): Candidate => {
    const source = chatSource(f);
    const ref = `${f.session}/${f.message}`;
    const inside = [...folders.keys()].filter((d) => f.cwd === d || f.cwd?.startsWith(`${d}/`)).sort((a, b) => b.length - a.length)[0];
    const project = folders.get(inside ?? "") ?? "";
    return {
      key: `chat:${ref}`, source, stale: false, at: Date.parse(timeOf(f)), held: held(tokensOf(f.text), words),
      hit: () => ({ source, text: masked(f.text, shown), at: timeOf(f), ref, project, link: `#/workspace?chat=${encodeURIComponent(f.session)}` }),
    };
  };
  let index: ChatIndex | null = null;
  try {
    index = ChatIndex.openExisting(chatsDbPath());
    return index ? searchChats(index, asks, [...folders.keys()], limit, role).map((list, i) => list.map((f) => candidate(f, asks[i]!))) : [];
  } catch (err) {
    console.error(`memory: the chats were not searched: ${(err as Error).message}`);
    return [];
  } finally {
    index?.close();
  }
}

function indexLists(projects: ReadonlyMap<string, string>, asks: readonly string[][], shown: readonly string[], limit: number, wants: (s: HitSource) => boolean): { lists: Candidate[][]; reading: boolean } {
  const index = MemoryIndex.openExisting(undefined, (line) => console.error(line));
  if (!index) return { lists: [], reading: true };
  const candidate = (p: MemoryFound, words: readonly string[]): Candidate => ({
    key: `${p.source}:${p.project}:${p.ref}`, source: p.source, stale: false, at: p.at, held: held(tokensOf(`${p.title} ${around(p.text, words)}`), words),
    hit: () => ({ source: p.source, text: masked(p.text, shown), title: redactSecrets(p.title), at: new Date(p.at).toISOString(), ref: p.ref, project: projects.get(p.project)! }),
  });
  try {
    const list = (words: readonly string[], source: MemorySource): Candidate[] => {
      const query = { words, projects: [...projects.keys()], sources: [source], limit: PIECES };
      const all = index.find(query);
      const any = new Set(all.map((p) => p.ref)).size >= limit ? [] : index.find({ ...query, match: "any" });
      return [...all, ...any].map((p) => candidate(p, words));
    };
    // Asked before the lists: a first pass ending between the two must not pass partial lists off as complete.
    const reading = !index.isRead();
    const lists = asks.flatMap((words) => (["task", "document"] as const).filter(wants).map((source) => list(words, source)));
    return { lists, reading };
  } catch (err) {
    console.error(`memory: documents and tasks were not searched: ${(err as Error).message}`);
    return { lists: [], reading: true };
  } finally {
    index.close();
  }
}

export function memorySearch({ query, wordings = [], projects, sources, limit = 5, chats = true }: MemorySearchRequest): MemorySearchResult {
  const asks = [query, ...wordings.slice(0, WORDINGS_MAX)].map((w) => queryWords(w.slice(0, SEARCH_MAX_CHARS))).filter((words) => words.length);
  if (!projects.length || !asks.length || limit < 1) return { hits: [] };
  const shown = [...new Set(asks.flat())];
  // Each store names a project its own way (notes by key, chats by folder, the index by `memoryKey`): all lead back to the root.
  const keys = new Map(projects.map((root) => [projectKeyOf(root), root]));
  const folders = new Map(projects.flatMap((root) => [[root, root], [realPath(root), root]]));
  // The folders too: src/eval's stand-in for the reader names a project by its folder.
  const indexNames = new Map([...folders, ...projects.map((root) => [memoryKey(root), root] as const)]);
  const wants = (s: HitSource) => !sources || sources.includes(s);
  // Each store is asked only for wanted kinds, so that it does not cut its list before the others are filtered out.
  const indexed = indexLists(indexNames, asks, shown, limit, wants);
  const lists = [...noteLists(keys, asks, shown, limit, wants), ...(chats ? chatLists(folders, asks, shown, limit, wants) : []), ...indexed.lists];
  return { hits: fuse(lists, limit).map((c) => c.hit()), ...(indexed.reading ? { reading: true as const } : {}) };
}
