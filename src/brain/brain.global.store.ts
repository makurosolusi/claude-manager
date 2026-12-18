import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "../cli.error.ts";
import { withFileLock } from "../storage/file.lock.ts";
import { fitNote, LIVE_PIECES_MAX, nextToRoll } from "./brain.fit.ts";
import { BRAIN_FILE_MODE, brainDir, brainRoot, ensureBrainDir, ensureBrainRoot } from "./brain.paths.ts";
import { byId } from "./brain.score.ts";
import { isPrivate } from "../projects/projects.private.ts";
import { approvalOf, conflictsOf, expireCandidates, ownerWordsApproval, profileRefusal, upgradeLegacy } from "./brain.profile.ts";
import { cachedLookup, type OwnerWordsLookup } from "./brain.provenance.ts";
import { brainEtag, BRAIN_STALE_CODE, readMeta } from "./brain.store.ts";
import type { BrainOp } from "./brain.types.ts";
import { emptyGlobal, GLOBAL_ITEMS_MAX, PROFILE_PENDING_MAX, type GlobalBrain, type MemoryItem, type MemorySource, type UsageMap } from "./brain.memory.types.ts";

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
  const list = (x: unknown): MemoryItem[] => (Array.isArray(x) ? x : []);
  return { brain: { version: 1, seq: Number(v.seq) || 0, items: list(v.items), candidates: list(v.candidates), archived: list(v.archived), expired: list(v.expired) }, etag: brainEtag(text) };
}

/** Global usage; missing = none. */
export const readGlobalUsage = (): UsageMap => {
  const text = readOrNull(globalUsageFile());
  return text === null ? {} : parse<UsageMap>(globalUsageFile(), text);
};

/**
 * The global brain with each note's use count overlaid, and the etag of `_global.json` (usage never changes it). Legacy
 * notes found in the owner's words read as owner-approved; with `now`, candidates past their TTL read as expired. Both
 * are stored by the next write.
 */
export function readGlobal(now?: Date): { brain: GlobalBrain; etag: string } {
  const r = readRaw();
  const at = (now ?? new Date()).toISOString();
  upgradeLegacy(r.brain, cachedLookup, at);
  upgradeCandidates(r.brain, cachedLookup, at);
  if (now) expireCandidates(r.brain, now);
  const usage = readGlobalUsage();
  for (const i of r.brain.items) Object.assign(i, { approval: approvalOf(i), uses: usage[i.id]?.uses ?? 0, ...(usage[i.id]?.lastUsedAt ? { lastUsedAt: usage[i.id]!.lastUsedAt } : {}) });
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
    const at = new Date().toISOString();
    upgradeLegacy(cur.brain, cachedLookup, at);
    upgradeCandidates(cur.brain, cachedLookup, at);
    const result = fn(cur.brain);
    writeAtomic(globalFile(), cur.brain);
    return { result, etag: readRaw().etag };
  });
}

/** The pieces of a note (`fitNote`) or a 400 CliError (empty, looks like a secret). */
export function piecesOf<T extends { id: string; text: string }>(text: unknown, others: readonly T[]): { text: string; dup?: T }[] {
  const c = fitNote(text as string, others);
  if ("reason" in c) throw new CliError(`note ${c.reason}`);
  return c.pieces;
}

const notFound = (id: string) => new CliError(`no global note ${id}`, 1, "not_found");
export const findIn = (list: MemoryItem[], id: string): number => {
  const i = list.findIndex((x) => x.id === id);
  if (i < 0) throw notFound(id);
  return i;
};

/** Moves the listed global notes to the archive and returns them. */
export function archiveGlobal(b: GlobalBrain, ids: readonly string[]): MemoryItem[] {
  const gone = b.items.filter((i) => ids.includes(i.id));
  b.items = b.items.filter((i) => !ids.includes(i.id));
  b.archived = [...(b.archived ?? []), ...gone];
  return gone;
}

/**
 * A pending candidate whose `evidence` (never its own text: that is a manager's paraphrase) is found in the owner's own
 * words activates, like a proposal made with such evidence: it replaces the note it `replaces` and lists what it may
 * contradict. Text or evidence that holds a secret or personal data stays pending. Returns how many were activated.
 */
