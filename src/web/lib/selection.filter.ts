// Which text selections get the copy-and-toolbar treatment. Pure: the DOM is reduced to a `closest` question so tests need no browser.

/** Marks a region whose selections offer the toolbar (a chat thread, a rendered plan or research document). */
export const SELECT_SOURCE_ATTR = "data-select-source";
/** Fewer characters than this is a stray click or a double-click slip, not a selection. */
export const MIN_SELECTION_CHARS = 2;
/** Regions that never offer it: the code editor, the terminal and anything the owner types in. */
export const EXCLUDED_SELECTOR = ".monaco-editor, .xterm, input, textarea, select, [contenteditable]:not([contenteditable='false']), [role='textbox']";

/** What a selection end needs: `closest` of an element (a text node's parent). */
export interface Closest { closest(selector: string): unknown }

/** The selected text trimmed, or null when it is too short, outside a source region or inside an excluded one (either end). */
export function acceptSelection(text: string, ends: readonly (Closest | null)[]): string | null {
  const t = text.trim();
  if (t.length < MIN_SELECTION_CHARS || ends.length === 0) return null;
  const ok = ends.every((e) => e !== null && !!e.closest(`[${SELECT_SOURCE_ATTR}]`) && !e.closest(EXCLUDED_SELECTOR));
  return ok ? t : null;
}
