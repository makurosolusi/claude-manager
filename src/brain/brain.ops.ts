// Applies brain ops with the §7.4 rules. Pure and node-free.
import { renderBrain } from "./brain.render.ts";
import {
  BRAIN_CAPS,
  BRAIN_SECTIONS,
  BRAIN_TITLES,
  sectionCap,
  type ApplyOpsOptions,
  type ApplyOpsResult,
  type Brain,
  type BrainItem,
  type BrainOp,
  type BrainOpRejection,
  type BrainSectionId,
} from "./brain.types.ts";

/** Text that looks like a credential; such text never enters the brain. */
export const SECRET_TEXT_PATTERNS: readonly RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{20,}/, // OpenAI / Anthropic style keys
  /\bAKIA[0-9A-Z]{16}\b/, // AWS access key id
  /\bgh[pousr]_[A-Za-z0-9]{30,}/, // GitHub tokens
  /\bgithub_pat_[A-Za-z0-9_]{20,}/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/, // Slack
  /\bAIza[0-9A-Za-z_-]{35}/, // Google API key
  /\bBearer\s+[A-Za-z0-9._~+/-]{16,}/i, // Authorization header value
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./, // JWT
  /\b(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key)\s*[:=]\s*\S{6,}/i,
  /[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s@]+@/i, // credentials in a URL
];

export const looksSecret = (text: string) => SECRET_TEXT_PATTERNS.some((re) => re.test(text));

/** One line, no comment markers, single spaces, trimmed. `\s` also covers U+2028/U+2029. */
export function sanitizeText(text: string): string {
  let t = String(text).replace(/\s+/g, " ");
  while (/<!--|-->/.test(t)) t = t.replace(/<!--|-->/g, "");
  return t.replace(/\s+/g, " ").trim();
}

/** Sanitized text, or the reason it can't be used. */
export function checkText(text: string): { text: string } | { reason: string } {
  if (typeof text !== "string") return { reason: "text must be a string" };
  const t = sanitizeText(text);
  if (!t) return { reason: "text is empty" };
  if (t.length > BRAIN_CAPS.itemChars) return { reason: `text is over ${BRAIN_CAPS.itemChars} characters` };
  if (looksSecret(t)) return { reason: "text looks like a secret" };
  return { text: t };
}

const SRCS = ["owner", "model", "update"];
/** Why an item's id/src/at/session can't be rendered into its comment; null when fine. */
const badMeta = (i: BrainItem): string | null =>
  !/^b\d+$/.test(String(i.id)) ? "bad id"
  : !SRCS.includes(i.src) ? "bad src"
  : typeof i.at !== "string" || /\s/.test(i.at) ? "bad at"
  : i.session !== undefined && !/^[A-Za-z0-9_-]{1,8}$/.test(i.session) ? "bad session"
  : null;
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

const restoreOf = (section: BrainSectionId, item: BrainItem, index: number): BrainOp => ({ op: "restore", section, item: { ...item }, index });

