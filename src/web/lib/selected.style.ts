/**
 * The one look of a selected or "on" control (segmented picker, tab, filter chip, toggle button, chosen list option): a soft blue tint,
 * so the state reads as a colour and not only as darker or lighter. The tone-info tokens exist for light and dark themes.
 */

/** Tint with its border: for bordered chips, cards and buttons. */
export const SELECTED = "border-tone-info-border bg-tone-info-bg text-tone-info-fg";

/** SELECTED for a `Button`: the tint also holds on hover, where the variant would turn it grey. */
export const SELECTED_BUTTON = `${SELECTED} hover:bg-tone-info-bg hover:text-tone-info-fg`;

/** Tint without a border colour: for segments inside a bordered track. */
export const SELECTED_FILL = "bg-tone-info-bg text-tone-info-fg";

/** Coloured underline and text: for underline tab rows. */
export const SELECTED_LINE = "border-tone-info-fg text-tone-info-fg";

/** Same tint as SELECTED, keyed on `aria-pressed` for class strings that style the state in CSS. */
export const SELECTED_PRESSED = "aria-pressed:border-tone-info-border aria-pressed:bg-tone-info-bg aria-pressed:text-tone-info-fg";
