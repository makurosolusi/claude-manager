// Applies brain ops with the §7.4 rules. Pure and node-free.
import { fitNote, LIVE_PIECES_MAX, nextToRoll } from "./brain.fit.ts";
import { renderBrain } from "./brain.render.ts";
import { checkText } from "./brain.text.ts";
import {
  BRAIN_CAPS,
  BRAIN_SECTIONS,
  BRAIN_TITLES,
  emptySections,
  isDay,
  isNoteFrom,
  isValid,
  sectionCap,
  type ApplyOpsOptions,
  type ApplyOpsResult,
  type ArchivedItem,
  type Brain,
  type BrainItem,
  type BrainOp,
  type BrainOpRejection,
  type BrainSectionId,
} from "./brain.types.ts";

export { checkText, looksSecret, sanitizeText, SECRET_TEXT_PATTERNS } from "./brain.text.ts";

const SRCS = ["owner", "model", "update"];
/** Why an item's id/src/at/session can't be rendered into its comment; null when fine. */
const badMeta = (i: BrainItem): string | null =>
  !/^b\d+$/.test(String(i.id)) ? "bad id"
  : !SRCS.includes(i.src) ? "bad src"
  : typeof i.at !== "string" || /\s/.test(i.at) ? "bad at"
  : i.session !== undefined && !/^[A-Za-z0-9_-]{1,8}$/.test(i.session) ? "bad session"
  : i.by !== undefined && !BY_RE.test(i.by) ? "bad by"
  : badRefs(i.refs) ? "bad refs"
  : i.cont !== undefined && !/^b\d+$/.test(String(i.cont)) ? "bad cont"
  : badFacts(i);
const badFacts = (i: Pick<BrainItem, "since" | "until" | "from">): string | null =>
  i.since !== undefined && !isDay(i.since) ? "bad since"
  : i.until !== undefined && !isDay(i.until) ? "bad until"
  : i.from !== undefined && !isNoteFrom(i.from) ? "bad from"
  : null;
/** Role/model tags and ref paths must survive the one-line comment: no spaces, `@` or comment markers. */
export const BY_RE = /^[A-Za-z0-9:_.-]{1,40}$/;
export const REF_PATH_RE = /^[^\s<>@]{1,200}$/;
export const REF_HASH_RE = /^[0-9a-f]{0,12}$/;
export const RID_OK = /^r-[0-9a-z]{8}$/;
export const MAX_REFS = 5;
const badRefs = (refs: BrainItem["refs"]) => refs !== undefined && (!Array.isArray(refs) || refs.length > MAX_REFS || refs.some((r) => !r || !REF_PATH_RE.test(r.p) || !REF_HASH_RE.test(r.h)));
const safeSession = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 8);
const bytes = (s: string) => new TextEncoder().encode(s).length;
const isSection = (s: unknown): s is BrainSectionId => BRAIN_SECTIONS.includes(s as BrainSectionId);
const clone = (b: Brain): Brain => ({
  seq: b.seq,
  sections: Object.fromEntries(BRAIN_SECTIONS.map((s) => [s, b.sections[s].map((i) => ({ ...i }))])) as Brain["sections"],
});

function find(brain: Brain, id: string): { section: BrainSectionId; index: number; item: BrainItem } | null {
  for (const section of BRAIN_SECTIONS) {
    const index = brain.sections[section].findIndex((i) => i.id === id);
    if (index >= 0) return { section, index, item: brain.sections[section][index]! };
  }
  return null;
}

const restoreOf = (section: BrainSectionId, item: BrainItem, index: number) => ({ op: "restore" as const, section, item: { ...item }, index });

const factsOf = ({ since, until, from }: Pick<BrainItem, "since" | "until" | "from">) =>
  ({ ...(since !== undefined ? { since } : {}), ...(until !== undefined ? { until } : {}), ...(from !== undefined ? { from } : {}) });

