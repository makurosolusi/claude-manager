import { readdirSync, readFileSync } from "node:fs";
import { CliError } from "../cli.error.ts";
import { confine, NOTE_ID_RE } from "./notes.paths.ts";
import { projectsOnDisk, writeAtomic } from "./notes.store.ts";
import type { SpokenPassage } from "./notes.types.ts";

// What the owner spoke into a note, kept unchanged in <project>/.voice/<noteId>.json (0600). The file is keyed by the note id and
// stays where it is while the note is in the trash. It is never indexed: notes.db holds no spoken text.

export const NOTE_SPOKEN_MAX = 20_000;
const VOICE = ".voice";
const FILE_RE = /^([a-z0-9]{8,32})\.json$/;

const pathOf = (project: string, id: string, create = false): string => confine(project, [VOICE, `${id}.json`], { create });
const isPassage = (p: unknown): p is SpokenPassage =>
  typeof p === "object" && p !== null && typeof (p as SpokenPassage).at === "number" && typeof (p as SpokenPassage).text === "string";

/** The passages of the file; none when there is no file; throws when it can't be read or isn't one. */
function load(project: string, id: string): SpokenPassage[] {
  let raw: string;
  try {
    raw = readFileSync(pathOf(project, id), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
  const data = JSON.parse(raw) as { v?: unknown; items?: unknown } | null;
  if (data?.v !== 1 || !Array.isArray(data.items) || !data.items.every(isPassage)) throw new Error("not a list of spoken passages");
  return data.items;
}

/** What was spoken into note `id`, oldest first. A broken file is logged and reads as nothing. */
export function readSpoken(project: string, id: string, log: (line: string) => void = () => undefined): SpokenPassage[] {
  if (!NOTE_ID_RE.test(id)) return [];
  try {
    return load(project, id);
  } catch (err) {
    log(`notes: the spoken text of note ${id} can't be read: ${(err as Error).message}`);
    return [];
  }
}

/** Keeps one more passage. A broken file is left as it is, so what it holds is not lost. */
export function addSpoken(project: string, id: string, text: unknown, at: number): void {
  if (!NOTE_ID_RE.test(id)) throw new CliError("expected a note id");
  if (typeof text !== "string" || !text.trim() || text.length > NOTE_SPOKEN_MAX) throw new CliError(`text must be 1 to ${NOTE_SPOKEN_MAX} characters`);
  const path = pathOf(project, id, true);
  let items: SpokenPassage[];
  try {
    items = load(project, id);
  } catch (err) {
    throw new CliError(`keep spoken text of note ${id}: its file can't be read: ${(err as Error).message}`, 1, "server");
  }
  writeAtomic(path, JSON.stringify({ v: 1, items: [...items, { at, text }] }));
}

/** The notes that were spoken into (by file name; no content is read). A folder that can't be read is logged and skipped. */
export function voiceFiles(log: (line: string) => void = () => undefined): { project: string; id: string }[] {
  const files: { project: string; id: string }[] = [];
  for (const project of projectsOnDisk()) {
    try {
      for (const e of readdirSync(confine(project, [VOICE]), { withFileTypes: true })) {
        const id = e.isFile() ? FILE_RE.exec(e.name)?.[1] : undefined;
        if (id) files.push({ project, id });
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") log(`notes: list spoken notes of ${project}: ${(err as Error).message}`);
    }
  }
  return files;
}
export const voiceIds = (log?: (line: string) => void): Set<string> => new Set(voiceFiles(log).map((f) => f.id));
