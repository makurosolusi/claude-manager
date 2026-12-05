// Multi-select of the Files tree, VS Code style. Pure: `order` is the visible item keys, top to bottom.

/** Selected keys and the anchor a Shift-click or Shift+arrow extends from. */
export interface Selection { keys: ReadonlySet<string>; anchor: string | null }

export const EMPTY_SELECTION: Selection = { keys: new Set(), anchor: null };

/** The keys from `anchor` to `key` in visible order, both included; just `key` when the anchor is gone. */
function range(order: readonly string[], anchor: string | null, key: string): string[] {
  const a = anchor === null ? -1 : order.indexOf(anchor);
  const b = order.indexOf(key);
  if (b < 0) return [];
  if (a < 0) return [key];
  return order.slice(Math.min(a, b), Math.max(a, b) + 1);
}

/** A click: plain selects only `key`; `toggle` (⌘/Ctrl) flips it; `range` (Shift) selects anchor..key and keeps the anchor. */
export function clickSelect(sel: Selection, order: readonly string[], key: string, mods: { toggle?: boolean; range?: boolean } = {}): Selection {
  if (mods.range) return { keys: new Set(range(order, sel.anchor ?? key, key)), anchor: sel.anchor ?? key };
  if (mods.toggle) return toggleKey(sel, key);
  return { keys: new Set([key]), anchor: key };
}

/** Space or ⌘-click: adds or removes `key`, which becomes the anchor. */
export function toggleKey(sel: Selection, key: string): Selection {
  const keys = new Set(sel.keys);
  if (keys.has(key)) keys.delete(key);
  else keys.add(key);
  return { keys, anchor: key };
}

/** Shift+↑/↓ onto `key`: the range from the anchor (else from `from`, the row focus left) to `key`. */
export function extendTo(sel: Selection, order: readonly string[], from: string, key: string): Selection {
  const anchor = sel.anchor !== null && order.includes(sel.anchor) ? sel.anchor : from;
  return { keys: new Set(range(order, anchor, key)), anchor };
}

/** ⌘A: every visible item. */
export const selectAll = (order: readonly string[]): Selection => ({ keys: new Set(order), anchor: order[0] ?? null });

/** The selected keys that are still visible, in visible order (a collapsed folder's children drop out). */
export const visibleSelected = (sel: Selection, order: readonly string[]): string[] => order.filter((k) => sel.keys.has(k));

/** The selection without `path` and anything inside it (after a delete); the anchor goes too when it was among them. */
export function pruneUnder(sel: Selection, path: string): Selection {
  const gone = (k: string) => k === path || k.startsWith(`${path}/`);
  const keys = new Set([...sel.keys].filter((k) => !gone(k)));
  return keys.size === sel.keys.size ? sel : { keys, anchor: sel.anchor !== null && gone(sel.anchor) ? null : sel.anchor };
}
