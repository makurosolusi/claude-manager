// Research and plan documents: parse, patch and templates. Pure and node-free. A file starts with `key: value` lines between `---`
// markers (no YAML dependency), then an H1 title; a plan lists `- [ ] text (T-n)` lines under `## Steps`.
import type { TaskStatus } from "./tasks.types.ts";

export type DocKind = "research" | "plan";

/** One `- [ ] text (T-n)` line. `line` is its index in the file; `key` is stable while the text is. */
export interface ChecklistItem {
  line: number;
  checked: boolean;
  text: string;
  /** The `(T-n)` number written back by the host, or null. */
  taskNo: number | null;
  key: string;
}

export interface ParsedDoc {
  header: Record<string, string>;
  title: string;
  /** The checklist lines of the `## Steps` section. */
  steps: ChecklistItem[];
}

const ITEM_RE = /^(\s*[-*] \[)([ xX])(\] )(.*?)(?: \(T-(\d+)\))?\s*$/;
const HEADER_KEY_RE = /^([a-z][a-z0-9_-]*):[ \t]*(.*)$/;
const STEPS_HEADING = /^##\s+Steps\s*$/i;

/** Lowercase letters and digits joined by "-", at most 40 characters; "" when the text has none. */
export const slugOf = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "");

/** Index of the line that closes the header block (the second `---`), or -1 when the file has no header. */
function headerEnd(lines: string[]): number {
  if (lines[0]?.trim() !== "---") return -1;
  return lines.findIndex((l, i) => i > 0 && l.trim() === "---");
}

/** The checklist items of `lines[from, to)`; repeated texts get a `-2`, `-3` suffix so every key is unique. */
export function parseChecklist(lines: string[], from = 0, to = lines.length): ChecklistItem[] {
  const out: ChecklistItem[] = [];
  const seen = new Map<string, number>();
  for (let i = from; i < to; i++) {
    const m = ITEM_RE.exec(lines[i]!);
    if (!m || !m[4]!.trim()) continue;
    const text = m[4]!.trim();
    const base = slugOf(text) || "step";
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    out.push({ line: i, checked: m[2] !== " ", text, taskNo: m[5] ? Number(m[5]) : null, key: n === 1 ? base : `${base}-${n}` });
  }
  return out;
}

/** Header keys, the H1 title and the steps of a document. A file without a header parses with an empty header. */
export function parseDoc(text: string): ParsedDoc {
  const lines = text.split("\n");
  const end = headerEnd(lines);
  const header: Record<string, string> = {};
  for (let i = 1; i < end; i++) {
    const m = HEADER_KEY_RE.exec(lines[i]!);
    if (m) header[m[1]!] = m[2]!.trim();
  }
  const title = lines.slice(end + 1).find((l) => l.startsWith("# "))?.slice(2).trim() ?? "";
  const from = lines.findIndex((l, i) => i > end && STEPS_HEADING.test(l));
  let to = lines.length;
  if (from >= 0) for (let i = from + 1; i < lines.length; i++) if (/^#{1,2}\s/.test(lines[i]!)) { to = i; break; }
  return { header, title, steps: from < 0 ? [] : parseChecklist(lines, from + 1, to) };
}

/** What a step line should become: a `(T-n)` suffix, and/or its box ticked or cleared. */
export interface LinePatch {
  line: number;
  taskNo?: number;
  checked?: boolean;
}

/** `text` with each patched checklist line changed; a line that no longer is a checklist item is left alone. */
export function patchChecklist(text: string, patches: readonly LinePatch[]): string {
  const lines = text.split("\n");
  for (const p of patches) {
    const m = ITEM_RE.exec(lines[p.line] ?? "");
    if (!m) continue;
    const box = p.checked === undefined ? m[2]! : p.checked ? "x" : " ";
    const no = p.taskNo ?? (m[5] ? Number(m[5]) : null);
    lines[p.line] = `${m[1]}${box}${m[3]}${m[4]}${no === null ? "" : ` (T-${no})`}`;
  }
  return lines.join("\n");
}

/** `text` with header key `key` set to `value` (added when missing; a header block is created when the file has none). */
export function setHeaderKey(text: string, key: string, value: string): string {
  const lines = text.split("\n");
  const end = headerEnd(lines);
  const line = `${key}: ${value.replace(/[\r\n]+/g, " ").trim()}`;
  if (end < 0) return `---\n${line}\n---\n${text}`;
  const at = lines.findIndex((l, i) => i > 0 && i < end && l.startsWith(`${key}:`));
  if (at >= 0) lines[at] = line;
  else lines.splice(end, 0, line);
  return lines.join("\n");
}

/** The task number of a header `task: T-12` (or `12`), as a list; empty when there is none. */
export function taskNoOfHeader(value: string | undefined): number[] {
  const m = /^(?:T-)?(\d+)$/i.exec(value ?? "");
  return m ? [Number(m[1])] : [];
}

/** The task numbers at the end of a file name (`x-t12-t15.md`), left to right; a number in the middle does not count. */
export const taskNosInName = (path: string): number[] => (/(?:-t\d+)+\.md$/.exec(path)?.[0].match(/\d+/g) ?? []).map(Number);

/** Every `T-12` in a document's title, left to right; whole words only, so not `XT-12`, `T-12abc` or `#12`. */
export const taskNosInTitle = (title: string): number[] => [...title.matchAll(/(?<![\w-])T-(\d+)\b/g)].map((m) => Number(m[1]));

/** The board status of a document's header `status:`; null for an unknown word (the card keeps its status). */
export function docStatus(kind: DocKind, status: string | undefined): TaskStatus | null {
  const s = (status ?? "").toLowerCase();
  if (kind === "research") return s === "" || s === "open" ? "todo" : s === "promoted" ? "done" : s === "closed" ? "cancelled" : null;
  return s === "" || s === "draft" ? "backlog" : s === "active" ? "todo" : s === "done" ? "done" : s === "dropped" ? "cancelled" : null;
}

/** A new document from its template. `fromResearch` is the repo-relative research path a plan comes from. */
export function docTemplate(kind: DocKind, title: string, fromResearch?: string): string {
  if (kind === "research") {
    return `---\nkind: research\nstatus: open\n---\n# ${title}\n\n## Question\n\n## Findings\n\n## Sources\n\n## Conclusion\n`;
  }
  const research = fromResearch ? `research: ${fromResearch}\n` : "";
  return `---\nkind: plan\nstatus: draft\n${research}---\n# ${title}\n\n## Steps\n`;
}
