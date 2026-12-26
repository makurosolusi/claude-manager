// Where a dragged card lands on a board, pure. Boxes are the layout boxes of the other cards, measured without the dragged
// one and without the slide transforms, so the answer depends on the pointer only and cannot flicker while cards move.

export interface CardBox { start: number; size: number }

/** The space between two cards (Tailwind `gap-2`). */
export const CARD_GAP = 8;
/** A card's height when the page cannot say yet. */
export const CARD_HEIGHT = 52;
/** A pinned card's width (Tailwind `w-56`). */
export const STRIP_CARD_WIDTH = 224;

/**
 * The index the dragged card takes among `boxes` for a pointer at `pos` (same axis and origin as the boxes). `span` is the
 * room the open slot takes (card plus gap): a card is passed halfway between its two places, so a card picked up stays in
 * its own slot until the pointer really leaves it.
 */
export const dropIndex = (pos: number, boxes: readonly CardBox[], span: number): number =>
  boxes.filter((b) => pos > b.start + b.size / 2 + span / 2).length;

/** How far the card at `index` slides to make room for a slot at `at` (null: no slot in this list). */
export const slideOffset = (index: number, at: number | null, span: number): number => (at !== null && index >= at ? span : 0);