/** One applyOps call: what it touched (`fresh`), what it rolled, and the ids its ops name (never merge targets). */
interface Run {
  opts: ApplyOpsOptions;
  fresh: Set<string>;
  named: Set<unknown>;
  /** Notes the owner wrote, when someone else is writing (or their note is being restored): never rolled. */
  owned: Set<string>;
  rolled: ArchivedItem[];
}

/** Archives the note at `index`; returns the op that puts it back. */
function roll(b: Brain, section: BrainSectionId, index: number, run: Run): BrainOp {
  const [gone] = b.sections[section].splice(index, 1);
  run.rolled.push({ ...gone!, section });
  return restoreOf(section, gone!, index);
}

/** Adds note pieces to a section (a repeat of a note there is merged into it); returns the inverse ops. */
function addPieces(b: Brain, section: BrainSectionId, texts: string[], base: Omit<BrainItem, "id" | "text">, run: Run, firstId?: string): BrainOp[] {
  const list = b.sections[section];
  let first = firstId; // an update passes the id of the item that keeps the note's first piece
  return texts.reduce<BrainOp[]>((inverse, text, i) => {
    // Pieces after the first are continuations of one note: the marker keeps them from becoming task cards of their own.
    const item: BrainItem = { id: `b${++b.seq}`, text, ...base, ...(first ? { cont: first } : {}) };
    first ??= item.id;
    run.fresh.add(item.id);
    list.push(item);
    const back = i < LIVE_PIECES_MAX ? [] : [roll(b, section, list.length - 1, run)];
    return [...back, { op: "remove", id: item.id }, ...inverse];
  }, []);
}