/** Applies one op to `b` in place; returns its inverse ops (in undo order) or a rejection reason. */
function applyOne(b: Brain, op: BrainOp, opts: ApplyOpsOptions, rolled: BrainItem[]): BrainOp[] | string {
  const owner = opts.source === "owner";
  const stamp = (item: BrainItem) => {
    item.src = opts.source;
    item.at = opts.now.replace(/\s/g, "");
    const session = safeSession(opts.session ?? "");
    if (session) item.session = session;
    else delete item.session;
  };
  if (op.op === "add") {
    if (!isSection(op.section)) return "unknown section";
    const checked = checkText(op.why ? `${op.text}: why ${op.why}` : op.text);
    if ("reason" in checked) return checked.reason;
    const list = b.sections[op.section];
    let undoRoll: BrainOp | null = null;
    if (list.length >= sectionCap(op.section)) {
      if (op.section !== "decisions") return `${BRAIN_TITLES[op.section]} is full (${sectionCap(op.section)} items)`;
      const oldest = list.findIndex((i) => !i.pinned);
      if (oldest < 0) return "Decisions is full and every decision is pinned";
      const [gone] = list.splice(oldest, 1);
      rolled.push(gone!);
      undoRoll = restoreOf("decisions", gone!, oldest);
    }
    const item: BrainItem = { id: `b${++b.seq}`, text: checked.text, src: opts.source, at: opts.now };
    stamp(item);
    list.push(item);
    return undoRoll ? [{ op: "remove", id: item.id }, undoRoll] : [{ op: "remove", id: item.id }];
  }
  if (op.op === "restore") {
    if (!owner) return "restore is owner-only";
    if (!isSection(op.section) || !op.item || badMeta(op.item)) return "invalid restore";
    const checked = checkText(op.item.text);
    if ("reason" in checked) return checked.reason;
    const prev = find(b, op.item.id);
    const inverse: BrainOp[] = prev ? [restoreOf(prev.section, prev.item, prev.index)] : [{ op: "remove", id: op.item.id }];
    if (prev) b.sections[prev.section].splice(prev.index, 1);
    const list = b.sections[op.section];
    list.splice(Math.max(0, Math.min(op.index, list.length)), 0, { ...op.item, text: checked.text });
    b.seq = Math.max(b.seq, Number(op.item.id.slice(1)));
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
    return [before];
  }
  if (!owner && hit.item.pinned) return "item is pinned";
  if (!owner && hit.section === "decisions") return "decisions are append-only";
  if (op.op === "update") {
    const checked = checkText(op.text);
    if ("reason" in checked) return checked.reason;
    hit.item.text = checked.text;
    stamp(hit.item);
    return [before];
  }
  if (op.op === "done" && hit.section !== "tasks") return "done applies to tasks only";
  if (op.op !== "done" && op.op !== "remove") return "unknown op";
  b.sections[hit.section].splice(hit.index, 1);
  return [before];
}

/**
 * Applies `ops` in order; each is accepted or rejected on its own. Owners may change pins and decisions and send any
 * number of ops; models (`model`, `update`) may not and are held to 20 ops per call. Text, count and file caps
 * apply to everyone; `restore` (owner-only, used by undo) skips the count caps so an undo always fits.
 */
export function applyOps(brain: Brain, ops: BrainOp[], opts: ApplyOpsOptions): ApplyOpsResult {
  let b = clone(brain);
  const applied: BrainOp[] = [];
  const rejected: BrainOpRejection[] = [];
  const inverse: BrainOp[] = [];
  const rolled: BrainItem[] = [];
  const list = Array.isArray(ops) ? ops : [];
  const limit = opts.source === "owner" ? list.length : BRAIN_CAPS.opsPerCall;
  list.forEach((op, i) => {
    if (i >= limit) return rejected.push({ op, reason: `over ${BRAIN_CAPS.opsPerCall} ops in one call` });
    const next = clone(b);
    const roll: BrainItem[] = [];
    const result = op && typeof op === "object" ? applyOne(next, op, opts, roll) : "invalid op";
    if (typeof result === "string") return rejected.push({ op, reason: result });
    if (bytes(renderBrain(next)) > BRAIN_CAPS.fileBytes) return rejected.push({ op, reason: `brain would exceed ${BRAIN_CAPS.fileBytes} bytes` });
    b = next;
    applied.push(op);
    inverse.unshift(...result);
    rolled.push(...roll);
  });
  return { brain: b, applied, rejected, inverse, rolled };
}

/** Cap and text problems of a whole brain (for an owner's full-section write); empty when it is fine. */
export function brainProblems(brain: Brain): string[] {
  const out: string[] = [];
  const ids = new Set<string>();
  for (const s of BRAIN_SECTIONS) {
    const items = brain.sections?.[s];
    if (!Array.isArray(items)) {
      out.push(`${BRAIN_TITLES[s]} is missing`);
      continue;
    }
    if (items.length > sectionCap(s)) out.push(`${BRAIN_TITLES[s]} has ${items.length} items (max ${sectionCap(s)})`);
    for (const item of items) {
      const bad = item ? badMeta(item) : "missing item";
      if (bad || ids.has(item.id)) out.push(`${BRAIN_TITLES[s]} ${item?.id}: ${bad ?? "duplicate id"}`);
      else ids.add(item.id);
      const checked = checkText(item?.text);
      if ("reason" in checked) out.push(`${BRAIN_TITLES[s]} ${item?.id}: ${checked.reason}`);
      else if (checked.text !== item.text) out.push(`${BRAIN_TITLES[s]} ${item.id}: text has line breaks, comment markers or extra spaces`);
    }
  }
  if (!out.length && bytes(renderBrain(brain)) > BRAIN_CAPS.fileBytes) out.push(`brain is over ${BRAIN_CAPS.fileBytes} bytes`);
  return out;
}
