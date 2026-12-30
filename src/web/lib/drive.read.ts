import { type GuardNode, PRIVATE_DRIVE, PRIVATE_SELECTOR } from "./drive.private.ts";

// How an element of the page is named: its role, its accessible name and its ref. Only reads; what a manager may do is drive.target.ts
// and drive.guard.ts. Only getAttribute, tagName, parentElement, childNodes and textContent are used, so tests pass plain fake elements.

export const DRIVE_ROLES = ["tab", "button", "link", "menu", "fold", "switch", "select", "textbox"] as const;
export type DriveRole = (typeof DRIVE_ROLES)[number];
/** Snapshot role of a data-spot element that is not a control itself (a settings row, a card). */
export const SPOT_ROLE = "spot";
/** Labels are cut to this many characters in the snapshot (and refs built from them). */
export const LABEL_MAX = 60;

export type DocLike = Pick<Document, "querySelector" | "querySelectorAll" | "getElementById" | "title"> & { activeElement?: Element | null };

/** Inputs a manager may type into (T-857): listed as textboxes, by their label only, never their value. Password is not one. */
const TYPEABLE = /^(|text|search|email|url|tel|number)$/;
const EDITABLE = new Set(["", "true", "plaintext-only"]);
/** Node.ELEMENT_NODE and Node.TEXT_NODE, literal: tests have no DOM. */
const ELEMENT_NODE = 1;
const TEXT_NODE = 3;
/** A contenteditable region (its text is its value, so never its name). */
const editable = (el: Element): boolean => EDITABLE.has(attr(el, "contenteditable") ?? "false");

export const attr = (el: Element, k: string): string | null => el.getAttribute(k);
export const clip = (s: string): string => (s.length > LABEL_MAX ? `${s.slice(0, LABEL_MAX - 1)}…` : s);
export const squash = (s: string | null | undefined): string => (s ?? "").replace(/\s+/g, " ").trim();

/** Inside a `data-drive="private"` region: it has no name, no ref and no place in the snapshot, as if it were not on the page. */
export function isPrivate(el: Element): boolean {
  for (let p: Element | null = el; p; p = p.parentElement) if (attr(p, "data-drive") === PRIVATE_DRIVE) return true;
  return false;
}

/** The element's text without that of the private regions in it. */
function publicText(el: Element | null | undefined): string {
  if (!el || isPrivate(el)) return "";
  if (!el.querySelector?.(PRIVATE_SELECTOR)) return el.textContent ?? "";
  return Array.from(el.childNodes, (n) => (n.nodeType === ELEMENT_NODE ? publicText(n as Element) : n.nodeType === TEXT_NODE ? (n.textContent ?? "") : "")).join("");
}

/** The drive role of a control, or null for anything a manager does not act on. */
export function roleOf(el: Element): DriveRole | null {
  const role = attr(el, "role");
  const tag = el.tagName;
  const type = (attr(el, "type") ?? "").toLowerCase();
  if (tag === "INPUT" && (type === "checkbox" || type === "radio")) return "switch";
  if (tag === "INPUT" || tag === "TEXTAREA") {
    if (type === "button" || type === "submit") return "button";
    return tag === "TEXTAREA" || TYPEABLE.test(type) ? "textbox" : null;
  }
  if (role === "textbox" || role === "searchbox" || editable(el)) return "textbox";
  if (role === "tab") return "tab";
  if (role === "switch" || role === "checkbox" || role === "radio" || role === "menuitemcheckbox") return "switch";
  if (tag === "SELECT" || role === "combobox" || role === "listbox") return "select";
  if (tag === "SUMMARY") return "fold";
  const popup = attr(el, "aria-haspopup");
  if (popup && popup !== "false") return "menu";
  if (attr(el, "aria-expanded") !== null) return "fold";
  if ((tag === "A" && attr(el, "href") !== null) || role === "link") return "link";
  if (tag === "BUTTON" || role === "button" || role === "menuitem" || role === "option") return "button";
  return null;
}

/** Accessible name, close enough: aria-label, aria-labelledby, the text, then title. A textbox's text is its value, so it uses its label, placeholder, title or name instead. "" for anything private. */
export function nameOf(el: Element, doc?: DocLike): string {
  if (isPrivate(el)) return "";
  const label = squash(attr(el, "aria-label"));
  if (label) return label;
  const by = attr(el, "aria-labelledby");
  if (by && doc) {
    const text = squash(by.split(/\s+/).map((id) => publicText(doc.getElementById(id))).join(" "));
    if (text) return text;
  }
  if (roleOf(el) === "textbox") {
    const id = attr(el, "id");
    const forLabel = id && doc ? squash(publicText(doc.querySelector(`label[for="${id.replace(/["\\]/g, "\\$&")}"]`))) : "";
    return forLabel || squash(attr(el, "placeholder")) || squash(attr(el, "title")) || squash(attr(el, "name"));
  }
  return squash(publicText(el)) || squash(attr(el, "title"));
}

/** The ref a snapshot gives this element: its spot id, else `role:Label`; null without a name or when private. */
export function refOf(el: Element, doc?: DocLike): string | null {
  if (isPrivate(el)) return null;
  const spot = attr(el, "data-spot");
  if (spot) return spot;
  const role = roleOf(el);
  const name = clip(nameOf(el, doc));
  return role && name ? `${role}:${name}` : null;
}

/** The element and its parents as the guard sees them. */
export function chainOf(el: Element): GuardNode[] {
  const chain: GuardNode[] = [];
  for (let p: Element | null = el; p; p = p.parentElement) {
    chain.push({
      tag: p.tagName, role: attr(p, "role"), drive: attr(p, "data-drive"), id: attr(p, "id"), variant: attr(p, "data-variant"), type: attr(p, "type"),
      ...(p === el ? { name: attr(p, "name"), autocomplete: attr(p, "autocomplete") } : {}),
    });
  }
  return chain;
}
