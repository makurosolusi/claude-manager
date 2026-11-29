import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "../cli.error.ts";
import { withFileLock } from "../storage/file.lock.ts";
import { checkText } from "./brain.ops.ts";
import { BRAIN_FILE_MODE, brainDir, brainRoot, ensureBrainDir, ensureBrainRoot } from "./brain.paths.ts";
import { nearDuplicate } from "./brain.score.ts";
import { brainEtag, BRAIN_STALE_CODE } from "./brain.store.ts";
import type { BrainOp } from "./brain.types.ts";
import { emptyGlobal, GLOBAL_ITEMS_MAX, type GlobalBrain, type MemoryItem, type MemorySource, type UsageMap } from "./brain.memory.types.ts";

// The global brain (`brain/_global.json`) and per-project note usage (`brain/<key>/usage.json`). Reads are one sync file
// read each (the SessionStart hook uses them); every write runs under one cross-process lock, `brain/_global.lock`.

export const globalFile = () => join(brainRoot(), "_global.json");
export const memoryLockFile = () => join(brainRoot(), "_global.lock");
export const usageFile = (key: string) => join(brainDir(key), "usage.json");
// Global use counts live apart from `_global.json`, so a search never changes the global etag.
export const globalUsageFile = () => join(brainRoot(), "_global.usage.json");

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

function readOrNull(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return null;
    throw new Error(`read ${path}: ${msg(err)}`, { cause: err });
  }
}

function writeAtomic(path: string, value: unknown): void {
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: BRAIN_FILE_MODE });
    renameSync(tmp, path);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw new Error(`write ${path}: ${msg(err)}`, { cause: err });
  }
}

const parse = <T>(path: string, text: string): T => {
  try {
    return JSON.parse(text) as T;
  } catch (err) {
    throw new Error(`invalid JSON in ${path}: ${msg(err)}`, { cause: err });
  }
};

/** The global brain as stored (no usage overlay) and the etag of its file; a missing file is empty. */
function readRaw(): { brain: GlobalBrain; etag: string } {
  const text = readOrNull(globalFile());
  if (text === null) return { brain: emptyGlobal(), etag: brainEtag("") };
  const v = parse<Partial<GlobalBrain>>(globalFile(), text);
  if (v?.version !== 1) throw new Error(`unsupported global brain version in ${globalFile()}: ${JSON.stringify(v?.version)}`);
  return { brain: { version: 1, seq: Number(v.seq) || 0, items: Array.isArray(v.items) ? v.items : [], candidates: Array.isArray(v.candidates) ? v.candidates : [] }, etag: brainEtag(text) };
}

/** Global usage; missing = none. */
export const readGlobalUsage = (): UsageMap => {
  const text = readOrNull(globalUsageFile());
  return text === null ? {} : parse<UsageMap>(globalUsageFile(), text);
};

/** The global brain with each note's use count overlaid, and the etag of `_global.json` (usage never changes it). */
export function readGlobal(): { brain: GlobalBrain; etag: string } {
  const r = readRaw();
  const usage = readGlobalUsage();
  for (const i of r.brain.items) Object.assign(i, { uses: usage[i.id]?.uses ?? 0, ...(usage[i.id]?.lastUsedAt ? { lastUsedAt: usage[i.id]!.lastUsedAt } : {}) });
  return r;
}

/** Usage of one project's notes; missing = none. */
export const readUsage = (key: string): UsageMap => {
  const text = readOrNull(usageFile(key));
  return text === null ? {} : parse<UsageMap>(usageFile(key), text);
};

/** Runs `fn` under the memory lock. */
export const withMemoryLock = <T>(fn: () => Promise<T> | T): Promise<T> => {
  ensureBrainRoot();
  return withFileLock(memoryLockFile(), async () => fn());
};

/** Read-modify-write of the global brain under the lock; a given `etag` that no longer matches is a 412 conflict. */
export function mutateGlobal<T>(fn: (b: GlobalBrain) => T, etag?: string): Promise<{ result: T; etag: string }> {
  return withMemoryLock(() => {
    const cur = readRaw();
    if (etag !== undefined && etag !== cur.etag) throw new CliError("global brain changed since it was read; reload and try again", BRAIN_STALE_CODE, "conflict");
    const result = fn(cur.brain);
    writeAtomic(globalFile(), cur.brain);
    return { result, etag: readRaw().etag };
  });
}

