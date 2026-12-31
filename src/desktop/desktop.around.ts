import { DECLINE_RE, isPlainClick, isTextField, nameOf, NEWLINE_RE, parseKeys } from "./desktop.gate.ts";
import { fileMayLeave } from "./desktop.leaves.ts";
import { isOf } from "./desktop.programs.ts";
import type { Act, Probe, Target } from "./desktop.types.ts";
import { isEnding, isOtherRisk, isVague, riskOf, tidy } from "./desktop.words.ts";
import { isTab } from "./desktop.zones.ts";

// What the place and the words around a target say when the target itself says nothing. Pure. What cannot be read here never lets an action go.

const kind = (s: string) => s.toLowerCase().replace(/^ax/, "");

/** Set by the rules. around: they used what is around the target, not only the target itself. letters: they let text go to a place that is no known text field. */
export interface Lean { around: boolean; letters?: true }

/** Programs of macOS that show pages or a shop, call, or work another device: what a control does there is not told by this Mac. In lower case. */
const SHOWS_ELSEWHERE = [
  "com.apple.appstore", "com.apple.music", "com.apple.tv", "com.apple.ibooksx", "com.apple.ibooks", "com.apple.news", "com.apple.podcasts", "com.apple.helpviewer", "com.apple.safariviewservice", "com.apple.webkit",
  "com.apple.screensharing", "com.apple.remotedesktop", "com.apple.screencontinuity", "com.apple.iphonesimulator", "com.apple.home", "com.apple.mobilephone", "com.apple.phone",
  "com.apple.siri", // Enter there carries out an order
  "com.apple.findmy", // it rings, locks and erases other devices
];
/** The part of macOS that only puts up questions, for a permission or a password: CoreLocationAgent, coreservices.uiagent. */
const ASKS_FOR_MACOS_RE = /(?:agent|ui(?:server|service|helper)|notificationcenter)$/;
/** Roles used only in a web page, or none at all. "unknown" is not among them: a program says it of an area it draws itself, and the helper tells a page by `web`. */
const isPageRole = (role: string): boolean => ["", "webarea", "link"].includes(role);
const isWebPart = (subrole: string): boolean => /^(?:landmark|document|application)/.test(subrole);
/** A window that asks something. */
const isAsking = ({ role, subrole }: Target): boolean => ["sheet", "dialog"].includes(kind(role)) || kind(subrole).endsWith("dialog");

const keepsToThisMac = ({ bundleId }: { bundleId: string }): boolean => {
  const id = bundleId.toLowerCase();
  return id.startsWith("com.apple.") && !isOf(id, SHOWS_ELSEWHERE) && !ASKS_FOR_MACOS_RE.test(id);
};
/** A window of one of Apple's own programs that keeps to this Mac: no browser, mail, chat, web page or panel. Others often have icons without a name, and no words around them tell that one of them pays or deletes. */
const isNativePlace = (p: Probe): boolean =>
  !fileMayLeave(p) && keepsToThisMac(p) && (!p.owner || keepsToThisMac(p.owner)) && !p.web && !p.enterIn?.web &&
  !isPageRole(kind(p.target.role)) && !isAsking(p.target) && !isWebPart(kind(p.target.subrole)) && (p.where === undefined || p.where === "behind") && !p.panel && !p.opens && !p.end && !p.to && !p.target.trash;

const TRASH_RE = /\b(?:trash|bin|tong sampah|sampah)\b/i;
/** Dots at the end only say that something goes on, as in "Loading...". */
const isSentence = (s: string): boolean => /\p{L}.*(?:\?|[.!]$)/u.test(s) && !(s.endsWith("...") && !s.includes("?"));
/** "deleteButton" and "quit-btn" as the words "delete" and "quit". */
export const idWords = (id: string): string =>
  id.replace(/([\p{Ll}\d])(\p{Lu})/gu, "$1 $2").replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, "$1 $2").replace(/[^\p{L}\d]+/gu, " ").replace(/\b(?:button|btn|icon|image|item|control)\b/gi, " ");

const isHarmless = (text: string): boolean => {
  const s = tidy(text);
  return !riskOf([s]) && !isOtherRisk(s) && !isEnding(s) && !isVague(s) && !DECLINE_RE.test(s) && !TRASH_RE.test(s) && !isSentence(s);
};
/** Without any text around it nothing is known about it. */
const isQuietAround = ({ context, help, row, id }: Target, also: string[]): boolean => context.some((s) => tidy(s)) && [...context, help, ...(row ?? []), idWords(id ?? ""), ...also].every(isHarmless);

