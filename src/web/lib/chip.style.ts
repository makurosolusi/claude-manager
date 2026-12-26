import { SELECTED_FILL, SELECTED_PRESSED } from "@/lib/selected.style.ts";

/**
 * A chip has no outline (docs/ux.md "Separating things"): a quiet fill that shows on the page and inside a card.
 * Shape, size, text colour and the focus ring stay at the call site.
 */
export const CHIP_FILL = "bg-foreground/[0.06] hover:bg-foreground/10 aria-expanded:bg-foreground/10";

/** The chosen chip: the selected tint and a heavier word, in place of CHIP_FILL. */
export const CHIP_ON = `${SELECTED_FILL} font-semibold`;

/** CHIP_ON keyed on `aria-pressed`, added beside CHIP_FILL. */
export const CHIP_PRESSED = `${SELECTED_PRESSED} aria-pressed:font-semibold`;
