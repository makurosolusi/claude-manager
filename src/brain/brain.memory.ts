import { CliError } from "../cli.error.ts";
import { applyOps } from "./brain.ops.ts";
import { addTo, cleanText, findIn, mutateGlobal, readGlobal, readUsage, touchNotes, withMemoryLock } from "./brain.global.store.ts";
import { nearDuplicate, normalizeText } from "./brain.score.ts";
import { appendHistory, readBrain, writeBrain } from "./brain.store.ts";
import { BRAIN_SECTIONS, type BrainItem, type BrainItemSrc, type BrainOp, type BrainSectionId, type BrainView } from "./brain.types.ts";
import type { MemoryItem, MemoryScope, MemorySource, UsageMap } from "./brain.memory.types.ts";

// Note CRUD over both layers for the CLI, the MCP tools and the dashboard. Global notes: `_global.json`. Project notes
// are project brain items, written with `applyOps` (managers as source `update`, so pins and decisions stay owner-only).
// ponytail: project writes here go straight to brain.md under the memory lock plus the etag check, not through the
// host; a checkpoint landing in the same millisecond can still lose to it. Route them via a host verb if that bites.

export const DEFAULT_SECTION: BrainSectionId = "conventions";

/** The writer: the owner (dashboard) or a manager (`manager:<id>`). */
export type Actor = "owner" | `manager:${string}`;

const BY: Record<BrainItemSrc, (i: BrainItem) => MemorySource["by"]> = {
  owner: () => "owner",
  model: () => "summarizer",
  update: (i) => `manager:${i.session ?? "unknown"}`,
};

/** A project brain item as a note, with its usage. */
export const toNote = (key: string, section: BrainSectionId, i: BrainItem, usage: UsageMap): MemoryItem => ({
  id: i.id, text: i.text, scope: "project", pinned: !!i.pinned, createdAt: i.at, source: { project: key, by: BY[i.src](i) },
  uses: usage[i.id]?.uses ?? 0, ...(usage[i.id]?.lastUsedAt ? { lastUsedAt: usage[i.id]!.lastUsedAt } : {}), section,
});

export const projectNotes = (view: BrainView, usage: UsageMap): MemoryItem[] =>
  BRAIN_SECTIONS.flatMap((s) => view.sections[s].map((i) => toNote(view.key, s, i, usage)));

/** Global notes, project notes (when `key`), or both. */
export function listNotes(o: { scope?: MemoryScope; key?: string }): MemoryItem[] {
  const out: MemoryItem[] = [];
  if (o.scope !== "project") out.push(...readGlobal().brain.items);
  if (o.scope !== "global" && o.key) out.push(...projectNotes(readBrain(o.key), readUsage(o.key)));
  return out;
}

/** Notes holding every word of `query` (case and punctuation ignored); each hit gets one use. */
export async function searchNotes(query: string, o: { scope?: MemoryScope; key?: string }, now = new Date()): Promise<MemoryItem[]> {
  const words = normalizeText(query).split(" ").filter(Boolean);
  if (!words.length) throw new CliError("search needs at least one word");
  const hits = listNotes(o).filter((n) => words.every((w) => normalizeText(n.text).includes(w)));
  const g = hits.filter((n) => n.scope === "global").map((n) => n.id);
  const p = hits.filter((n) => n.scope === "project").map((n) => n.id);
  if (hits.length) await touchNotes(g, o.key && p.length ? { key: o.key, ids: p } : null, now.toISOString());
  return hits;
}

const sourceOf = (a: Actor) => (a === "owner" ? { source: "owner" as const } : { source: "update" as const, session: a.slice("manager:".length) });
const needKey = (key: string | undefined) => {
  if (!key) throw new CliError("project notes need a project (--project <dir>)");
  return key;
};

/** Applies ops to project `key` as `actor` and records one history line; any rejection is a 400 (409 for pin rules). */
function writeProject(key: string, ops: BrainOp[], actor: Actor, now: string): BrainView {
  const cur = readBrain(key);
  const { source, session } = sourceOf(actor);
  const res = applyOps(cur, ops, { source, ...(session ? { session } : {}), now });
  if (res.rejected.length) throw new CliError(`project brain ${key}: ${res.rejected.map((r) => r.reason).join("; ")}`);
  const view = writeBrain(key, res.brain, cur.etag);
  appendHistory(key, { ts: now, source: actor === "owner" ? "owner" : "brain-update", ...(session ? { session } : {}), ops: res.applied, inverse: res.inverse });
  return view;
}

const newestIn = (v: BrainView, section: BrainSectionId) => v.sections[section].at(-1)!;
const findProject = (key: string, id: string) => {
  const v = readBrain(key);
  for (const s of BRAIN_SECTIONS) {
    const i = v.sections[s].find((x) => x.id === id);
    if (i) return { view: v, section: s, item: i };
  }
  throw new CliError(`no note ${id} in project ${key}`, 1, "not_found");
};

export interface AddInput {
  scope: MemoryScope;
  text: string;
  actor: Actor;
  key?: string;
  section?: BrainSectionId;
  pinned?: boolean;
  now?: Date;
  /** Global only: the etag the caller read; a stale one is a 412, checked under the lock. */
  etag?: string;
}

const ownerOnly = (what: string) => new CliError(`only the owner can ${what}`);
/** A manager may change only global notes it wrote itself; the owner may change any. */
const mayChange = (n: MemoryItem, actor: Actor) => actor === "owner" || n.source.by === actor;

