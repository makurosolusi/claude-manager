import { CliError } from "../cli.error.ts";
import { savedLine } from "./brain.fit.ts";
import { addTo, archiveGlobal, findIn, mutateGlobal, piecesOf, pinItem, readGlobal, readUsage, touchNotes, undoAdd, withMemoryLock } from "./brain.global.store.ts";
import { applyOps, archivedIn } from "./brain.ops.ts";
import { findRecord } from "../verify/verify.store.ts";
import { approve, checkProposal, confirm, conflictsOf, expireCandidates, isOwnerRule, ownerWordsApproval, propose, type ApprovalVia, type ProposeOpts } from "./brain.profile.ts";
import { freshLookup } from "./brain.provenance.ts";
import { bringBackGlobal, checkFacts, factsOf, markReplaced, replaceGlobal } from "./brain.replaced.ts";
import { projectNotes, toNote } from "./brain.notes.project.ts";
import { buildRefs } from "./brain.refs.ts";
import { byId, normalizeText, scoreOf } from "./brain.score.ts";
import { readBrain, readHistory, readMeta, writeBrain } from "./brain.store.ts";
import { BRAIN_SECTIONS, type ApplyOpsResult, type BrainItem, type BrainItemSrc, type BrainOp, type BrainSectionId, type BrainView } from "./brain.types.ts";
import type { MemoryItem, MemoryScope, MemorySource, UsageMap } from "./brain.memory.types.ts";

// Note CRUD over both layers for the CLI, the MCP tools and the dashboard. Global notes: `_global.json`. Project notes
// are project brain items, written with `applyOps` (managers as source `update`, so pins and decisions stay owner-only).
// ponytail: project writes here go straight to brain.md under the memory lock plus the etag check, not through the
// host; a checkpoint landing in the same millisecond can still lose to it. Route them via a host verb if that bites.

export const DEFAULT_SECTION: BrainSectionId = "conventions";

/** The writer: the owner (dashboard) or a manager (`manager:<id>`). */
export type Actor = "owner" | `manager:${string}`;

export { projectNotes, toNote }; // kept in brain.notes.project.ts so the hooks need not load this module

/** Global notes, project notes (when `key`), or both. */
export function listNotes(o: { scope?: MemoryScope; key?: string }): MemoryItem[] {
  const out: MemoryItem[] = [];
  if (o.scope !== "project") out.push(...readGlobal().brain.items);
  if (o.scope !== "global" && o.key) out.push(...projectNotes(readBrain(o.key), readUsage(o.key)));
  return out;
}

/** Notes that rolled out of either layer. */
function archivedNotes({ scope, key }: { scope?: MemoryScope; key?: string }): MemoryItem[] {
  const out = scope === "project" ? [] : [...(readGlobal().brain.archived ?? [])];
  if (scope !== "global" && key) out.push(...archivedIn(readHistory(key, Infinity), readBrain(key)).map((i) => toNote(key, i.section, i, {})));
  return out.map((i) => ({ ...i, archived: true }));
}

/** How many notes a search or list returns by default, and at most. */
export const NOTES_LIMIT = 10;
export const NOTES_LIMIT_MAX = 30;
/** `limit` clamped to 1..NOTES_LIMIT_MAX; anything not a positive number is the default. */
export const clampLimit = (limit: unknown): number => (typeof limit === "number" && limit >= 1 ? Math.min(Math.floor(limit), NOTES_LIMIT_MAX) : NOTES_LIMIT);

/** The first `limit` of `notes`, live before archived, each group by score (pinned first) then id, and how many were left out. */
export function rankNotes(notes: MemoryItem[], limit: unknown, now = Date.now()): { notes: MemoryItem[]; more: number } {
  const n = clampLimit(limit);
  const ranked = [...notes].sort((a, b) => Number(!!a.archived) - Number(!!b.archived) || scoreOf(b, now) - scoreOf(a, now) || byId(a, b));
  return { notes: ranked.slice(0, n), more: Math.max(0, ranked.length - n) };
}

/**
 * Notes holding every word of `query` or of one of `wordings` (case and punctuation ignored), ranked (see `rankNotes`),
 * at most `limit` (default NOTES_LIMIT, max NOTES_LIMIT_MAX); `more` = hits left out. Each live hit returned gets one use.
 */
