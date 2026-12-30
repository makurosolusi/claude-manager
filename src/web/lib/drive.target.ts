import { DRIVE_SNAPSHOT_MAX, type DriveItem, type DriveSnapshot } from "../../host/drive.types.ts";
import { ownerRoute, refusal, typeRefusal } from "./drive.guard.ts";
import { attr, chainOf, clip, type DocLike, DRIVE_ROLES, type DriveRole, isPrivate, nameOf, refOf, roleOf, SPOT_ROLE, squash } from "./drive.read.ts";

// T-838: what a manager sees of this tab (the snapshot) and how its refs find elements again. A ref is a spot id (looked up like
// spotlight's findSpot) or `role:Label` (first visible control with that role and accessible name; drive.read.ts). Only getAttribute, tagName,
// parentElement, textContent and getBoundingClientRect are used, so tests pass plain fake elements (the repo has no DOM library).

export { type DocLike, isPrivate, nameOf, refOf, roleOf };

/** Everything that may be a control or a spot; roleOf() decides. */
const CANDIDATES = "a[href],button,input,select,summary,textarea,[contenteditable],[role],[aria-haspopup],[aria-expanded],[data-spot]";
/** on/off for a switch or pressed button, selected for a tab, open/closed for a fold; never an input's value. */
export function stateOf(el: Element, role: DriveRole | typeof SPOT_ROLE): string | undefined {
  if (role === "switch") return checked(el) ? "on" : "off";
  if (role === "tab") return attr(el, "aria-selected") === "true" ? "selected" : undefined;
  if (role === "fold" || role === "menu") return isOpen(el) ? "open" : "closed";
  const pressed = attr(el, "aria-pressed");
  return pressed === null ? undefined : pressed === "true" ? "on" : "off";
}

export const checked = (el: Element): boolean =>
  (el as HTMLInputElement).checked === true || attr(el, "aria-checked") === "true" || attr(el, "data-state") === "checked";

/** A summary is open when its <details> is; other folds say so with aria-expanded. */
export function isOpen(el: Element): boolean {
  if (el.tagName === "SUMMARY") return el.parentElement?.getAttribute("open") != null;
  return attr(el, "aria-expanded") === "true";
}

/** Laid out, not inside aria-hidden or inert, and not a closed <details>' content (its summary shows). */
export function visible(el: Element): boolean {
  const r = el.getBoundingClientRect();
  if (r.width <= 0 && r.height <= 0) return false;
  for (let p: Element | null = el; p; p = p.parentElement) {
    if (attr(p, "aria-hidden") === "true" || attr(p, "inert") !== null) return false;
  }
  return true;
}

/** An input is listed only with a drive role: never a password, hidden, file or other input whose value is all it has. */
const listable = (el: Element): boolean => el.tagName !== "INPUT" || roleOf(el) !== null;

/** Splits `role:Label`; null for a spot id (which may hold a colon too, but never starts with a drive role). */
export function parseRef(ref: string): { role: DriveRole; label: string } | null {
  const i = ref.indexOf(":");
  const role = ref.slice(0, i) as DriveRole;
  return i > 0 && DRIVE_ROLES.includes(role) ? { role, label: ref.slice(i + 1) } : null;
}

/** The element a ref names now, or null, also for a private one. Spot ids use the same lookup as spotlight's findSpot. */
export function findRef(ref: string, doc: DocLike = document): HTMLElement | null {
  const r = parseRef(ref);
  if (!r) {
    const spot = doc.querySelector<HTMLElement>(`[data-spot="${ref.replace(/["\\]/g, "\\$&")}"]`) ?? doc.getElementById(`setting-${ref}`) ?? doc.getElementById(ref);
    return spot && !isPrivate(spot) ? spot : null;
  }
  for (const el of doc.querySelectorAll<HTMLElement>(CANDIDATES)) {
    if (roleOf(el) === r.role && visible(el) && clip(nameOf(el, doc)) === r.label) return el;
  }
  return null;
}

/** Why a click or set on `el` is refused (null: allowed). */
export const refusalFor = (el: Element, route: string, doc?: DocLike): string | null => refusal({ route, name: nameOf(el, doc), chain: chainOf(el) });

/** Why typing into `el` is refused (null: allowed). */
export const typeRefusalFor = (el: Element, route: string, doc?: DocLike): string | null => typeRefusal({ route, name: nameOf(el, doc), chain: chainOf(el) });

/** Why a key press on `el` is refused (#266): a textbox as for typing, a control as for a click, anything else by page and place only. */
export function keyRefusalFor(el: Element, route: string, doc?: DocLike): string | null {
  const role = roleOf(el);
  if (role === "textbox") return typeRefusalFor(el, route, doc);
  // A plain element's name is all of its text (the whole page for <body>), so it is not judged by its name.
  return refusal({ route, name: role ? nameOf(el, doc) : "", chain: chainOf(el) });
}

/** Names of the open dialogs (modal <dialog open>, role=dialog or alertdialog). */
function dialogsOf(doc: DocLike): string[] {
  const out: string[] = [];
  for (const el of doc.querySelectorAll("dialog[open],[role=dialog],[role=alertdialog]")) {
    if (el.tagName === "DIALOG" ? attr(el, "open") === null : !visible(el)) continue;
    if (isPrivate(el)) continue;
    const heading = el.querySelector?.("h1,h2,h3,[role=heading]");
    out.push(clip(squash(attr(el, "aria-label")) || nameOf(heading && !isPrivate(heading) ? heading : el, doc)));
  }
  return out;
}

/**
 * What a manager sees: visible controls and spots, those in the viewport first, at most DRIVE_SNAPSHOT_MAX (`more` counts the rest).
 * Text fields are listed as textboxes by their label, never their value; password fields are left out; states are only on/off, selected and open/closed. `locked: "owner"` marks what the
 * guard would refuse to click. Nothing inside a `data-drive="private"` region is in it, also not in the name of what is around it.
 */
export function snapshot(doc: DocLike, route: string, viewportH: number): DriveSnapshot {
  const seen = new Set<string>();
  const inView: DriveItem[] = [];
  const below: DriveItem[] = [];
  const ownerPage = ownerRoute(route);
  for (const el of doc.querySelectorAll(CANDIDATES)) {
    if (isPrivate(el) || !listable(el) || !visible(el)) continue;
    const role = roleOf(el) ?? (attr(el, "data-spot") ? SPOT_ROLE : null);
    const ref = role && refOf(el, doc);
    if (!role || !ref || seen.has(ref)) continue;
    seen.add(ref);
    const item: DriveItem = { ref, role, label: clip(nameOf(el, doc)) };
    const state = stateOf(el, role);
    if (state) item.state = state;
    if (role !== SPOT_ROLE && (ownerPage || (role === "textbox" ? typeRefusalFor : refusalFor)(el, route, doc))) item.locked = "owner";
    const r = el.getBoundingClientRect();
    (r.bottom > 0 && r.top < viewportH ? inView : below).push(item);
  }
  const items = [...inView, ...below];
  return { route, title: doc.title, dialogs: dialogsOf(doc), items: items.slice(0, DRIVE_SNAPSHOT_MAX), more: Math.max(0, items.length - DRIVE_SNAPSHOT_MAX) };
}
