import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { projectKeyOf } from "../host/pins.ts";
import { redactSecrets } from "../policy/secret.redact.ts";
import { marksOf } from "../search/search.line.ts";
import { ideasDbPath } from "./ideas.store.ts";

// What a manager may read of the owner's unsent ideas (chat_recall): open ones of one project only. The store is opened
// read-only, never through ideasDb(), which creates and purges.

const TEXT_MAX = 400;
/** Text kept before the first matching word of a long idea. */
const LEAD = 120;

export interface IdeaHits {
  /** Masked and cut around the first matching word. */
  texts: string[];
  /** Matching ideas beyond `texts`. */
  more: number;
}

function openIdeas(): { project: string; text: string }[] {
  if (!existsSync(ideasDbPath())) return [];
  const db = new Database(ideasDbPath(), { readonly: true, strict: true });
  try {
    db.run("PRAGMA busy_timeout = 5000");
    return db.query<{ project: string; text: string }, []>("SELECT project, text FROM ideas WHERE discussed_at IS NULL AND deleted_at IS NULL ORDER BY created_at DESC").all();
  } finally {
    db.close();
  }
}

function cut(text: string, words: string[]): string {
  const masked = redactSecrets(text).trim();
  const from = Math.max(0, (marksOf(masked, words)[0]?.[0] ?? 0) - LEAD);
  const to = from + TEXT_MAX;
  return `${from > 0 ? "…" : ""}${masked.slice(from, to)}${to < masked.length ? "…" : ""}`;
}

/** Ideas holding every word of one wording first, then those holding any word; newest first within each. */
export function searchIdeas(projectKey: string, asks: string[][], limit: number): IdeaHits {
  const words = [...new Set(asks.flat())];
  const keys = new Map<string, string>();
  // "" is the box without a project: projectKeyOf would read it as the current folder.
  const own = (project: string) => project !== "" && (keys.get(project) ?? keys.set(project, projectKeyOf(project)).get(project)) === projectKey;
  const holds = (text: string, word: string) => marksOf(text, [word]).length > 0;
  const full: string[] = [];
  const some: string[] = [];
  for (const { project, text } of openIdeas()) {
    if (!own(project)) continue;
    if (asks.some((ask) => ask.every((w) => holds(text, w)))) full.push(text);
    else if (words.some((w) => holds(text, w))) some.push(text);
  }
  const all = [...full, ...some];
  return { texts: all.slice(0, limit).map((t) => cut(t, words)), more: Math.max(0, all.length - limit) };
}