export function upgradeCandidates(b: GlobalBrain, lookup: () => OwnerWordsLookup, now: string): number {
  const open = b.candidates.filter((c) => c.evidence && !profileRefusal(c.text) && !profileRefusal(c.evidence));
  if (!open.length) return 0;
  const find = lookup();
  let n = 0;
  for (const c of open) {
    const ref = find(c.evidence!);
    if (!ref) continue;
    b.candidates = b.candidates.filter((x) => x.id !== c.id);
    const old = c.replaces ? archiveGlobal(b, [c.replaces])[0] : undefined;
    const p = addTo(b, c.text, c.source, now, old?.pinned, false);
    for (const m of b.items.filter((i) => p.made.includes(i.id))) {
      Object.assign(m, { approval: ownerWordsApproval(ref, now), evidence: c.evidence, ...(old ? { replaces: old.id } : {}) });
      const hits = conflictsOf(b, m);
      if (hits.length) m.conflicts = hits;
    }
    n++;
  }
  return n;
}

const byOwner = (i: MemoryItem) => i.source.by === "owner";

/** Archives notes until the layer fits; the owner's only when the owner is writing. */
function trim(b: GlobalBrain, fresh: ReadonlySet<string>, owner: boolean): MemoryItem[] {
  const out: MemoryItem[] = [];
  for (let v; b.items.length > GLOBAL_ITEMS_MAX && (v = nextToRoll(b.items, fresh, (i) => !owner && byOwner(i))); ) out.push(...archiveGlobal(b, [v.id]));
  return out;
}

export interface Placed {
  item: MemoryItem;
  merged: boolean;
  /** Notes archived to make room, the new one included when it found no room. */
  rolled: MemoryItem[];
  /** Ids this add created. */
  made: string[];
}

/**
 * Adds a note's pieces, or returns the near-duplicate already there (`merged`), pinning it when the new one asks for a
 * pin. A full layer rolls its oldest unpinned note to the archive.
 */
export function addTo(b: GlobalBrain, text: string, source: MemorySource, now: string, pinned = false, owner = source.by === "owner"): Placed {
  const pieces = piecesOf(text, b.items);
  if (pinned) for (const p of pieces) if (p.dup) p.dup.pinned = true;
  const made = pieces.filter((p) => !p.dup).map((p): MemoryItem => ({ id: `g${++b.seq}`, text: p.text, scope: "global", pinned, createdAt: now, source, uses: 0 }));
  b.items.push(...made);
  const rolled = archiveGlobal(b, made.slice(LIVE_PIECES_MAX).map((i) => i.id));
  const fresh = new Set(made.map((i) => i.id));
  rolled.push(...trim(b, fresh, owner));
  return made[0] ? { item: made[0], merged: false, rolled, made: [...fresh] } : { item: pieces[0]!.dup!, merged: true, rolled, made: [] };
}

/** Takes an `addTo` back: its notes go, and what it rolled returns (whatever came in since rolls instead). */
export function undoAdd(b: GlobalBrain, p: Placed): void {
  const back = p.rolled.filter((i) => !p.made.includes(i.id));
  const drop = (i: MemoryItem) => !p.made.includes(i.id) && !back.some((x) => x.id === i.id);
  b.items = [...back, ...b.items.filter(drop)].sort(byId);
  b.archived = (b.archived ?? []).filter(drop);
  const fresh = new Set(back.map((i) => i.id));
  trim(b, fresh, back.some(byOwner));
}

/** ponytail: "project-specific" = a path, a file name, backticks or a call; a regex, not a model judgement. */
const PROJECT_SPECIFIC = /`|(?:^|\s)[.~]?\/\S|\b[\w-]+\.(?:[cm]?[jt]sx?|py|go|rs|rb|java|json|ya?ml|toml|md|sh|css|html)\b|\w\(\)/i;

/** Texts of applied summarizer decision adds tagged `global` that name no paths or code: the promotion candidates. */
export const globalCandidates = (ops: BrainOp[]): string[] =>
  ops.flatMap((o) => (o.op === "add" && o.global && o.section === "decisions" && !PROJECT_SPECIFIC.test(o.text) ? [o.why ? `${o.text}: why ${o.why}` : o.text] : []));

/**
 * Files summarizer suggestions from project `key` as candidates (never as notes): ones that duplicate a note or a
 * candidate are skipped, and so are all suggestions from a private project, personal data and a full queue. Returns how many were filed.
 */
export const suggestGlobal = (key: string, texts: string[], now: string): Promise<number> =>
  mutateGlobal((b) => {
    let n = 0;
    const cwd = readMeta(key).cwd;
    if (cwd && isPrivate(cwd)) return 0;
    for (const raw of texts) {
      if (profileRefusal(raw)) continue;
      const c = fitNote(raw, [...b.items, ...b.candidates]);
      for (const p of "reason" in c ? [] : c.pieces) {
        if (p.dup || b.candidates.length >= PROFILE_PENDING_MAX) continue;
        b.candidates.push({ id: `g${++b.seq}`, text: p.text, scope: "global", pinned: false, createdAt: now, source: { project: key, by: "summarizer" }, uses: 0 });
        n++;
      }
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
