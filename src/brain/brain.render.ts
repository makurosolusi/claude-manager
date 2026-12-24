// brain.md <-> Brain. Node-free. Item text never holds a newline or a comment marker (brain.ops sanitizes it),
// so one line per bullet with a trailing `<!-- ... -->` parses back exactly.
import { BRAIN_SECTIONS, BRAIN_TITLES, emptySections, isDay, isNoteFrom, type Brain, type BrainItem, type BrainItemSrc, type BrainSectionId } from "./brain.types.ts";

const HEADER_RE = /^<!-- claude-manager brain v1 seq:(\d+) -->$/;
const BULLET_RE = /^- (.*?)(?: <!-- (.*?) -->)?$/;
const SRCS: readonly BrainItemSrc[] = ["owner", "model", "update"];
const BY_TITLE = new Map(BRAIN_SECTIONS.map((s) => [BRAIN_TITLES[s], s] as const));

function meta(item: BrainItem): string {
  const parts = [`id:${item.id}`, `src:${item.src}`, `at:${item.at}`];
  if (item.session) parts.push(`ses:${item.session}`);
  if (item.pinned) parts.push("pin");
  if (item.by) parts.push(`by:${item.by}`);
  if (item.ver) parts.push("ver:y");
  if (item.cont) parts.push(`cont:${item.cont}`);
  if (item.since) parts.push(`since:${item.since}`);
  if (item.until) parts.push(`until:${item.until}`);
  if (item.from) parts.push(`from:${item.from}`);
  for (const r of item.refs ?? []) parts.push(`ref:${r.p}@${r.h}`);
  return parts.join(" ");
}

/** Renders the brain as markdown: a seq header, then every section (empty ones too) with commented bullets. */
export function renderBrain(brain: Brain): string {
  const out = [`<!-- claude-manager brain v1 seq:${brain.seq} -->`, "# Project brain", ""];
  for (const s of BRAIN_SECTIONS) {
    out.push(`## ${BRAIN_TITLES[s]}`, "");
    for (const item of brain.sections[s]) out.push(`- ${item.text} <!-- ${meta(item)} -->`);
    if (brain.sections[s].length) out.push("");
  }
  return `${out.join("\n").trimEnd()}\n`;
}

function parseMeta(raw: string | undefined): Partial<BrainItem> {
  const m: Partial<BrainItem> = {};
  for (const tok of (raw ?? "").split(" ")) {
    if (tok === "pin") m.pinned = true;
    else if (tok.startsWith("id:")) m.id = tok.slice(3);
    else if (tok.startsWith("src:") && SRCS.includes(tok.slice(4) as BrainItemSrc)) m.src = tok.slice(4) as BrainItemSrc;
    else if (tok.startsWith("at:")) m.at = tok.slice(3);
    else if (tok.startsWith("ses:")) m.session = tok.slice(4);
    else if (tok.startsWith("by:")) m.by = tok.slice(3);
    else if (tok === "ver:y") m.ver = true;
    else if (/^cont:b\d+$/.test(tok)) m.cont = tok.slice(5);
    else if (tok.startsWith("since:") && isDay(tok.slice(6))) m.since = tok.slice(6);
    else if (tok.startsWith("until:") && isDay(tok.slice(6))) m.until = tok.slice(6);
    else if (tok.startsWith("from:") && isNoteFrom(tok.slice(5))) m.from = tok.slice(5);
    else if (tok.startsWith("ref:") && tok.lastIndexOf("@") > 4) m.refs = [...(m.refs ?? []), { p: tok.slice(4, tok.lastIndexOf("@")), h: tok.slice(tok.lastIndexOf("@") + 1) }];
  }
  return m;
}

/**
 * Parses brain.md. Lossless for `renderBrain` output. A hand-added bullet without an id gets a fresh one (src owner),
 * unknown headings and other lines are ignored, and a duplicate id keeps the first copy.
 */
export function parseBrain(text: string): Brain {
  const sections = emptySections();
  let seq = 0;
  let current: BrainSectionId | null = null;
  const pending: BrainItem[] = [];
  const seen = new Set<string>();
  for (const line of text.split("\n")) {
    const header = HEADER_RE.exec(line);
    if (header) {
      seq = Number(header[1]);
      continue;
    }
    if (line.startsWith("## ")) {
      current = BY_TITLE.get(line.slice(3).trim()) ?? null;
      continue;
    }
    const bullet = current ? BULLET_RE.exec(line) : null;
    if (!bullet || !current) continue;
    const m = parseMeta(bullet[2]);
    const text = (bullet[1] ?? "").trim();
    if (!text || (m.id && seen.has(m.id))) continue;
    const item: BrainItem = { id: m.id ?? "", text, src: m.src ?? "owner", at: m.at ?? "" };
    if (m.session) item.session = m.session;
    if (m.pinned) item.pinned = true;
    if (m.by) item.by = m.by;
    if (m.ver) item.ver = true;
    if (m.cont) item.cont = m.cont;
    if (m.since) item.since = m.since;
    if (m.until) item.until = m.until;
    if (m.from) item.from = m.from;
    if (m.refs) item.refs = m.refs;
    if (item.id) seen.add(item.id);
    else pending.push(item);
    sections[current].push(item);
  }
  for (const s of seen) {
    const n = /^b(\d+)$/.exec(s);
    if (n) seq = Math.max(seq, Number(n[1]));
  }
  for (const item of pending) item.id = `b${++seq}`;
  return { seq, sections };
}
