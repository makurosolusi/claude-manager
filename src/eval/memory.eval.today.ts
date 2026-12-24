import { rankNotes } from "../brain/brain.memory.ts";
import { normalizeText } from "../brain/brain.score.ts";
import { projectKeyOf } from "../host/pins.ts";
import { allNotes } from "../memory/memory.notes.ts";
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

/** A patient manager: today's search asked with the question, then with each wording, the new hits of each put after. */
export function todayTriesEngine(o: EngineOptions): Engine {
  const today = todayEngine(o);
  return {
    name: "today-tries",
    search: async (question) => {
      const hits = new Map<string, EvalHit>();
      for (const q of [question.q, ...question.wordings]) {
        for (const h of await today.search({ ...question, q })) hits.set(`${h.source}:${h.ref}`, h);
      }
      return [...hits.values()];
    },
  };
}
