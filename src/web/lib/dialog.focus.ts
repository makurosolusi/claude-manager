const FIELD = "input:not([type=hidden]):not(:disabled), textarea:not(:disabled), select:not(:disabled)";

/** The one initial-focus rule of every modal: the first field, else the primary action (`primary`, else the submit button). */
export function focusInitial(dialog: HTMLElement, primary?: HTMLElement | null): void {
  const target = dialog.querySelector<HTMLElement>("[autofocus]") ?? dialog.querySelector<HTMLElement>(FIELD) ?? primary ?? dialog.querySelector<HTMLElement>("button[type=submit]:not(:disabled)");
  target?.focus();
}
