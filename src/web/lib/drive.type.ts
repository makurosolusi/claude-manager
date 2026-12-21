// T-857: the manager types into a text field of this tab. React keeps its own copy of an input's value (a setter on the
// element itself), so the text goes through the prototype's native setter and then a bubbling `input` and `change` event,
// which React reads as the owner's typing. A contenteditable region gets its text and the same events.

type Field = Pick<HTMLElement, "tagName" | "getAttribute" | "dispatchEvent"> & { value?: string; textContent: string | null };

const isValueField = (el: Field): boolean => el.tagName === "INPUT" || el.tagName === "TEXTAREA";

/** Whether the field takes no typing now (disabled or read-only). */
export const lockedField = (el: Field): boolean => el.getAttribute("disabled") !== null || el.getAttribute("readonly") !== null || el.getAttribute("aria-readonly") === "true" || el.getAttribute("aria-disabled") === "true";

/** The field's text now, kept only in memory for undo; never sent to the manager. */
export const readText = (el: Field): string => (isValueField(el) ? String(el.value ?? "") : (el.textContent ?? ""));

/** The `value` setter of the nearest prototype that has one (HTMLInputElement or HTMLTextAreaElement), skipping the element's own. */
function nativeSetter(el: object): ((v: string) => void) | undefined {
  for (let p = Object.getPrototypeOf(el); p; p = Object.getPrototypeOf(p)) {
    const set = Object.getOwnPropertyDescriptor(p, "value")?.set;
    if (set) return set;
  }
  return undefined;
}

/** Replaces the field's text so the page (React included) sees it, with bubbling `input` and `change` events. */
export function writeText(el: Field, text: string): void {
  if (isValueField(el)) {
    const set = nativeSetter(el);
    if (set) set.call(el, text);
    else el.value = text;
  } else {
    el.textContent = text;
  }
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}
