import { TABLE_SEARCH_MAX_CHARS } from "./table.query.ts";

// What every page holds of the quick search: open, the query and the cursor. What it looks through (palette.sources.ts) comes with its body.

export interface PaletteState { open: boolean; query: string; active: number }
export type PaletteAction = { type: "toggle" | "open" | "close" } | { type: "query"; query: string } | { type: "move"; dir: 1 | -1; count: number };
export const PALETTE_INIT: PaletteState = { open: false, query: "", active: 0 };

/** Keyboard model: open/close reset query and cursor; Up/Down wrap around the result count; typing resets the cursor to the first hit. */
export function paletteReducer(s: PaletteState, a: PaletteAction): PaletteState {
  switch (a.type) {
    case "toggle": return s.open ? PALETTE_INIT : { ...PALETTE_INIT, open: true };
    case "open": return s.open ? s : { ...PALETTE_INIT, open: true };
    case "close": return PALETTE_INIT;
    case "query": return { ...s, query: a.query.slice(0, TABLE_SEARCH_MAX_CHARS), active: 0 };
    case "move": return a.count < 1 ? s : { ...s, active: (s.active + a.dir + a.count) % a.count };
  }
}
