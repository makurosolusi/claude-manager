import { DRIVE_EFFECT_WAIT_MS, type DriveEffect, type DriveKey } from "../../host/drive.types.ts";
import { type DocLike, roleOf, visible } from "./drive.target.ts";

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

// #266: a script's key events are not trusted, so the browser runs no default action for them (no form submit on Enter, no
// focus move on Tab). pressKey dispatches the events the page listens to (React's onKeyDown included) and then does the
// default action itself when no listener called preventDefault.

/** A text that ends in a new line means "and press Enter": the line break is not part of the value. */
export function splitSubmit(text: string, submit?: boolean): { text: string; submit: boolean } {
  const m = /\r?\n$/.exec(text);
  return { text: m ? text.slice(0, m.index) : text, submit: Boolean(submit) || Boolean(m) };
}

type KeyEl = Field & { parentElement: KeyEl | null; focus?: () => void; click?: () => void; requestSubmit?: () => void };

const KEY_CODES: Record<DriveKey, number> = { Enter: 13, Tab: 9, Escape: 27 };
/** Roles a real Enter activates like a click. */
const ACTIVATES = new Set(["button", "link", "menu", "fold", "tab"]);
const FOCUSABLE = "a[href],button,input,select,textarea,summary,[tabindex],[contenteditable]";

/** A bubbling, cancelable key event with key, code and the legacy keyCode/which/charCode (a plain Event where there is no KeyboardEvent). */
function keyEvent(type: "keydown" | "keypress" | "keyup", key: DriveKey): Event {
  const code = KEY_CODES[key];
  const fields = { key, code: key, keyCode: code, which: code, charCode: type === "keypress" ? code : 0 };
  const init = { ...fields, bubbles: true, cancelable: true, composed: true };
  const e = typeof KeyboardEvent === "function" ? new KeyboardEvent(type, init) : new Event(type, init);
  for (const [k, v] of Object.entries(fields)) if ((e as unknown as Record<string, unknown>)[k] !== v) Object.defineProperty(e, k, { value: v });
  return e;
}

const formOf = (el: KeyEl): KeyEl | null => {
  for (let p = el.parentElement; p; p = p.parentElement) if (p.tagName === "FORM") return p;
  return null;
};

/** Moves focus to the next visible, enabled control after `el` in document order (what Tab does). */
function focusNext(el: KeyEl, doc: DocLike): void {
  const all = (Array.from(doc.querySelectorAll(FOCUSABLE)) as unknown as KeyEl[])
    .filter((e) => e === el || (e.getAttribute("tabindex") !== "-1" && e.getAttribute("disabled") === null && visible(e as unknown as Element)));
  all[all.indexOf(el) + 1]?.focus?.();
}

/**
 * Presses `key` on `el` like a keyboard: keydown, keypress (Enter only) and keyup. Unless a listener prevented it, Enter
 * submits the form around a text input (requestSubmit, so its submit handlers run) or activates a button or link, and Tab
 * moves focus on. Returns whether the page prevented the key and what default action ran.
 */
export function pressKey(el: KeyEl, key: DriveKey, doc: DocLike): { prevented: boolean; action?: "submitted" | "clicked" | "focused" } {
  let prevented = !el.dispatchEvent(keyEvent("keydown", key));
  if (!prevented && key === "Enter") prevented = !el.dispatchEvent(keyEvent("keypress", key));
  let action: "submitted" | "clicked" | "focused" | undefined;
  if (!prevented && key === "Enter") {
    const role = roleOf(el as unknown as Element);
    const form = el.tagName === "INPUT" && role === "textbox" ? formOf(el) : null;
    if (form?.requestSubmit) { form.requestSubmit(); action = "submitted"; }
    else if (role && ACTIVATES.has(role) && el.click) { el.click(); action = "clicked"; }
  } else if (!prevented && key === "Tab") {
    focusNext(el, doc);
    action = "focused";
  }
  el.dispatchEvent(keyEvent("keyup", key));
  return { prevented, ...(action ? { action } : {}) };
}

/** What the effect watch compares: the hash route, the page's live URLs (`data-drive-url`, e.g. a browser session's address) and the field's text. */
export type Seen = { hash: string; urls: string; value: string };
const LIVE_URL = "[data-drive-url]";

export const seenOf = (doc: DocLike, hash: string, el: Field): Seen => ({
  hash,
  urls: Array.from(doc.querySelectorAll(LIVE_URL)).map((e) => e.getAttribute("data-drive-url") ?? "").filter(Boolean).join("\n"),
  value: readText(el),
});

export function effectOf(a: Seen, b: Seen): DriveEffect {
  if (a.hash !== b.hash || a.urls !== b.urls) return "navigated";
  return a.value !== b.value ? "changed" : "none";
}

/** Watches up to DRIVE_EFFECT_WAIT_MS for an effect; on a page with a live URL a field change may lead to a navigation, so it keeps watching for that. */
export async function waitEffect(before: Seen, now: () => Seen, sleep: (ms: number) => Promise<void>, stepMs: number): Promise<DriveEffect> {
  let found: DriveEffect = "none";
  for (let waited = 0; waited < DRIVE_EFFECT_WAIT_MS; waited += stepMs) {
    await sleep(stepMs);
    const e = effectOf(before, now());
    if (e !== "none") found = e;
    if (found === "navigated" || (found === "changed" && !before.urls)) return found;
  }
  return found;
}
