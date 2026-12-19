// Pure logic of the Tasks board: the stable card order in a column, the keyboard (roving focus, Alt+arrows move a card) and
// what a drop means. No React, no fetch.
import type { TaskListItem, TaskPriority, TaskStatus } from "../../tasks/tasks.types.ts";

type Card = Pick<TaskListItem, "id" | "status" | "priority" | "createdAt" | "doneAt">;

const PRIORITY_MIN = 0;
const PRIORITY_MAX = 3;

/**
 * A column's cards in a stable order: priority (urgent first), then created order. Done: newest done first. No field a
 * poll changes on its own (updatedAt) takes part, so the cards never jump on a refresh.
 */
export function columnOrder<T extends Card>(cards: readonly T[]): T[] {
  return [...cards].sort((a, b) => (a.status === "done" && b.status === "done"
    ? (b.doneAt ?? 0) - (a.doneAt ?? 0) || b.id - a.id
    : a.priority - b.priority || a.createdAt - b.createdAt || a.id - b.id));
}

/** The cards of each status, each column in `columnOrder`. */
export function boardColumns<T extends Card>(items: readonly T[], statuses: readonly TaskStatus[]): T[][] {
  return statuses.map((s) => columnOrder(items.filter((t) => t.status === s)));
}

/** Where focus is: column and row index. */
export interface BoardPos { col: number; row: number }

/** What a key does: move focus, move the focused card to another status, or change its priority. */
export type BoardAction =
  | { kind: "focus"; id: number }
  | { kind: "status"; id: number; to: TaskStatus }
  | { kind: "priority"; id: number; to: TaskPriority };

/** The position of card `id`, or null. */
export function posOf(cols: readonly (readonly Pick<Card, "id">[])[], id: number): BoardPos | null {
  for (let col = 0; col < cols.length; col++) {
    const row = cols[col]!.findIndex((t) => t.id === id);
    if (row >= 0) return { col, row };
  }
  return null;
}

/** The nearest column with cards from `col` going `dir`; null at the edge. */
function nextFilled(cols: readonly (readonly unknown[])[], col: number, dir: 1 | -1): number | null {
  for (let c = col + dir; c >= 0 && c < cols.length; c += dir) if (cols[c]!.length) return c;
  return null;
}

/**
 * The board's keyboard on the focused card `id`: ↑/↓ within the column, ←/→ to the nearest column with cards (same row or
 * its last), Home/End to the column's first or last card. With Alt: ←/→ moves the card one status column, ↑/↓ raises or lowers
 * its priority. On a Review card, `a` accepts it (Done) and `b` sends it back (In progress). Null when the key does nothing
 * here (an edge, a priority already at its end, another key).
 */
export function boardKey(cols: readonly (readonly Card[])[], statuses: readonly TaskStatus[], id: number, key: string, alt: boolean): BoardAction | null {
  const pos = posOf(cols, id);
  if (!pos) return null;
  const card = cols[pos.col]![pos.row]!;
  const column = cols[pos.col]!;
  if (alt) {
    if (key === "ArrowLeft" || key === "ArrowRight") {
      const to = statuses[pos.col + (key === "ArrowRight" ? 1 : -1)];
      return to ? { kind: "status", id, to } : null;
    }
    if (key === "ArrowUp" || key === "ArrowDown") {
      const to = card.priority + (key === "ArrowUp" ? -1 : 1);
      return to >= PRIORITY_MIN && to <= PRIORITY_MAX ? { kind: "priority", id, to: to as TaskPriority } : null;
    }
    return null;
  }
  if (card.status === "review" && (key === "a" || key === "b")) return { kind: "status", id, to: key === "a" ? "done" : "in_progress" };
  const at = (c: number, r: number) => ({ kind: "focus" as const, id: cols[c]![Math.min(r, cols[c]!.length - 1)]!.id });
  switch (key) {
    case "ArrowUp": return pos.row > 0 ? at(pos.col, pos.row - 1) : null;
    case "ArrowDown": return pos.row < column.length - 1 ? at(pos.col, pos.row + 1) : null;
    case "Home": return pos.row > 0 ? at(pos.col, 0) : null;
    case "End": return pos.row < column.length - 1 ? at(pos.col, column.length - 1) : null;
    case "ArrowLeft":
    case "ArrowRight": {
      const c = nextFilled(cols, pos.col, key === "ArrowRight" ? 1 : -1);
      return c == null ? null : at(c, pos.row);
    }
    default: return null;
  }
}

/** What a key pressed anywhere on the Tasks page does: `/` goes to search, `n` opens New task. Never while typing or with a modifier. */
export function pageKey(key: string, e: { tag: string; editable: boolean; mod: boolean }): "search" | "new" | null {
  if (e.mod || e.editable || ["INPUT", "TEXTAREA", "SELECT"].includes(e.tag)) return null;
  return key === "/" ? "search" : key === "n" ? "new" : null;
}

/** What `a` and `b` do on the focused review item of "Needs you": accept it, or send it back. Never while typing or with a modifier. */
export function reviewKey(key: string, e: { tag: string; editable: boolean; mod: boolean }): "accept" | "back" | null {
  if (e.mod || e.editable || ["INPUT", "TEXTAREA", "SELECT"].includes(e.tag)) return null;
  return key === "a" ? "accept" : key === "b" ? "back" : null;
}

/** Done cards under Today / This week / Older by `doneAt` (a day is the local calendar day; the week is the last 7 days); empty groups are left out. */
export const DONE_GROUPS = ["Today", "This week", "Older"] as const;
const WEEK_DAYS = 7;
export function doneGroups<T extends Pick<Card, "doneAt">>(cards: readonly T[], now: number): { label: (typeof DONE_GROUPS)[number]; cards: T[] }[] {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  const today = day.getTime();
  day.setDate(day.getDate() - (WEEK_DAYS - 1));
  const week = day.getTime();
  const out = DONE_GROUPS.map((label) => ({ label, cards: [] as T[] }));
  for (const c of cards) out[(c.doneAt ?? 0) >= today ? 0 : (c.doneAt ?? 0) >= week ? 1 : 2]!.cards.push(c);
  return out.filter((g) => g.cards.length);
}

/**
 * A card dropped in a column, before card `beforeId` (null: at the end). Another column: a status move. The same column:
 * the priority of the card it now sits next to (the one it lands before, else the last one), so the stable order puts it
 * there; null when that changes nothing.
 */
export function dropAction(cols: readonly (readonly Card[])[], statuses: readonly TaskStatus[], id: number, toCol: number, beforeId: number | null): BoardAction | null {
  const from = posOf(cols, id);
  const to = statuses[toCol];
  if (!to) return null;
  const card = from ? cols[from.col]![from.row]! : null;
  if (!from || !card || card.status !== to) return { kind: "status", id, to };
  const rest = cols[toCol]!.filter((t) => t.id !== id);
  const near = beforeId == null ? rest.at(-1) : rest.find((t) => t.id === beforeId);
  if (!near || near.priority === card.priority) return null;
  return { kind: "priority", id, to: near.priority };
}