/** One press as a mouse or the space bar does it, or a value put in. Any other click, a hold and a drag do what nobody can foresee. */
const isOnePress = (act: Act): boolean =>
  (act.verb === "click" && isPlainClick(act) && !act.hold?.length) || act.verb === "set" || act.verb === "pick" ||
  (act.verb === "key" && act.times === undefined && act.ms === undefined && parseKeys(act.keys)?.mods.length === 0);

/** Whether a control without a name may be pressed: by its place and the words around it, whatever its kind. */
export function unnamedGoes(act: Act, p: Probe, lean: Lean): boolean {
  if (!isOnePress(act) || !isNativePlace(p)) return false;
  lean.around = true;
  return isQuietAround(p.target, [p.effect ?? "", ...(act.verb === "set" ? [act.value] : act.verb === "pick" ? act.rows : [])]);
}

/** Whether Enter may go where no default button is known: the same places and words, when something in the window has the keyboard. */
export function enterGoes(act: Act, p: Probe, lean: Lean): boolean {
  // A line break in a text is one press among its letters.
  if ((act.verb === "key" && !isOnePress(act)) || ["window", "application"].includes(kind(p.target.role)) || !isNativePlace(p)) return false;
  lean.around = true;
  return isQuietAround(p.target, [p.target.name]);
}

/** A key that types one character, alone or with shift; not held down. */
export function typedKey(act: Act): string | null {
  if (act.verb !== "key" || act.ms !== undefined) return null;
  const { mods, key } = parseKeys(act.keys)!;
  return key.length === 1 && mods.every((m) => m === "shift") ? key : null;
}

/** Lists and controls, in which a letter is a command. */
const NO_EDITOR = new Set(["list", "outline", "browser", "row", "button", "checkbox", "switch", "radiobutton", "popupbutton", "menubutton", "menu", "menuitem", "menubar", "menubaritem", "tabgroup", "tab", "toolbar",
  "statictext", "disclosuretriangle", "slider", "incrementor", "datefield", "timefield"]);

/** Whether letters may go to a place that is no known text field: a program may draw its own editor, and in a native one a letter does nothing that cannot be undone. */
export function lettersGo(text: string, p: Probe, lean: Lean): boolean {
  // A Tab moves on to something nobody judged. In an open menu letters choose an item and a space presses it.
  if (!text || /\s/.test(text) || NO_EDITOR.has(kind(p.target.role)) || !isNativePlace(p)) return false;
  lean.around = true;
  if (!isQuietAround(p.target, [])) return false;
  lean.letters = true;
  return true;
}

/** Protected programs in which looking around changes nothing. */
const MONITOR = "com.apple.activitymonitor", LOOKED_AT = ["com.apple.systempreferences", "com.apple.diskutility", MONITOR];
const ROWS = new Set(["row", "tablerow", "outlinerow"]), IN_ROWS = new Set(["cell", "statictext"]);
const TURNED_BY_WHEEL = new Set(["slider", "incrementor", "stepper", "popupbutton"]);
const SEARCH_RE = /^(?:search|cari|pencarian)$/i;
const isSearchField = (t: Target): boolean => [t.role, t.subrole].some((r) => kind(r) === "searchfield") || (isTextField(t) && SEARCH_RE.test(nameOf(t)));

/** Its tabs are plain radio buttons, and a click on the head of a column only sorts. */
const isMonitorView = (p: Probe): boolean => isOf(p.bundleId.toLowerCase(), [MONITOR]) && (kind(p.target.role) === "radiobutton" || kind(p.target.subrole) === "sortbutton");

/** Whether a step in System Settings, Disk Utility or Activity Monitor only looks around: it chooses a row, a tab or the search field, sorts, scrolls or searches. The general rules still judge it. */
export function looksAround(act: Act, p: Probe): boolean {
  const t = p.target, role = kind(t.role);
  if (!isOf(p.bundleId.toLowerCase(), LOOKED_AT) || p.owner || p.end || p.to || p.panel || (p.where !== undefined && p.where !== "behind")) return false;
  if (act.verb === "scroll") return !act.hold?.length && !!role && !TURNED_BY_WHEEL.has(role);
  if (act.verb === "type" || act.verb === "fill") return isSearchField(t) && !NEWLINE_RE.test(act.text) && !act.text.includes("\t");
  if (typedKey(act) !== null) return isSearchField(t);
  if (act.verb !== "click" || !isPlainClick(act) || act.hold?.length) return false;
  if (isTab(t) || isSearchField(t) || isMonitorView(p)) return true;
  // With a state it is a switch, whatever it is drawn as.
  return typeof p.on !== "boolean" && p.on !== null && (ROWS.has(role) || ROWS.has(kind(t.subrole)) || (IN_ROWS.has(role) && !!t.row?.length));
}
