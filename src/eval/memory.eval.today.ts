import { listNotes, rankNotes } from "../brain/brain.memory.ts";
import type { MemoryItem } from "../brain/brain.memory.types.ts";
import { toNote } from "../brain/brain.notes.project.ts";
import { readGlobal } from "../brain/brain.global.store.ts";
import { archivedIn } from "../brain/brain.ops.ts";
import { normalizeText } from "../brain/brain.score.ts";
import { readBrain, readHistory } from "../brain/brain.store.ts";
import { projectKeyOf } from "../host/pins.ts";
import { ChatIndex, chatsDbPath } from "../search/search.index.ts";
import { SEARCH_LIMIT_DEFAULT } from "../search/search.types.ts";
import { realPath } from "../storage/path.real.ts";
import type { Engine, EvalHit } from "./memory.eval.types.ts";

// Engine "today": what the app does now. Notes as `brain_search` ranks them and the chat search, both only read; documents
// and tasks are not searched. The data dir is the app's own (CLAUDE_MANAGER_HOME).

export interface EngineOptions {
  /** The project whose notes are searched, as for a manager started there. */
  cwd: string;
  /** Search only chats of this folder; all chats when left out. */
  chatFolder?: string;
}

/** As `searchPage` collects them (brain.memory.ts), which also counts a use of every hit and so can't be called here. */
function allNotes(key: string): MemoryItem[] {
  const archived = [
    ...(readGlobal().brain.archived ?? []),
    ...archivedIn(readHistory(key, Infinity), readBrain(key)).map((i) => toNote(key, i.section, i, {})),
  ];
  return [...listNotes({ key }), ...archived.map((n) => ({ ...n, archived: true as const }))];
}

function noteHits(query: string, key: string): EvalHit[] {
  const words = normalizeText(query).split(" ").filter(Boolean);
  if (!words.length) return [];
  const found = allNotes(key).filter((n) => words.every((w) => normalizeText(n.text).includes(w)));
  return rankNotes(found, undefined).notes.map((n) => ({ source: "note", ref: n.id }));
}

/** Opened per question, as a tool call does; no index yet means no hits. */
function chatHits(query: string, folder: string | undefined): EvalHit[] {
  const index = ChatIndex.openExisting(chatsDbPath());
  if (!index) return [];
  try {
    const folders = folder ? [...new Set([folder, realPath(folder)])] : undefined;
    return index.find(query, SEARCH_LIMIT_DEFAULT, folders).map((f) => ({ source: "chat", ref: `${f.session}/${f.message}` }));
  } finally {
    index.close();
  }
}

/** The two searches are apart in the app: here they take turns, a note first. */
const takeTurns = (a: EvalHit[], b: EvalHit[]): EvalHit[] =>
  Array.from({ length: Math.max(a.length, b.length) }, (_, i) => [a[i], b[i]]).flat().filter((h) => h !== undefined);

export function todayEngine(o: EngineOptions): Engine {
  const key = projectKeyOf(o.cwd);
  return { name: "today", search: async ({ q }) => takeTurns(noteHits(q, key), chatHits(q, o.chatFolder)) };
}
