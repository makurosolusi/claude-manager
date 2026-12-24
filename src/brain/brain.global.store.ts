import { renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "../cli.error.ts";
import { withFileLock } from "../storage/file.lock.ts";
import { fitNote, LIVE_PIECES_MAX, nextToRoll } from "./brain.fit.ts";
import { BRAIN_FILE_MODE, brainDir, brainRoot, ensureBrainDir, ensureBrainRoot } from "./brain.paths.ts";
import { factsOf, markReplaced } from "./brain.replaced.ts";
import { byId } from "./brain.score.ts";
import { isPrivate } from "../projects/projects.private.ts";
import { type ApprovalVia, conflictsOf, expireCandidates, isOwnerRule, ownerWordsApproval, profileRefusal, upgradeLegacy } from "./brain.profile.ts";
import { globalFile, globalOrNull, globalUsageFile, msg, readGlobalUsage, readRaw, readUsage, usageFile, withUsage } from "./brain.global.read.ts";
import { cachedLookup, type OwnerWordsLookup } from "./brain.provenance.ts";
import { brainEtag, BRAIN_STALE_CODE, readMeta } from "./brain.store.ts";
import type { BrainOp } from "./brain.types.ts";
import { emptyGlobal, GLOBAL_ITEMS_MAX, PROFILE_PENDING_MAX, type GlobalBrain, type MemoryItem, type MemorySource, type UsageMap } from "./brain.memory.types.ts";

// The global brain (`brain/_global.json`) and per-project note usage (`brain/<key>/usage.json`). Reads are one sync file
// read each (the SessionStart hook uses them); every write runs under one cross-process lock, `brain/_global.lock`.

// The plain reads (paths, raw read, usage) live in brain.global.read.ts, which the hooks use without the owner-words lookup.
export { globalFile, globalUsageFile, readGlobalUsage, readUsage, usageFile };
export const memoryLockFile = () => join(brainRoot(), "_global.lock");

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
  return withUsage(r);
}

/** The global brain for a summary with legacy notes and candidates upgraded (`readGlobal`), or null when unreadable; for the host and CLI. */
export const upgradedGlobal = (): GlobalBrain | null => globalOrNull(readGlobal);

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
  const open = b.candidates.filter((c) => !c.byClick && c.evidence && !profileRefusal(c.text) && !profileRefusal(c.evidence));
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
      Object.assign(m, { approval: ownerWordsApproval(ref, now), evidence: c.evidence, ...(old ? { replaces: old.id } : {}), ...factsOf(c) });
      const hits = conflictsOf(b, m);
      if (hits.length) m.conflicts = hits;
    }
    if (old) markReplaced(old, p.item.id, now, p.made);
    n++;
  }
  return n;
}

const byOwner = (i: Pick<MemoryItem, "source">) => i.source.by === "owner";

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
  /** Ids an owner's add approves: what it created, and the notes that were there and got his pin. */
  approves: string[];
}

/** The owner's pin on `i`, made through `via`; one made elsewhere takes no rule back. */
export function pinItem(i: MemoryItem, via: ApprovalVia): void {
  if (!isOwnerRule(i)) i.pinnedVia = via;
  i.pinned = true;
}

/**
 * Adds a note's pieces, or returns the near-duplicate already there (`merged`), pinning it when the owner's new one asks for a
 * pin. A close note in other words is no duplicate when the owner pins his, or when it is a manager's and the new one is his:
 * his text takes its place and that one goes to the archive. `via`: where the owner pins; only a pin in the dashboard replaces a
 * rule of his, and an import ("migration") pins nothing that is here. A full layer rolls its oldest unpinned note to the archive.
 */
export function addTo(b: GlobalBrain, text: string, source: MemorySource, now: string, pinned = false, owner = source.by === "owner", via: ApprovalVia = "cli"): Placed {
  const pieces = piecesOf(text, b.items);
  const click = pinned && via === "dashboard";
  const gives = (dup: MemoryItem, to: string) => owner && dup.text !== to && (pinned || (byOwner({ source }) && !byOwner(dup))) && (click || !isOwnerRule(dup));
  const replaced = new Set(pieces.flatMap((p) => (p.dup && gives(p.dup, p.text) ? [p.dup.id] : [])));
  const isNew = (p: (typeof pieces)[number]) => !p.dup || replaced.has(p.dup.id);
  const pins = pinned && owner && via !== "migration" ? pieces.flatMap((p) => (isNew(p) ? [] : [p.dup!])) : [];
  for (const dup of pins) pinItem(dup, via);
  const rolled = archiveGlobal(b, [...replaced]);
  const part = pieces.length > 1 ? { part: true as const } : {};
  const made = pieces.filter(isNew).map((p): MemoryItem => ({ id: `g${++b.seq}`, text: p.text, scope: "global", pinned, ...(pinned && owner ? { pinnedVia: via } : {}), createdAt: now, source, uses: 0, ...part }));
  b.items.push(...made);
  rolled.push(...archiveGlobal(b, made.slice(LIVE_PIECES_MAX).map((i) => i.id)));
  const fresh = new Set(made.map((i) => i.id));
  rolled.push(...trim(b, fresh, owner));
  const approves = [...fresh, ...pins.map((i) => i.id)];
  return made[0] ? { item: made[0], merged: false, rolled, made: [...fresh], approves } : { item: pieces[0]!.dup!, merged: true, rolled, made: [], approves };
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
export const PROJECT_SPECIFIC = /`|(?:^|\s)[.~]?\/\S|\b[\w-]+\.(?:[cm]?[jt]sx?|py|go|rs|rb|java|json|ya?ml|toml|md|sh|css|html)\b|\w\(\)/i;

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
