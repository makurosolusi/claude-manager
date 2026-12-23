import type { KeyboardEvent } from "react";
import { words } from "../../lang/lang.ts";

/** Marks a keyboard-navigable row; its value is the id handed to the key handlers. */
const ROW = "data-key-row";

/** The footer hint line under a panel list: 11px eyebrow style, shortcuts in plain words. */
export const KEYS_HINT_CLASS = "px-2 pt-1 text-eyebrow text-muted-foreground";

/** "J/K move · Enter open · D done" from `["Enter", "open"]` pairs, always led by the move keys. */
export const keysHint = (...pairs: [key: string, what: string][]): string =>
  [`J/K ${SAY().move}`, ...pairs.map(([k, w]) => `${k} ${w}`)].join(" · ");
const SAY = words({ move: "move" }, { move: "pindah" });

const TYPING = "input, textarea, select, [contenteditable]:not([contenteditable=false])";

/**
 * After a row key acted the row may be gone (done) or moved (pinned) and focus falls to <body>, so J/K stop. Once the re-render
 * settled, if focus left the list, move it to the row now at the same index (the next one), or the previous when it was last.
 */
function keepFocus(list: HTMLElement, acted: HTMLElement, at: number): void {
  setTimeout(() => {
    if (typeof document !== "undefined" && list.contains(document.activeElement)) return;
    const rows = Array.from(list.querySelectorAll<HTMLElement>(`[${ROW}]`));
    const next = rows[at] && rows[at] !== acted ? rows[at] : rows[at + 1] ?? rows[at - 1];
    next?.focus();
  }, 0);
}

export interface ListKeys {
  /** Spread on the element that wraps the rows. */
  listProps: { onKeyDown: (e: KeyboardEvent<HTMLElement>) => void };
  /** Spread on each row (an `li`): makes it focusable by the keys and names it. */
  rowProps: (id: string) => { tabIndex: -1; "data-key-row": string };
}

/**
 * J/K (and ArrowDown/ArrowUp) move focus through the rendered rows; Enter on a focused row runs `enter`; any other
 * letter in `keys` (lowercase) runs on the row that has focus. Nothing happens while typing in a field or with
 * Ctrl, Meta or Alt held, so the keys only work from inside the list.
 */
export function useListKeys(opts: { enter?: (id: string) => void; keys?: Record<string, (id: string) => void> }): ListKeys {
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
    const target = e.target as HTMLElement;
    if (target.closest(TYPING)) return;
    const rows = Array.from(e.currentTarget.querySelectorAll<HTMLElement>(`[${ROW}]`));
    const here = target.closest<HTMLElement>(`[${ROW}]`);
    const at = here ? rows.indexOf(here) : -1;
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    const move = key === "j" || key === "ArrowDown" ? 1 : key === "k" || key === "ArrowUp" ? -1 : 0;
    if (move) {
      if (!rows.length) return;
      e.preventDefault();
      const next = at < 0 ? (move > 0 ? 0 : rows.length - 1) : Math.min(rows.length - 1, Math.max(0, at + move));
      rows[next]!.focus();
      return;
    }
    const id = here?.getAttribute(ROW);
    if (!id) return;
    if (key === "Enter") {
      if (target !== here || !opts.enter) return; // a focused button or link keeps its own Enter
      e.preventDefault();
      opts.enter(id);
      return;
    }
    const act = opts.keys?.[key];
    if (act) {
      e.preventDefault();
      const list = e.currentTarget;
      act(id);
      keepFocus(list, here!, at);
    }
  };
  return { listProps: { onKeyDown }, rowProps: (id) => ({ tabIndex: -1, [ROW]: id }) };
}
