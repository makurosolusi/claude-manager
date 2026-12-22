import type { DriveCell } from "../../host/drive.types.ts";
import { isPrivate, nameOf } from "./drive.target.ts";

// T-857: precise pointing. `text` paints a substring of the target with the CSS Custom Highlight API (no DOM change); `cell`
// finds a table cell by its row label and column header. The finders walk `children` only, so tests run them on fake elements.

/** The name of the CSS highlight the manager's text pointer paints. */
export const DRIVE_HIGHLIGHT = "cm-drive";

type Node0 = Pick<Element, "tagName" | "getAttribute" | "textContent"> & { children: ArrayLike<Node0>; parentElement: Node0 | null };
export type TextSpan = { start: { part: number; offset: number }; end: { part: number; offset: number } };

const squash = (s: string | null | undefined): string => (s ?? "").replace(/\s+/g, " ").trim().toLowerCase();

/** Where `needle` sits across consecutive text parts (the target's text nodes), case-insensitively; null when absent. */
export function textSpan(parts: readonly string[], needle: string): TextSpan | null {
  const want = needle.toLowerCase();
  if (!want) return null;
  const at = parts.join("").toLowerCase().indexOf(want);
  if (at < 0) return null;
  const locate = (pos: number, end: boolean) => {
    let base = 0;
    for (let part = 0; part < parts.length; part++) {
      const len = parts[part]!.length;
      // The end of the match belongs to the part it ends in, not the start of the next one.
      if (pos < base + len || (end && pos === base + len)) return { part, offset: pos - base };
      base += len;
    }
    return { part: parts.length - 1, offset: parts.at(-1)!.length };
  };
  return { start: locate(at, false), end: locate(at + want.length, true) };
}

const kids = (el: Node0): Node0[] => Array.from(el.children);
const TABLE_ROLES = new Set(["table", "grid", "treegrid"]);
const isTable = (el: Node0): boolean => el.tagName === "TABLE" || TABLE_ROLES.has(el.getAttribute("role") ?? "");
const isRow = (el: Node0): boolean => el.tagName === "TR" || el.getAttribute("role") === "row";
const CELL_ROLES = new Set(["cell", "gridcell", "columnheader", "rowheader"]);
const isCell = (el: Node0): boolean => el.tagName === "TD" || el.tagName === "TH" || CELL_ROLES.has(el.getAttribute("role") ?? "");
const isHeader = (el: Node0): boolean => el.tagName === "TH" || el.getAttribute("role") === "columnheader";

/** The table the target is, is inside, or holds. */
function tableOf(target: Node0): Node0 | null {
  for (let p: Node0 | null = target; p; p = p.parentElement) if (isTable(p)) return p;
  const stack = kids(target);
  for (let n = stack.shift(); n; n = stack.shift()) {
    if (isTable(n)) return n;
    stack.push(...kids(n));
  }
  return null;
}

/** The table's rows in document order, not those of a table nested inside it. */
function rowsOf(table: Node0): Node0[] {
  const out: Node0[] = [];
  const walk = (n: Node0) => { for (const k of kids(n)) { if (isRow(k)) out.push(k); else if (!isTable(k)) walk(k); } };
  walk(table);
  return out;
}

/** The cell at `row` (a row's first cell or row header text) and `col` (a column header's text), matched without case; null when absent. */
export function findCell(target: Node0, cell: DriveCell): Node0 | null {
  const table = tableOf(target);
  if (!table) return null;
  const rows = rowsOf(table);
  const cellsOf = (r: Node0) => kids(r).filter(isCell);
  const name = (c: Node0) => squash(nameOf(c as unknown as Element));
  const head = rows.find((r) => cellsOf(r).some(isHeader) && !cellsOf(r).some((c) => c.getAttribute("scope") === "row" || c.getAttribute("role") === "rowheader"));
  const col = head ? cellsOf(head).findIndex((c) => name(c) === squash(cell.col)) : -1;
  if (col < 0) return null;
  const row = rows.find((r) => r !== head && cellsOf(r)[0] && name(cellsOf(r)[0]!) === squash(cell.row));
  return (row && cellsOf(row)[col]) ?? null;
}

let styled = false;

/** Adds the highlight's colours once (the page's info tone, so it follows the theme). */
function ensureStyle(): void {
  if (styled) return;
  styled = true;
  const style = document.createElement("style");
  style.textContent = `::highlight(${DRIVE_HIGHLIGHT}) { background-color: var(--color-tone-info-bg); color: var(--color-tone-info-fg); }`;
  document.head.append(style);
}

/**
 * Paints `text` inside `el` and returns the painted range's box reader (for the cursor), or null when the API is missing or
 * the text is not there (the caller rings the whole element instead).
 */
export function highlightText(el: Element, text: string): (() => DOMRect) | null {
  const registry = (globalThis.CSS as { highlights?: Map<string, unknown> } | undefined)?.highlights;
  if (!registry || typeof Highlight !== "function") return null;
  const nodes: Text[] = [];
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) if (!n.parentElement || !isPrivate(n.parentElement)) nodes.push(n as Text); // "not found" for private words too
  const span = textSpan(nodes.map((n) => n.data), text);
  if (!span) return null;
  const range = document.createRange();
  range.setStart(nodes[span.start.part]!, span.start.offset);
  range.setEnd(nodes[span.end.part]!, span.end.offset);
  ensureStyle();
  registry.set(DRIVE_HIGHLIGHT, new Highlight(range));
  return () => range.getBoundingClientRect();
}

/** Removes the text highlight, if any. */
export function clearHighlight(): void {
  (globalThis.CSS as { highlights?: Map<string, unknown> } | undefined)?.highlights?.delete(DRIVE_HIGHLIGHT);
}