/** Applies one op to `b` in place, caps aside; returns its inverse ops (in undo order) or a rejection reason. */
function applyOne(b: Brain, op: BrainOp, run: Run): BrainOp[] | string {
  const { opts } = run;
  const owner = opts.source === "owner";
  const session = safeSession(opts.session ?? "");
  const stamp = { src: opts.source, at: opts.now.replace(/\s/g, ""), ...(session ? { session } : {}) };
  if (op.op === "add") {
    if (!isSection(op.section)) return "unknown section";
    if (op.pinned && !owner) return "pin is owner-only";
    const fit = fitNote(op.why ? `${op.text}: why ${op.why}` : op.text, b.sections[op.section].filter((i) => !run.named.has(i.id)));
    if ("reason" in fit) return fit.reason;
    const texts = fit.pieces.filter((p) => !p.dup).map((p) => p.text);
    if (badRefs(op.refs) || (op.by !== undefined && !BY_RE.test(op.by))) return "bad by or refs";
    const bad = badFacts(op);
    if (bad) return bad;
    const ver = op.ver && (owner || RID_OK.test(op.rid ?? ""));
    const extra = { ...factsOf(op), ...(op.by ? { by: op.by } : {}), ...(ver ? { ver: true } : {}), ...(op.refs?.length ? { refs: op.refs.map((r) => ({ ...r })) } : {}) };
    return addPieces(b, op.section, texts, { ...stamp, ...extra, ...(op.pinned ? { pinned: true } : {}) }, run);
  }
  if (op.op === "restore") {
    if (!owner) return "restore is owner-only";
    if (!isSection(op.section) || !op.item || badMeta(op.item)) return "invalid restore";
    const checked = checkText(op.item.text);
    if ("reason" in checked) return checked.reason;
    const prev = find(b, op.item.id);
    const gone: BrainOp = op.replacedBy ? { op: "replace", id: op.item.id, by: op.replacedBy } : { op: "remove", id: op.item.id };
    const inverse: BrainOp[] = prev ? [restoreOf(prev.section, prev.item, prev.index)] : [gone];
    if (prev) b.sections[prev.section].splice(prev.index, 1);
    const list = b.sections[op.section];
    const item: BrainItem & { replacedBy?: string } = { ...op.item, text: checked.text };
    // A note brought back from its replaced archive copy holds again: that copy's `until` is the day it was replaced.
    if (item.replacedBy) delete item.until;
    delete item.replacedBy;
    list.splice(Math.max(0, Math.min(op.index, list.length)), 0, item);
    b.seq = Math.max(b.seq, Number(op.item.id.slice(1)));
    run.fresh.add(op.item.id);
    return inverse;
  }
  const hit = find(b, op.id);
  if (!hit) return "no item with that id";
  if (op.section !== undefined && op.section !== hit.section) return `item is not in ${String(op.section)}`;
  const before = restoreOf(hit.section, hit.item, hit.index);
  if (op.op === "pin") {
    if (!owner) return "pin is owner-only";
    if (op.pinned) hit.item.pinned = true;
    else delete hit.item.pinned;
    run.fresh.add(op.id);
    return [before];
  }
  if (op.op === "replace") {
    const today = opts.now.slice(0, 10);
    const by = find(b, op.by);
    if (op.by === op.id) return "a note cannot replace itself";
    if (!by || !isValid(by.item, today)) return "the replacing note must be a current note of this project";
    if (!owner && (hit.item.pinned || hit.item.src === "owner")) return "this note is pinned or the owner wrote it, so ask the owner to replace it";
    if (!owner && hit.section === "decisions" && by.section !== "decisions") return "only another decision can replace a decision, so add one or ask the owner";
    b.sections[hit.section].splice(hit.index, 1);
    run.rolled.push({ ...hit.item, section: hit.section, until: today, replacedBy: op.by });
    return [{ ...before, replacedBy: op.by }];
  }
  if (!owner && hit.item.pinned) return "item is pinned";
  if (!owner && hit.section === "decisions") return "decisions are append-only";
  if (!owner && hit.item.src === "owner" && op.op !== "done") return "only the owner can change a note the owner wrote";
  if (op.op === "update") {
    const fit = fitNote(op.text, b.sections[hit.section].filter((i) => !run.named.has(i.id)));
    if ("reason" in fit) return fit.reason;
    if (fit.pieces.length === 1 && fit.pieces[0]!.dup && !hit.item.pinned) return [roll(b, hit.section, hit.index, run)]; // says what another note says
    const [first, ...more] = fit.pieces.map((p) => p.text);
    delete hit.item.session;
    if (!owner) delete hit.item.ver; // new text, not the checked one
    Object.assign(hit.item, { text: first, ...stamp });
    run.fresh.add(op.id);
    return [...addPieces(b, hit.section, more, { ...stamp, ...factsOf(hit.item) }, run, hit.item.id), before];
  }
  if (op.op === "done" && hit.section !== "tasks") return "done applies to tasks only";
  if (op.op !== "done" && op.op !== "remove") return "unknown op";
  b.sections[hit.section].splice(hit.index, 1);
  return [before];
}

/** Rolls notes to the archive until every section and the file fit; returns the ops that put them back. */
function settle(b: Brain, run: Run): BrainOp[] {
  const back: BrainOp[] = [];
  for (;;) {
    const pick = (from: readonly BrainSectionId[]) =>
      nextToRoll(from.flatMap((section) => b.sections[section].map((i) => ({ ...i, section }))), run.fresh, (i) => run.owned.has(i.id));
    const full = BRAIN_SECTIONS.filter((s) => b.sections[s].length > sectionCap(s));
    const victim = full.map((s) => pick([s])).find(Boolean) ?? (bytes(renderBrain(b)) > BRAIN_CAPS.fileBytes ? pick(BRAIN_SECTIONS) : undefined);
    if (!victim) return back; // it fits, or it was over before (hand-edited) and is no worse now
    back.unshift(roll(b, victim.section, b.sections[victim.section].findIndex((i) => i.id === victim.id), run));
  }
}

/**
 * Applies `ops` in order; each is accepted or rejected on its own. Owners may change pins and decisions; models
 * (`model`, `update`) may not, and never change or roll a note the owner wrote (a task they may mark done). No op is refused for size or number: long
 * notes are split, repeats merge, and once all ops are in, `settle` archives notes until the caps hold. Settling last
 * lets an undo put everything back before anything rolls.
 */
