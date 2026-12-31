import { isPlainClick, isTextField, nameOf, NEWLINE_RE, parseKeys } from "./desktop.gate.ts";
import { isOf } from "./desktop.programs.ts";
import type { Act, Probe, Target } from "./desktop.types.ts";
import { isTab } from "./desktop.zones.ts";

// What the place and the words around a target say when the target itself says nothing. Pure. What cannot be read here never lets an action go.

const kind = (s: string) => s.toLowerCase().replace(/^ax/, "");

/** Set by the rules. around: they used what is around the target, not only the target itself. */
export interface Lean { around: boolean }

/** "deleteButton" and "quit-btn" as the words "delete" and "quit". */
export const idWords = (id: string): string =>
  id.replace(/([\p{Ll}\d])(\p{Lu})/gu, "$1 $2").replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, "$1 $2").replace(/[^\p{L}\d]+/gu, " ").replace(/\b(?:button|btn|icon|image|item|control)\b/gi, " ");

/** A key that types one character, alone or with shift; not held down. */
export function typedKey(act: Act): string | null {
  if (act.verb !== "key" || act.ms !== undefined) return null;
  const { mods, key } = parseKeys(act.keys)!;
  return key.length === 1 && mods.every((m) => m === "shift") ? key : null;
}

/** Protected programs in which a chosen row, a tab and a search change nothing. */
const MONITOR = "com.apple.activitymonitor", LOOKED_AT = ["com.apple.systempreferences", "com.apple.diskutility", MONITOR];
const ROWS = new Set(["row", "tablerow", "outlinerow"]), IN_ROWS = new Set(["cell", "statictext"]);
const TURNED_BY_WHEEL = new Set(["slider", "incrementor", "stepper", "popupbutton", "valueindicator", "datetimearea"]);
const SEARCH_RE = /^(?:search|cari|pencarian)$/i;
const isSearchField = (t: Target): boolean => [t.role, t.subrole].some((r) => kind(r) === "searchfield") || (isTextField(t) && SEARCH_RE.test(nameOf(t)));

/** Its tabs are plain radio buttons, and a click on the head of a column only sorts. */
const isMonitorView = (p: Probe): boolean => isOf(p.bundleId.toLowerCase(), [MONITOR]) && (kind(p.target.role) === "radiobutton" || kind(p.target.subrole) === "sortbutton");

/** Whether a step in a protected program only looks around. In each of them: it scrolls or marks text. In System Settings, Disk Utility and Activity Monitor also: it chooses a row, a tab or the search field, sorts or searches. The general rules still judge it. */
export function looksAround(act: Act, p: Probe): boolean {
  const t = p.target, role = kind(t.role);
  if (act.verb === "select") return true;
  if (p.owner || p.end || p.to || p.panel || (p.where !== undefined && p.where !== "behind")) return false;
  if (act.verb === "scroll") return (act.hold ?? []).every((h) => h === "shift") && !!role && !TURNED_BY_WHEEL.has(role);
  if (!isOf(p.bundleId.toLowerCase(), LOOKED_AT)) return false;
  if (act.verb === "type" || act.verb === "fill") return isSearchField(t) && !NEWLINE_RE.test(act.text) && !act.text.includes("\t");
  if (typedKey(act) !== null) return isSearchField(t);
  if (act.verb !== "click" || !isPlainClick(act) || act.hold?.length) return false;
  if (isTab(t) || isSearchField(t) || isMonitorView(p)) return true;
  // With a state it is a switch, whatever it is drawn as.
  return typeof p.on !== "boolean" && p.on !== null && (ROWS.has(role) || ROWS.has(kind(t.subrole)) || (IN_ROWS.has(role) && !!t.row?.length));
}