export async function searchPage(query: string, o: { scope?: MemoryScope; key?: string; limit?: number; wordings?: readonly string[] }, now = new Date()): Promise<{ notes: MemoryItem[]; more: number }> {
  const [words, ...others] = [query, ...(o.wordings ?? [])].map((q) => normalizeText(q).split(" ").filter(Boolean));
  if (!words!.length) throw new CliError("search needs at least one word");
  const asks = [words!, ...others.filter((w) => w.length)];
  const holds = (text: string) => asks.some((ask) => ask.every((w) => text.includes(w)));
  const page = rankNotes([...listNotes(o), ...archivedNotes(o)].filter((n) => holds(normalizeText(n.text))), o.limit, now.getTime());
  const live = page.notes.filter((n) => !n.archived);
  const g = live.filter((n) => n.scope === "global").map((n) => n.id);
  const p = live.filter((n) => n.scope === "project").map((n) => n.id);
  if (live.length) await touchNotes(g, o.key && p.length ? { key: o.key, ids: p } : null, now.toISOString());
  return page;
}

/** `searchPage` without the count of hits left out. */
export const searchNotes = async (query: string, o: { scope?: MemoryScope; key?: string; limit?: number }, now = new Date()): Promise<MemoryItem[]> =>
  (await searchPage(query, o, now)).notes;

/** The actor of a `by` ("manager:<id>" is an agent, anything else the owner's terminal, page or phone). */
export const actorOfBy = (by: unknown): Actor => (typeof by === "string" && by.startsWith("manager:") ? (by as Actor) : "owner");
export const sourceOf = (a: Actor) => (a === "owner" ? { source: "owner" as const } : { source: "update" as const, session: a.slice("manager:".length) });
const needKey = (key: string | undefined) => {
  if (!key) throw new CliError("project notes need a project (--project <dir>)");
  return key;
};

/** Applies ops to project `key` as `actor` and records one history line; any rejection is a 400 (409 for pin rules). */
function writeProject(key: string, ops: BrainOp[], actor: Actor, now: string): ApplyOpsResult & { view: BrainView } {
  const cur = readBrain(key);
  const { source, session } = sourceOf(actor);
  const res = applyOps(cur, ops, { source, ...(session ? { session } : {}), now });
  if (res.rejected.length) throw new CliError(`project brain ${key}: ${res.rejected.map((r) => r.reason).join("; ")}`);
  const view = writeBrain(key, res.brain, cur.etag,
    { ts: now, source: actor === "owner" ? "owner" : "brain-update", ...(session ? { session } : {}), ops: res.applied, inverse: res.inverse, ...(res.rolled.length ? { rolled: res.rolled } : {}) });
  return { ...res, view };
}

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
  /** Why the note matters; stored with the text (same fold as a BRAIN-UPDATE add). */
  why?: string;
  pinned?: boolean;
  now?: Date;
  /** Project only: the project dir (for file refs), `role:`/`model:` writer tag, `--ref` files or `commit:<sha>`, and the id of the resolved record that checks the note. */
  cwd?: string;
  by?: string;
  refs?: string[];
  rid?: string;
  /** Global only: the etag the caller read; a stale one is a 412, checked under the lock. */
  etag?: string;
  /** Global only: the owner's words behind a manager's proposal, and the channel of an owner's add (default "cli"). */
  evidence?: string;
  via?: ApprovalVia;
  /** The days the note holds (YYYY-MM-DD) and where it came from (`inbox#<n>`, `T-<n>`, `chat:<session>/<message>`). */
  since?: string;
  until?: string;
  from?: string;
}

/** True when verify record `rid` exists under any manager session (records are keyed by session, not by project) and has been resolved. */
const resolvedRecord = (rid: string) => !!findRecord(rid)?.resolved;

const ownerOnly = (what: string) => new CliError(`only the owner can ${what}`);

/** A stored note and the one-line result to show; `merged` = it repeats `item`, which was already there. `pending` = a global proposal waiting for the owner. */
export interface AddResult {
  item: MemoryItem;
  merged: boolean;
  saved: string;
  pending?: true;
}

const result = (item: MemoryItem, merged: boolean, rolled: { id: string }[], fresh: (id: string) => boolean): AddResult =>
  ({ item, merged, saved: savedLine(rolled.filter((r) => !fresh(r.id)).length, rolled.some((r) => r.id === item.id)) });

/**
 * A non-owner's global add or edit. Evidence found in the owner's own words (brain.provenance.ts) activates the note at
 * once, approved via "owner-words"; what it replaces is archived and what it may contradict is listed on it, never a
 * block. Otherwise it is a candidate, which never blocks work and expires quietly.
 */