/** Adds a note, or returns the near-duplicate already in that layer (`merged: true`). */
export async function addNote(inp: AddInput): Promise<{ item: MemoryItem; merged: boolean }> {
  const now = (inp.now ?? new Date()).toISOString();
  if (inp.scope === "global") {
    if (inp.pinned && inp.actor !== "owner") throw ownerOnly("pin a global note");
    return (await mutateGlobal((b) => addTo(b, inp.text, { by: inp.actor, ...(inp.key ? { project: inp.key } : {}) }, now, inp.pinned), inp.etag)).result;
  }
  const key = needKey(inp.key);
  const text = cleanText(inp.text);
  return withMemoryLock(() => {
    const view = readBrain(key);
    const notes = projectNotes(view, readUsage(key));
    const dup = notes.find((n) => nearDuplicate(n.text, text));
    if (dup) return { item: dup, merged: true };
    const section = inp.section ?? DEFAULT_SECTION;
    const ops: BrainOp[] = [{ op: "add", section, text }];
    if (inp.pinned) ops.push({ op: "pin", id: `b${view.seq + 1}`, pinned: true }); // the id the add takes
    const after = writeProject(key, ops, inp.actor, now);
    return { item: toNote(key, section, newestIn(after, section), {}), merged: false };
  });
}

/** Changes the text of a note. */
export async function editNote(scope: MemoryScope, id: string, text: string, actor: Actor, key?: string, now = new Date(), etag?: string): Promise<MemoryItem> {
  if (scope === "global") {
    return (await mutateGlobal((b) => {
      const n = b.items[findIn(b.items, id)]!;
      if (!mayChange(n, actor)) throw ownerOnly(`change a note written by ${n.source.by}`);
      // The editor becomes the author, so the owner sees who wrote the text that is injected now.
      return Object.assign(n, { text: cleanText(text), source: { ...n.source, by: actor, editedAt: now.toISOString() } });
    }, etag)).result;
  }
  const k = needKey(key);
  return withMemoryLock(() => {
    const { section } = findProject(k, id);
    writeProject(k, [{ op: "update", id, text }], actor, now.toISOString());
    return toNote(k, section, findProject(k, id).item, readUsage(k));
  });
}

/** Removes a note and returns it (the dashboard's Undo re-adds it). */
export async function removeNote(scope: MemoryScope, id: string, actor: Actor, key?: string, now = new Date(), etag?: string): Promise<MemoryItem> {
  if (scope === "global") {
    return (await mutateGlobal((b) => {
      const at = findIn(b.items, id);
      const n = b.items[at]!;
      if (n.pinned && actor !== "owner") throw ownerOnly("remove a pinned global note");
      if (!mayChange(n, actor)) throw ownerOnly(`remove a note written by ${n.source.by}`);
      return b.items.splice(at, 1)[0]!;
    }, etag)).result;
  }
  const k = needKey(key);
  return withMemoryLock(() => {
    const { section, item } = findProject(k, id);
    writeProject(k, [{ op: "remove", id }], actor, now.toISOString());
    return toNote(k, section, item, {});
  });
}

/** Pins or unpins. Project pins stay owner-only (applyOps rejects a manager's). */
export async function pinNote(scope: MemoryScope, id: string, pinned: boolean, actor: Actor, key?: string, now = new Date(), etag?: string): Promise<MemoryItem> {
  if (scope === "global") {
    if (actor !== "owner") throw ownerOnly("pin or unpin a global note");
    return (await mutateGlobal((b) => Object.assign(b.items[findIn(b.items, id)]!, { pinned }), etag)).result;
  }
  const k = needKey(key);
  return withMemoryLock(() => {
    const { section } = findProject(k, id);
    writeProject(k, [{ op: "pin", id, pinned }], actor, now.toISOString());
    return toNote(k, section, findProject(k, id).item, readUsage(k));
  });
}

/**
 * Moves a note to the other layer: add to the target first, then remove from the source, so a full or refusing target
 * leaves the note where it was. A refused removal undoes the add. `etag` guards the global side.
 */
export async function moveNote(from: MemoryScope, id: string, actor: Actor, key: string | undefined, section?: BrainSectionId, etag?: string): Promise<MemoryItem> {
  const k = needKey(key);
  const gl = readGlobal().brain.items;
  const note = from === "global" ? gl[findIn(gl, id)]! : findProject(k, id).item;
  const to: MemoryScope = from === "global" ? "project" : "global";
  const pinned = to === "global" && actor === "owner" && !!note.pinned;
  const added = await addNote({ scope: to, text: note.text, actor, key: k, pinned, ...(section ? { section } : {}), ...(to === "global" && etag ? { etag } : {}) });
  try {
    await removeNote(from, id, actor, k, undefined, from === "global" ? etag : undefined);
  } catch (err) {
    if (!added.merged) await removeNote(to, added.item.id, "owner", k);
    throw err;
  }
  return added.item;
}

/** Owner decision on a "Suggested for all projects" candidate: promote makes it a global note, dismiss drops it. */
export async function decideCandidate(id: string, promote: boolean, now = new Date(), etag?: string): Promise<MemoryItem | null> {
  return (await mutateGlobal((b) => {
    const [c] = b.candidates.splice(findIn(b.candidates, id), 1);
    return promote ? addTo(b, c!.text, c!.source, now.toISOString()).item : null;
  }, etag)).result;
}
