/** What Tab stops on inside a modal that is not a native `<dialog>`. */
const TABBABLE = "a[href], button:not(:disabled), input:not([type=hidden]):not(:disabled), textarea:not(:disabled), select:not(:disabled), summary, [tabindex]:not([tabindex='-1'])";

/**
 * Keeps Tab inside `box`, a modal that is not a native `<dialog>` (a page section that turns into a sheet): Tab from the
 * last stop goes to the first, Shift+Tab from the first (or from the box itself) to the last, and focus outside comes back in.
 */
export function trapTab(box: HTMLElement, e: Pick<KeyboardEvent, "key" | "shiftKey" | "preventDefault">, active: Element | null = document.activeElement): void {
  if (e.key !== "Tab") return;
  const stops = Array.from(box.querySelectorAll<HTMLElement>(TABBABLE));
  const first = stops[0];
  const last = stops[stops.length - 1];
  const inside = !!active && box.contains(active);
  if (!first || !last) {
    e.preventDefault();
    box.focus();
    return;
  }
  const wrap = e.shiftKey ? !inside || active === first || active === box : !inside || active === last;
  if (!wrap) return;
  e.preventDefault();
  (e.shiftKey ? last : first).focus();
}

const FIELD ="input:not([type=hidden]):not(:disabled), textarea:not(:disabled), select:not(:disabled)";

/** The one initial-focus rule of every modal: the first field, else the primary action (`primary`, else the submit button). */
export function focusInitial(dialog: HTMLElement, primary?: HTMLElement | null): void {
  const target = dialog.querySelector<HTMLElement>("[autofocus]") ?? dialog.querySelector<HTMLElement>(FIELD) ?? primary ?? dialog.querySelector<HTMLElement>("button[type=submit]:not(:disabled)");
  target?.focus();
}