async function proposeOrActivate(text: string, source: MemorySource, now: string, o: ProposeOpts, etag?: string, facts: Pick<MemoryItem, "since" | "until" | "from"> = {}): Promise<AddResult> {
  const ref = o.evidence ? freshLookup()(o.evidence) : null; // read before the lock: the inbox and rule files are not ours
  return (await mutateGlobal((b): AddResult => {
    if (o.replaces) findIn(b.items, o.replaces);
    expireCandidates(b, new Date(now));
    if (!ref) {
      const seq = b.seq;
      const r = propose(b, text, source, now, o);
      for (const c of b.candidates) if (Number(c.id.slice(1)) > seq) Object.assign(c, facts);
      return { item: r.item, merged: r.merged, saved: "pending the owner's approval", ...(r.merged ? {} : { pending: true as const }) };
    }
    const evidence = checkProposal(text, o.evidence);
    const old = o.replaces ? archiveGlobal(b, [o.replaces])[0] : undefined;
    const p = addTo(b, text, source, now, old?.pinned, false);
    for (const m of b.items.filter((i) => p.made.includes(i.id))) {
      Object.assign(m, { approval: ownerWordsApproval(ref, now), ...(evidence ? { evidence } : {}), ...(old ? { replaces: old.id } : {}), ...facts });
      const hits = conflictsOf(b, m);
      if (hits.length) m.conflicts = hits;
    }
    if (old) markReplaced(old, p.item.id, now, p.made);
    return { ...result(p.item, p.merged, p.rolled, (id) => p.made.includes(id)), ...(p.merged ? {} : { saved: `active: the evidence is the owner's own words (${ref})` }) };
  }, etag)).result;
}

/** `addNote` plus the way back (a proposal long enough to be split leaves its later pieces). */
export async function place(raw: AddInput): Promise<AddResult & { undo: () => Promise<unknown> }> {
  const inp = raw.why?.trim() ? { ...raw, text: `${raw.text}: why ${raw.why.trim()}` } : raw;
  const now = (inp.now ?? new Date()).toISOString();
  checkFacts(inp);
  const facts = factsOf(inp);
  if (inp.scope === "global") {
    if (inp.pinned && inp.actor !== "owner") throw ownerOnly("pin a global note");
    const source = { by: inp.actor, ...(inp.key ? { project: inp.key } : {}) };
    if (inp.actor !== "owner") {
      const r = await proposeOrActivate(inp.text, source, now, { evidence: inp.evidence }, inp.etag, facts);
      return { ...r, undo: async () => (r.pending ? mutateGlobal((b) => void (b.candidates = b.candidates.filter((c) => c.id !== r.item.id))) : undefined) };
    }
    const p = (await mutateGlobal((b) => {
      const placed = addTo(b, inp.text, source, now, inp.pinned, true, inp.via);
      approve(b, placed.approves, inp.via ?? "cli", now);
      for (const m of b.items) if (placed.made.includes(m.id)) Object.assign(m, facts);
      return placed;
    }, inp.etag)).result;
    return { ...result(p.item, p.merged, p.rolled, (id) => p.made.includes(id)), undo: () => mutateGlobal((b) => undoAdd(b, p)) };
  }
  const key = needKey(inp.key);
  return withMemoryLock(() => {
    const view = readBrain(key);
    const pieces = piecesOf(inp.text, projectNotes(view, readUsage(key)));
    const text = pieces.filter((p) => !p.dup).map((p) => p.text).join(" ");
    const same = { ...result(pieces[0]!.dup ?? ({} as MemoryItem), true, [], () => false), undo: async () => undefined };
    if (!text) return same;
    const section = inp.section ?? DEFAULT_SECTION;
    const cwd = inp.cwd ?? readMeta(key).cwd;
    const refs = cwd ? buildRefs(cwd, text, inp.refs ?? []) : [];
    const rid = inp.rid && resolvedRecord(inp.rid) ? inp.rid : undefined; // an unknown or unresolved record checks nothing
    const checked = inp.actor === "owner" || !!rid;
    const add: BrainOp = { op: "add", section, text, ...facts, ...(inp.pinned ? { pinned: true } : {}), ...(inp.by ? { by: inp.by } : {}), ...(refs.length ? { refs } : {}), ...(checked ? { ver: true, ...(rid ? { rid } : {}) } : {}) };
    const res = writeProject(key, [add], inp.actor, now);
    const fresh = (id: string) => Number(id.slice(1)) > view.seq;
    const item = [...res.rolled, ...res.view.sections[section]].filter((i) => fresh(i.id)).sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)))[0]!;
    return { ...result(toNote(key, section, item, {}), false, res.rolled, fresh), undo: () => withMemoryLock(() => writeProject(key, res.inverse, "owner", new Date().toISOString())) };
  });
}