/** Sanitized text or a 400 CliError (empty, too long, looks like a secret). */
export function cleanText(text: unknown): string {
  const c = checkText(text as string);
  if ("reason" in c) throw new CliError(`note ${c.reason}`);
  return c.text;
}

const notFound = (id: string) => new CliError(`no global note ${id}`, 1, "not_found");
export const findIn = (list: MemoryItem[], id: string): number => {
  const i = list.findIndex((x) => x.id === id);
  if (i < 0) throw notFound(id);
  return i;
};

/** Adds a note, or returns the near-duplicate already there (`merged`), pinning it when the new one asks for a pin. */
export function addTo(b: GlobalBrain, text: string, source: MemorySource, now: string, pinned = false): { item: MemoryItem; merged: boolean } {
  const t = cleanText(text);
  const dup = b.items.find((i) => nearDuplicate(i.text, t));
  if (dup) {
    if (pinned) dup.pinned = true;
    return { item: dup, merged: true };
  }
  if (b.items.length >= GLOBAL_ITEMS_MAX) throw new CliError(`the global brain is full (${GLOBAL_ITEMS_MAX} notes); remove one first`);
  const item: MemoryItem = { id: `g${++b.seq}`, text: t, scope: "global", pinned, createdAt: now, source, uses: 0 };
  b.items.push(item);
  return { item, merged: false };
}

/** ponytail: "project-specific" = a path, a file name, backticks or a call; a regex, not a model judgement. */
const PROJECT_SPECIFIC = /`|(?:^|\s)[.~]?\/\S|\b[\w-]+\.(?:[cm]?[jt]sx?|py|go|rs|rb|java|json|ya?ml|toml|md|sh|css|html)\b|\w\(\)/i;

/** Texts of applied summarizer decision adds tagged `global` that name no paths or code: the promotion candidates. */
export const globalCandidates = (ops: BrainOp[]): string[] =>
  ops.flatMap((o) => (o.op === "add" && o.global && o.section === "decisions" && !PROJECT_SPECIFIC.test(o.text) ? [o.why ? `${o.text}: why ${o.why}` : o.text] : []));

/**
 * Files summarizer suggestions from project `key` as candidates (never as notes): ones that duplicate a note or a
 * candidate are skipped. Returns how many were filed.
 */
export const suggestGlobal = (key: string, texts: string[], now: string): Promise<number> =>
  mutateGlobal((b) => {
    let n = 0;
    for (const raw of texts) {
      const c = checkText(raw);
      if ("reason" in c || [...b.items, ...b.candidates].some((i) => nearDuplicate(i.text, c.text))) continue;
      b.candidates.push({ id: `g${++b.seq}`, text: c.text, scope: "global", pinned: false, createdAt: now, source: { project: key, by: "summarizer" }, uses: 0 });
      n++;
    }
    return n;
  }).then((r) => r.result);

/**
 * Adds one use to each listed note: global ids in `_global.usage.json`, project ids in that project's usage.json.
 * Anyone may write these (a ranking hint, never trusted). ponytail: no per-session limit on counted uses.
 */
export const touchNotes = (globalIds: string[], project: { key: string; ids: string[] } | null, now: string): Promise<void> =>
  withMemoryLock(() => {
    if (globalIds.length) {
      const live = new Set(readRaw().brain.items.map((i) => i.id));
      const usage = Object.fromEntries(Object.entries(readGlobalUsage()).filter(([id]) => live.has(id))); // drops removed notes
      for (const id of globalIds) if (live.has(id)) usage[id] = { uses: (usage[id]?.uses ?? 0) + 1, lastUsedAt: now };
      writeAtomic(globalUsageFile(), usage);
    }
    if (project?.ids.length) {
      const usage = readUsage(project.key);
      for (const id of project.ids) usage[id] = { uses: (usage[id]?.uses ?? 0) + 1, lastUsedAt: now };
      ensureBrainDir(project.key);
      writeAtomic(usageFile(project.key), usage);
    }
  });
