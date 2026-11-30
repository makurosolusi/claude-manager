/** One save: the etag it returned, and the page's etag when it was sent (the page shows that one until it refetches). */
export interface SavePin { etag: string; page: string }

/** The If-Match of a new change: the last save's etag until the page has refetched, then the page's own. */
export const writeTag = (pin: SavePin | null, page: string): string => (pin && pin.page === page ? pin.etag : page);

/**
 * True while Undo may still put a save back: nothing newer has reached the page. Undo always sends `pin.etag`, never a
 * refetched one, so a newer change the page has not seen yet is a 412 instead of being overwritten.
 */
export const canUndo = (pin: SavePin | null, page: string): boolean => !!pin && (page === pin.etag || page === pin.page);

/** Shown in an open dialog whose page changed underneath it. */
export const CHANGED_ELSEWHERE = "This was changed elsewhere. Close this and reopen it to see the current value.";