/** Adds a note, or returns the near-duplicate already in that layer (`merged: true`). Nothing is refused for size. */
export async function addNote(inp: AddInput): Promise<AddResult> {
  const { undo: _, ...res } = await place(inp);
  return res;
}

/**
 * Changes the text of a note; a text another note already has archives this one and returns that one. A manager's global
 * edit replaces the note at once when `evidence` is the owner's own words, else it is a proposal.
 */
export async function editNote(scope: MemoryScope, id: string, text: string, actor: Actor, key?: string, now = new Date(), etag?: string, evidence?: string, via: ApprovalVia = "cli"): Promise<MemoryItem> {
  if (scope === "global") {
    if (actor !== "owner") return (await proposeOrActivate(text, { by: actor }, now.toISOString(), { replaces: id, ...(evidence ? { evidence } : {}) }, etag)).item;
    return (await mutateGlobal((b) => {
      const n = b.items[findIn(b.items, id)]!;
      const pieces = piecesOf(text, b.items.filter((i) => i.id !== id));
      if (pieces.length === 1 && pieces[0]!.dup && !n.pinned) {
        archiveGlobal(b, [id]);
        return pieces[0]!.dup;
      }
      // The editor becomes the author, so the owner sees who wrote the text that is injected now.
      Object.assign(n, { text: pieces[0]!.text, source: { ...n.source, by: actor, editedAt: now.toISOString() } });
      if (via !== "dashboard" && n.pinnedVia) n.pinnedVia = via; // new words he did not write there are no rule
      const more = pieces.slice(1).map((p) => p.text).join(" ");
      if (more) {
        const { made } = addTo(b, more, n.source, now.toISOString());
        for (const m of b.items) if (made.includes(m.id)) Object.assign(m, factsOf(n));
      }
      return n;
    }, etag)).result;
  }
  const k = needKey(key);
  return withMemoryLock(() => {
    const { section, item } = findProject(k, id);
    const { view, rolled } = writeProject(k, [{ op: "update", id, text }], actor, now.toISOString());
    const live = view.sections[section];
    const dup = () => piecesOf(text, live)[0]!.dup;
    return toNote(k, section, live.find((i) => i.id === id) ?? dup() ?? rolled.find((i) => i.id === id) ?? item, readUsage(k));
  });
}

/**
 * Removes a note and returns it (the dashboard's Undo re-adds it). With `replacedBy` the note is archived as replaced by
 * that note of the same layer instead (`bringBackNote` undoes it); an agent's replacement of a global note only returns
 * a proposal for the owner.
 */
export async function removeNote(scope: MemoryScope, id: string, actor: Actor, key?: string, now = new Date(), etag?: string, o: { replacedBy?: string } = {}): Promise<MemoryItem> {
  const { replacedBy } = o;
  if (scope === "global") {
    return (await mutateGlobal((b) => {
      if (replacedBy !== undefined) return replaceGlobal(b, id, replacedBy, actor, now.toISOString());
      const at = findIn(b.items, id);
      const n = b.items[at]!;
      if (actor !== "owner") throw ownerOnly(`remove a global note (${n.id}); propose a replacement with an edit instead`);
      return b.items.splice(at, 1)[0]!;
    }, etag)).result;
  }
  const k = needKey(key);
  return withMemoryLock(() => {
    const { section, item } = findProject(k, id);
    const op: BrainOp = replacedBy === undefined ? { op: "remove", id } : { op: "replace", id, by: replacedBy };
    const { rolled } = writeProject(k, [op], actor, now.toISOString());
    return toNote(k, section, (replacedBy !== undefined && rolled.find((i) => i.id === id)) || item, {});
  });
}

/** Brings a replaced note back: current again, with the `until` it had before. Owner only. */
export async function bringBackNote(scope: MemoryScope, id: string, actor: Actor, key?: string, now = new Date(), etag?: string): Promise<MemoryItem> {
  if (actor !== "owner") throw ownerOnly("bring a replaced note back");
  if (scope === "global") return (await mutateGlobal((b) => bringBackGlobal(b, id), etag)).result;
  const k = needKey(key);
  return withMemoryLock(() => {
    const history = readHistory(k, Infinity);
    const gone = archivedIn(history, readBrain(k)).find((i) => i.id === id && i.replacedBy);
    if (!gone) throw new CliError(`no replaced note ${id} in project ${k}`, 1, "not_found");
    // The replacing line's inverse holds the note exactly as it was.
    const exact = history.flatMap((l) => l.inverse ?? []).find((op) => op.op === "restore" && op.item.id === id && !!op.replacedBy);
    const { section, replacedBy: _, until: _replacedOn, ...item } = gone;
    writeProject(k, [exact ?? { op: "restore", section, item, index: Infinity }], actor, now.toISOString());
    return toNote(k, section, findProject(k, id).item, readUsage(k));
  });
}