export function applyOps(brain: Brain, ops: BrainOp[], opts: ApplyOpsOptions): ApplyOpsResult {
  let b = clone(brain);
  const applied: BrainOp[] = [];
  const rejected: BrainOpRejection[] = [];
  const inverse: BrainOp[] = [];
  const list = Array.isArray(ops) ? ops : [];
  // A note this call changes or removes must not swallow one it adds.
  const run: Run = { opts, fresh: new Set(), named: new Set(list.map((o) => (o as { id?: unknown } | null)?.id)), owned: new Set(), rolled: [] };
  const back = list.flatMap((o) => (o?.op === "restore" ? [o.item] : []));
  if (opts.source !== "owner" || (back.length && back.every((i) => i?.src !== "owner"))) {
    for (const s of BRAIN_SECTIONS) for (const i of b.sections[s]) if (i.src === "owner") run.owned.add(i.id);
  }
  list.forEach((op) => {
    const next = clone(b);
    const result = op && typeof op === "object" ? applyOne(next, op, run) : "invalid op";
    if (typeof result === "string") return rejected.push({ op, reason: result });
    b = next;
    applied.push(op);
    inverse.unshift(...result);
  });
  if (applied.length) inverse.unshift(...settle(b, run));
  return { brain: b, applied, rejected, inverse, rolled: run.rolled };
}

/** What sat in the archive after `lines` (newest first): rolled notes no newer line touched and that are not live. */
export function archivedIn(lines: readonly { ops: BrainOp[]; rolled?: (BrainItem & { section?: BrainSectionId })[] }[], brain: Brain): ArchivedItem[] {
  const seen = new Set(BRAIN_SECTIONS.flatMap((s) => brain.sections[s].map((i) => i.id)));
  const out: ArchivedItem[] = [];
  for (const l of lines) {
    for (const i of l.rolled ?? []) {
      if (!seen.has(i.id)) out.push({ ...i, section: i.section ?? "decisions" }); // lines from before 3.0 rolled decisions only
      seen.add(i.id);
    }
    for (const op of l.ops ?? []) {
      if (op.op === "restore") seen.add(op.item.id);
      else if (op.op !== "add") seen.add(op.id);
    }
  }
  return out;
}

/** Cap and text problems of a whole brain; a size no bigger than `base`'s (hand-edited over a cap) is none. */
export function brainProblems(brain: Brain, base: Brain = { seq: 0, sections: emptySections() }): string[] {
  const out: string[] = [];
  const ids = new Set<string>();
  for (const s of BRAIN_SECTIONS) {
    const items = brain.sections?.[s];
    if (!Array.isArray(items)) {
      out.push(`${BRAIN_TITLES[s]} is missing`);
      continue;
    }
    if (items.length > Math.max(sectionCap(s), base.sections[s].length)) out.push(`${BRAIN_TITLES[s]} has ${items.length} items (max ${sectionCap(s)})`);
    for (const item of items) {
      const bad = item ? badMeta(item) : "missing item";
      if (bad || ids.has(item.id)) out.push(`${BRAIN_TITLES[s]} ${item?.id}: ${bad ?? "duplicate id"}`);
      else ids.add(item.id);
      const checked = checkText(item?.text);
      if ("reason" in checked) out.push(`${BRAIN_TITLES[s]} ${item?.id}: ${checked.reason}`);
      else if (checked.text !== item.text) out.push(`${BRAIN_TITLES[s]} ${item.id}: text has line breaks, comment markers or extra spaces`);
    }
  }
  if (!out.length && bytes(renderBrain(brain)) > Math.max(BRAIN_CAPS.fileBytes, bytes(renderBrain({ ...base, seq: brain.seq })))) out.push(`brain is over ${BRAIN_CAPS.fileBytes} bytes`);
  return out;
}
