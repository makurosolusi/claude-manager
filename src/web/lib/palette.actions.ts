import type { PaletteItem } from "@/lib/palette.sources.ts";

/** What a page offers the command palette's "Actions" group right now (the workspace panel's, while it is on screen). */
export type PaletteAct = { id: string; label: string; hint?: string; keywords?: string; run: () => void };

let current: PaletteAct[] = [];

/** Offers `acts` to the palette; the returned function takes them back (call it when the page leaves). */
export function offerPaletteActions(acts: PaletteAct[]): () => void {
  current = acts;
  return () => { if (current === acts) current = []; };
}

/** The offered actions as palette rows. */
export const paletteActions = (): PaletteItem[] =>
  current.map((a) => ({ id: `act:${a.id}`, group: "Actions", label: a.label, hint: a.hint, keywords: a.keywords, href: "", run: a.run }));