/** Marks an open task done (project notes only); returns it. */
export async function doneNote(id: string, actor: Actor, key?: string, now = new Date()): Promise<MemoryItem> {
  const k = needKey(key);
  return withMemoryLock(() => {
    const { section, item } = findProject(k, id);
    writeProject(k, [{ op: "done", id }], actor, now.toISOString());
    return toNote(k, section, item, {});
  });
}

/**
 * Pins or unpins. The owner's pin on a global note is his approval of it, stored with where he made it (`via`): only the dashboard's
 * makes a rule (`isOwnerRule`). Project pins stay owner-only (applyOps rejects a manager's).
 */
export async function pinNote(scope: MemoryScope, id: string, pinned: boolean, actor: Actor, key?: string, now = new Date(), etag?: string, via: ApprovalVia = "cli"): Promise<MemoryItem> {
  if (scope === "global") {
    if (actor !== "owner") throw ownerOnly("pin or unpin a global note");
    return (await mutateGlobal((b) => {
      const n = b.items[findIn(b.items, id)]!;
      if (!pinned) {
        n.pinned = false;
        delete n.pinnedVia;
      } else if (!isOwnerRule(n)) {
        pinItem(n, via);
        approve(b, [id], via, now.toISOString());
      }
      return n;
    }, etag)).result;
  }
  const k = needKey(key);
  return withMemoryLock(() => {
    const { section } = findProject(k, id);
    writeProject(k, [{ op: "pin", id, pinned }], actor, now.toISOString());
    return toNote(k, section, findProject(k, id).item, readUsage(k));
  });
}

/**
 * Moves a note to the other layer: add to the target first, then remove from the source. A refused removal undoes the
 * add, what it rolled included. `etag` guards the global side.
 */
export async function moveNote(from: MemoryScope, id: string, actor: Actor, key: string | undefined, section?: BrainSectionId, etag?: string): Promise<MemoryItem> {
  const k = needKey(key);
  const gl = readGlobal().brain.items;
  const note = from === "global" ? gl[findIn(gl, id)]! : findProject(k, id).item;
  const to: MemoryScope = from === "global" ? "project" : "global";
  if (to === "global" && actor !== "owner") throw ownerOnly("move a note into the global profile");
  const pinned = to === "global" && actor === "owner" && !!note.pinned;
  const added = await place({ scope: to, text: note.text, actor, key: k, pinned, ...factsOf(note), ...(section ? { section } : {}), ...(to === "global" && etag ? { etag } : {}) });
  try {
    await removeNote(from, id, actor, k, undefined, from === "global" ? etag : undefined);
  } catch (err) {
    if (!added.merged) await added.undo();
    throw err;
  }
  return added.item;
}

/** The owner's decision on a pending proposal: promote makes it an approved global note (replacing the note it `replaces`), dismiss drops it. */
export async function decideCandidate(id: string, promote: boolean, now = new Date(), etag?: string, actor: Actor = "owner", via: ApprovalVia = "cli"): Promise<MemoryItem | null> {
  if (actor !== "owner") throw ownerOnly("approve or dismiss a global proposal");
  const at = now.toISOString();
  return (await mutateGlobal((b) => {
    const [c] = b.candidates.splice(findIn(b.candidates, id), 1);
    if (!promote) return null;
    const old = c!.replaces && b.items.some((i) => i.id === c!.replaces) ? archiveGlobal(b, [c!.replaces])[0] : undefined;
    // His yes passes a rule's pin on to the text that replaces it; it makes no rule of a note that was none.
    const placed = addTo(b, c!.text, c!.source, at, old?.pinned, true, old && isOwnerRule(old) ? via : "cli");
    approve(b, placed.approves, via, at);
    for (const m of b.items) if (placed.made.includes(m.id)) Object.assign(m, factsOf(c!));
    if (old) markReplaced(old, placed.item.id, at, placed.made, c);
    return placed.item;
  }, etag)).result;
}

/** The owner confirms a legacy global note (written before approval existed); it stops being "unverified". */
export async function confirmNote(id: string, actor: Actor, via: ApprovalVia = "cli", now = new Date(), etag?: string): Promise<MemoryItem> {
  if (actor !== "owner") throw ownerOnly("confirm a global note");
  return (await mutateGlobal((b) => confirm(b, id, via, now.toISOString()), etag)).result;
}
