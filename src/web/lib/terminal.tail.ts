// The pure parts of the Terminal widget: the last lines out of an xterm buffer, and which shell is shown.
import { panes, type Layout } from "./terminal.layout.ts";

export const TAIL_LINES = 8;
/** Lines the card holds: a card made taller shows more than `TAIL_LINES` of them. */
export const TAIL_KEPT = 60;
export const TAIL_SCROLLBACK = 200;
/** A shell the widget chose by itself stays at least this long. */
export const HOLD_MS = 5_000;
/** At most four drawings a second. */
export const DRAW_MS = 250;
/** Out of sight for less than this, the widget keeps its shell, so coming back costs no new snapshot. */
export const KEEP_MS = 30_000;
/** While on screen the list is read again this often: it says which shell printed last, also of those nobody watches. */
export const LIST_MS = 5_000;
const LINE_MAX = 1_000;

export interface TailBuffer {
  length: number;
  getLine(y: number): { isWrapped: boolean; translateToString(trimRight?: boolean): string } | undefined;
}

/** The last lines that are not blank; rows the terminal wrapped are one line again. */
export function lastLines(buffer: TailBuffer, count = TAIL_LINES): string[] {
  const out: string[] = [];
  let text = "";
  for (let y = buffer.length - 1; y >= 0 && out.length < count; y--) {
    const row = buffer.getLine(y);
    if (!row) continue;
    text = row.translateToString(!text) + text; // a row that goes on keeps its spaces
    if (row.isWrapped && y > 0) continue;
    if (text.trim()) out.push(text.slice(0, LINE_MAX).trimEnd());
    text = "";
  }
  return out.reverse();
}

export interface Shown { id: string; since: number }

/** His choice, else the shell whose output came last (held `HOLD_MS`), else `fallback`, else the first. Returns `shown` itself while unchanged. */
export function pickShell(o: { ids: readonly string[]; choice: string | null; shown: Shown | null; output: ReadonlyMap<string, number>; fallback: string | null; now: number }): Shown | null {
  const { ids, choice, shown, output, fallback, now } = o;
  if (!ids.length) return null;
  const take = (id: string): Shown => (shown?.id === id ? shown : { id, since: now });
  if (choice && ids.includes(choice)) return take(choice);
  const there = shown && ids.includes(shown.id) ? shown : null;
  if (there && now - there.since < HOLD_MS) return there;
  let latest: string | null = null;
  for (const id of ids) if (output.has(id) && (latest === null || output.get(id)! > output.get(latest)!)) latest = id;
  return latest ? take(latest) : there ?? take(fallback && ids.includes(fallback) ? fallback : ids[0]!);
}

/** The shell in focus in the panel's arrangement. */
export const activeShell = (layout: Layout): string | null => panes(layout).find((p) => p.id === layout.focus)?.active ?? null;

const choiceKey = (root: string) => `cm-terminal-widget:${root}`;

export function readChoice(root: string): string | null {
  try { return localStorage.getItem(choiceKey(root)); } catch { return null; } // storage blocked: automatic
}

export function writeChoice(root: string, id: string | null): void {
  try {
    if (id) localStorage.setItem(choiceKey(root), id);
    else localStorage.removeItem(choiceKey(root));
  } catch { /* storage blocked: the choice holds for this page view */ }
}
