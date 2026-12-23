import type { PaletteItem } from "@/lib/palette.sources.ts";

/** What a page offers the command palette's "Actions" group right now (the workspace panel's, while it is on screen). */
export type PaletteAct = { id: string; label: string; hint?: string; keywords?: string; run: () => void };

type OpenFile = (path: string) => void;
let current: PaletteAct[] = [];
let opener: OpenFile | null = null;

/** Offers `acts` to the palette, and `openFile` when the page can show a file of the open project; the returned function takes them back (call it when the page leaves). */
export function offerPaletteActions(acts: PaletteAct[], openFile: OpenFile | null = null): () => void {
  current = acts;
  opener = openFile;
  return () => { if (current === acts) { current = []; opener = null; } };
}

/** Opens a file of the open project; null where no page can show one. */
export const offeredFileOpener = (): OpenFile | null => opener;

/** The offered actions as palette rows. */
export const paletteActions = (): PaletteItem[] =>
  current.map((a) => ({ id: `act:${a.id}`, group: "Actions", label: a.label, hint: a.hint, keywords: a.keywords, href: "", run: a.run }));
