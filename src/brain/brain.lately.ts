// What the owner did lately, in a few lines for a manager's start. Read from tasks.db at each start and never stored.
// Only the caller's own project shows text; other projects give a name and a count; hidden and private ones are left out.
import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { appDir } from "../app.paths.ts";
import { managersSettings, type LatelyKind } from "../config/config.managers.ts";
import { loadConfigSync } from "../config/config.store.ts";
import { projectKeyOf, projectRootOf } from "../host/pins.ts";
import { redactSecrets } from "../policy/secret.redact.ts";
import { privateList } from "../projects/projects.private.ts";
import { isHidden } from "../projects/projects.hidden.ts";
import { OPEN_STATUSES } from "../tasks/tasks.types.ts";
import { sanitizeText } from "./brain.text.ts";

/** Most characters of all lines together. */
export const LATELY_MAX_CHARS = 300;
const WROTE_DAYS = 7;
const DAY_MS = 86_400_000;
const NAMES_MAX = 4;
const BUSY_MS = 100;

export interface LatelyArgs {
  cwd: string;
  now: number;
  /** Hidden and private project paths. */
  hidden: readonly string[];
  /** Lines the reader already has from elsewhere. */
  skip?: readonly LatelyKind[];
}

interface Place { cwd: string; hidden: boolean }
interface Ctx { db: Database; own: string; now: number; places: Map<string, Place> }

const report = (what: string, err: unknown): void =>
  void process.stderr.write(`claude-manager: ${what} left out of what the owner did lately (${err instanceof Error ? err.message : String(err)})\n`);

const clean = (s: string) => redactSecrets(sanitizeText(s)).replace(/\s+/g, " ").trim();

/** Every project the store knows, by lower-cased key; one hidden folder hides its whole key. */
function placesOf(db: Database, hidden: readonly string[]): Map<string, Place> {
  const out = new Map<string, Place>();
  for (const r of db.query<{ project: string; cwd: string }, []>("SELECT project, cwd FROM tasks UNION SELECT project, cwd FROM task_inbox").all()) {
    const key = r.project.toLowerCase();
    out.set(key, { cwd: r.cwd, hidden: (out.get(key)?.hidden ?? false) || isHidden(r.cwd, hidden) });
  }
  return out;
}

/** "this project 3, other 2": the caller's own first, then the biggest; a project that may not be named is not counted. */
function counts(c: Ctx, keys: readonly string[]): string {
  const n = new Map<string, number>();
  for (const k of keys) {
    const key = k.toLowerCase();
    if (key === c.own ? c.places.get(key)?.hidden !== true : c.places.get(key)?.hidden === false) n.set(key, (n.get(key) ?? 0) + 1);
  }
  const list = [...n].sort(([a, x], [b, y]) => Number(b === c.own) - Number(a === c.own) || y - x || a.localeCompare(b));
  const named = list.slice(0, NAMES_MAX).map(([key, count]) => `${key === c.own ? "this project" : clean(basename(projectRootOf(c.places.get(key)!.cwd)))} ${count}`);
  if (list.length > NAMES_MAX) named.push(`${list.length - NAMES_MAX} more projects`);
  return named.join(", ");
}

const isOwn = (c: Ctx, project: string) => project.toLowerCase() === c.own && c.places.get(c.own)?.hidden !== true;

