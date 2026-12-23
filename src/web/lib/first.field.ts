// Puts the cursor in a window's first field when it opens, so typing goes somewhere. Not on a touch screen: the keyboard would jump up.

/** What takes typing: a text-like input, a text area or an editable region that is not switched off. */
export const TEXT_FIELD = "input:not([type=checkbox],[type=radio],[type=button],[type=submit],[type=range],[type=file],[type=hidden],:disabled), textarea:not(:disabled,[readonly]), [contenteditable='true']";
/** A window that still loads gets its field a moment later; after this the owner has moved on. */
const WAIT_MS = 3000;

export const touchScreen = (): boolean => typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;

/** Focuses the first field of `box`, now or as soon as it is there, while the focus still sits on `box` itself (or nowhere). Returns the cleanup. */
export function focusFirstField(box: HTMLElement, touch: boolean): () => void {
  if (touch) return () => undefined;
  const go = (): boolean => {
    const field = box.querySelector<HTMLElement>(TEXT_FIELD);
    field?.focus();
    return !!field;
  };
  if (go() || typeof MutationObserver === "undefined") return () => undefined;
  const watch = new MutationObserver(() => {
    const at = document.activeElement;
    if ((at && at !== box && at !== document.body) || go()) stop();
  });
  const timer = setTimeout(() => stop(), WAIT_MS);
  const stop = () => { watch.disconnect(); clearTimeout(timer); };
  watch.observe(box, { childList: true, subtree: true });
  return stop;
}
