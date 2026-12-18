import { Database } from "bun:sqlite";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { claudeDir } from "../app.paths.ts";
import { tasksDir } from "../tasks/tasks.db.ts";

// Provenance of a global note: are its words the owner's own? Checked against what the owner wrote himself: his messages
// in the task inbox (web and Telegram; "backfill" rows are left out) and his ~/.claude/CLAUDE.md plus CLAUDE.full-*.md.
// The texts stay in this process only and are never logged.

/** The shortest evidence (after `ownerText`) that counts as the owner's words. */
export const PROVENANCE_MIN_CHARS = 12;
/** How long a read-side index (legacy upgrade on load) is reused; a proposal always reads fresh. */
export const PROVENANCE_CACHE_MS = 30_000;
const OWNER_CHANNELS = ["web", "telegram"] as const;
const FULL_RULES = /^CLAUDE\.full-.*\.md$/;
const QUOTES = /["'`‘’“”«»]/g;

/** One owner-authored text, normalised, and its ref ("inbox#30", "CLAUDE.md"). */
export interface OwnerSource {
  ref: string;
  text: string;
}

/** Finds the owner source holding some words, or null. */
export type OwnerWordsLookup = (words: string) => string | null;

/** Lowercase, quotes stripped, whitespace collapsed. */
export const ownerText = (t: string): string => t.toLowerCase().replace(QUOTES, "").replace(/\s+/g, " ").trim();

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

function ruleFiles(skipped: string[]): OwnerSource[] {
  const dir = claudeDir();
  let names: string[];
  try {
    names = existsSync(dir) ? readdirSync(dir) : [];
  } catch (err) {
    skipped.push(`list ${dir}: ${msg(err)}`);
    return [];
  }
  return names.filter((n) => n === "CLAUDE.md" || FULL_RULES.test(n)).flatMap((n) => {
    try {
      return [{ ref: n, text: ownerText(readFileSync(join(dir, n), "utf8")) }];
    } catch (err) {
      skipped.push(`read ${n}: ${msg(err)}`);
      return [];
    }
  });
}

function inboxRows(skipped: string[]): OwnerSource[] {
  const path = join(tasksDir(), "tasks.db");
  if (!existsSync(path)) return [];
  let db: Database | undefined;
  try {
    db = new Database(path, { readonly: true });
    db.run("PRAGMA busy_timeout = 2000");
    const rows = db.query<{ id: number; text: string }, string[]>(`SELECT id, text FROM task_inbox WHERE channel IN (${OWNER_CHANNELS.map(() => "?").join(",")})`).all(...OWNER_CHANNELS);
    return rows.map((r) => ({ ref: `inbox#${r.id}`, text: ownerText(r.text) }));
  } catch (err) {
    skipped.push(`read the task inbox: ${msg(err)}`);
    return [];
  } finally {
    db?.close();
  }
}

/** Every owner-authored text the host stores; `skipped` names the sources that could not be read (no text). */
export function ownerSources(): { sources: OwnerSource[]; skipped: string[] } {
  const skipped: string[] = [];
  return { sources: [...inboxRows(skipped), ...ruleFiles(skipped)], skipped };
}

/** The ref of the first source holding `words` (normalised, at least PROVENANCE_MIN_CHARS), or null. */
export function findOwnerWords(words: string, sources: readonly OwnerSource[]): string | null {
  const w = ownerText(words);
  if (w.length < PROVENANCE_MIN_CHARS) return null;
  return sources.find((s) => s.text.includes(w))?.ref ?? null;
}

/** A lookup over the sources as they are now. */
export const freshLookup = (): OwnerWordsLookup => {
  const { sources } = ownerSources();
  return (words) => findOwnerWords(words, sources);
};

let cache: { at: number; where: string; sources: OwnerSource[] } | null = null;

/** A lookup reusing the sources for PROVENANCE_CACHE_MS (per HOME), for reads such as the legacy upgrade on load. */
export const cachedLookup = (now = Date.now()): OwnerWordsLookup => {
  const where = `${claudeDir()}\n${tasksDir()}`;
  if (!cache || cache.where !== where || now - cache.at > PROVENANCE_CACHE_MS) cache = { at: now, where, sources: ownerSources().sources };
  const { sources } = cache;
  return (words) => findOwnerWords(words, sources);
};