const READERS: Record<LatelyKind, (c: Ctx) => string> = {
  projects: (c) => {
    const rows = c.db.query<{ project: string }, [number]>(
      "SELECT project FROM task_inbox WHERE channel IN ('web', 'telegram') AND text NOT LIKE '[claude-manager]%' AND at > ?").all(c.now - WROTE_DAYS * DAY_MS);
    const said = counts(c, rows.map((r) => r.project));
    return said && `Messages he wrote, last ${WROTE_DAYS} days: ${said}.`;
  },
  requests: (c) => {
    const rows = c.db.query<{ id: number; title: string; project: string }, string[]>(
      `SELECT id, title, project FROM tasks WHERE kind IS 'request' AND status IN (${OPEN_STATUSES.map(() => "?").join(",")}) ORDER BY updated_at DESC, id DESC`).all(...OPEN_STATUSES);
    const said = counts(c, rows.map((r) => r.project));
    const newest = rows.find((r) => isOwn(c, r.project));
    return said && `Open requests: ${said}.${newest ? ` Newest here: T-${newest.id} ${clean(newest.title)}` : ""}`;
  },
  questions: (c) => {
    const rows = c.db.query<{ id: number; text: string; project: string }, [number]>(
      `SELECT id, text, project FROM owner_questions q WHERE state = 'open'
       AND NOT EXISTS (SELECT 1 FROM needs_snooze s WHERE s.key = 'question:' || q.id AND s.until > ?) ORDER BY asked_at DESC, id DESC`).all(c.now);
    const said = counts(c, rows.map((r) => r.project));
    const newest = rows.find((r) => isOwn(c, r.project));
    return said && `Questions waiting for him: ${said}.${newest ? ` Newest here: Q-${newest.id} ${clean(newest.text)}` : ""}`;
  },
  answer: (c) => {
    if (c.places.get(c.own)?.hidden) return "";
    const r = c.db.query<{ id: number; text: string; answer: string }, [string]>(
      "SELECT id, text, answer FROM owner_questions WHERE state = 'answered' AND project = ? COLLATE NOCASE ORDER BY closed_at DESC, id DESC LIMIT 1").get(c.own);
    return r ? `His last answer here: ${clean(r.answer)} (to Q-${r.id} ${clean(r.text)})` : "";
  },
};

/** Cuts the longest lines so that all of them, joined, stay within `max`. */
function share(lines: string[], max: number): string[] {
  const out = [...lines];
  let room = max - (lines.length - 1);
  const shortestFirst = lines.map((_, i) => i).sort((a, b) => lines[a]!.length - lines[b]!.length);
  shortestFirst.forEach((i, done) => {
    const fair = Math.floor(room / (lines.length - done));
    if (out[i]!.length > fair) out[i] = `${out[i]!.slice(0, fair - 1)}…`;
    room -= out[i]!.length;
  });
  return out;
}

/** The lines with their kind, the id `memoryLatelyHidden` removes them by. A part that can't be read is left out with one stderr line. */
export function latelyEntries({ cwd, now, hidden, skip = [] }: LatelyArgs): { kind: LatelyKind; text: string }[] {
  let db: Database | null = null;
  try {
    const path = join(appDir(), "tasks", "tasks.db");
    if (!cwd || !existsSync(path) || isHidden(cwd, hidden)) return [];
    const off = new Set<LatelyKind>([...managersSettings(loadConfigSync()).settings.memoryLatelyHidden, ...skip]);
    // Opened this way so that the hook's bundle keeps free of bun:sqlite (it runs on every tool call).
    const { Database: Db } = process.getBuiltinModule(["bun", "sqlite"].join(":")) as typeof import("bun:sqlite");
    db = new Db(path, { readonly: true });
    db.run(`PRAGMA busy_timeout = ${BUSY_MS}`);
    const c: Ctx = { db, own: projectKeyOf(cwd).toLowerCase(), now, places: placesOf(db, hidden) };
    const found = (Object.keys(READERS) as LatelyKind[]).filter((kind) => !off.has(kind)).flatMap((kind) => {
      try {
        const text = READERS[kind](c);
        return text ? [{ kind, text }] : [];
      } catch (err) {
        report(`the ${kind} line`, err);
        return [];
      }
    });
    const cut = share(found.map((f) => f.text), LATELY_MAX_CHARS);
    return found.map((f, i) => ({ kind: f.kind, text: cut[i]! }));
  } catch (err) {
    report("everything", err);
    return [];
  } finally {
    db?.close();
  }
}

export const latelyLines = (args: LatelyArgs): string[] => latelyEntries(args).map((e) => e.text);

/** `latelyLines` for a session starting in `cwd` now; [] when the hidden and private lists can't be read. */
export function latelyFor(cwd: string, skip: readonly LatelyKind[] = []): string[] {
  try {
    const config = loadConfigSync();
    return latelyLines({ cwd, now: Date.now(), hidden: [...privateList(config), ...(config.hiddenProjects ?? [])], skip });
  } catch (err) {
    report("everything", err);
    return [];
  }
}
