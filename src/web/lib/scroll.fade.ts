// Edge fades that hint a row scrolls sideways. Pure.

/** Pixels from a scroll edge under which that edge counts as reached (no fade there). */
const EDGE_PX = 4;
const FADE = "1.5rem";

export interface Edges { start: boolean; end: boolean }

/** Which edges of a horizontal scroller are reached: `start` at the left end, `end` at the right end. */
export const scrollEdges = (scrollLeft: number, clientWidth: number, scrollWidth: number): Edges => ({
  start: scrollLeft <= EDGE_PX,
  end: scrollLeft + clientWidth >= scrollWidth - EDGE_PX,
});

/** A CSS mask that fades the edges with more to scroll; undefined when the row fits (nothing to hint). */
export const fadeMask = (e: Edges): string | undefined =>
  e.start && e.end ? undefined : `linear-gradient(to right, ${e.start ? "#000" : "transparent"}, #000 ${FADE}, #000 calc(100% - ${FADE}), ${e.end ? "#000" : "transparent"})`;
