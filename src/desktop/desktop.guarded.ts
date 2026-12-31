import { aboutOf, isPlainClick, NEWLINE_RE, parseKeys } from "./desktop.gate.ts";
import { protectedApp } from "./desktop.programs.ts";
import { answers, pastes } from "./desktop.saves.ts";
import type { Act, Closes, Probe } from "./desktop.types.ts";
import { tidy } from "./desktop.words.ts";
import { isEndingItem, isEndingKey, isMenuItem } from "./desktop.zones.ts";

// What always asks in a protected program, whatever a witness says: it may run what stands there, or end it
// (docs/plans/ask-by-consequence-t2674.md, E2). Pure.

/** Enter by its other names: a terminal takes these as a line break too. */
const ENTER_LETTERS = new Set(["m", "j", "o"]);

/** An Enter that reaches more than the default button of a window. */
function entersBlindly(act: Act, { effect }: Probe): boolean {
  const button = tidy(effect ?? "");
  // Whatever follows the first line break no longer meets the button.
  if (act.verb === "type" || act.verb === "fill") return NEWLINE_RE.test(button ? act.text.replace(/(?:\r\n|.)$/su, "") : act.text);
  if (act.verb !== "key") return false;
  const { mods, key } = parseKeys(act.keys)!;
  if (key === "enter") return !button || mods.length > 0 || act.times !== undefined || act.ms !== undefined;
  return mods.includes("ctrl") && ENTER_LETTERS.has(key);
}

/** cmd+w and the window's own button, also with other keys held; `window close` is judged before this. */
function closes(act: Act, { target }: Probe): boolean {
  if (act.verb === "click") return /^(?:ax)?closebutton$/i.test(target.subrole);
  const keys = act.verb === "key" ? parseKeys(act.keys)! : null;
  return keys?.key === "w" && keys.mods.includes("cmd");
}

/** "Quit Terminal" and "Close Window" in a menu: the same as their shortcuts. */
const ENDS_RE = /^(?:quit|keluar|close|tutup)(?!\p{L})/iu;
const endsByMenu = (act: Act, { target }: Probe): boolean => (act.verb === "choose" || (act.verb === "click" && isMenuItem(target))) && ENDS_RE.test(aboutOf(act, target));

const endsProgram = (act: Act, p: Probe): boolean =>
  isEndingKey(act, p) || endsByMenu(act, p) || (act.verb === "key" && ((parseKeys(act.keys)!.key === "q" && parseKeys(act.keys)!.mods.includes("cmd")) || /^(?:quit|keluar)(?!\p{L})/iu.test(tidy(p.effect ?? ""))));

/** Only for a step in a protected program. */
export const alwaysAsks = (act: Act, p: Probe): boolean =>
  act.verb === "file" || (!!p.panel && answers(act, p)) || entersBlindly(act, p) || pastes(act, p) || (act.verb === "click" && act.button === "middle") ||
  (!!p.end && protectedApp(p.end.bundleId, p.end.app)) || endsProgram(act, p) || closes(act, p);

// The whole name of a menu item that closes something of this program and nothing else. "Quit Process", or a name this list lacks, is none.
const QUITS = new Set(["quit and keep windows", "keluar dan simpan jendela"]);
const CLOSE_ONE_RE = /^(?:close(?: (?:window|tab))?|tutup(?: (?:jendela|tab))?)$/, CLOSE_ALL_RE = /^(?:close all(?: windows)?|tutup semua(?: jendela)?)$/;
function closedBy(name: string, app: string): Closes | undefined {
  const [item, program] = [tidy(name).toLowerCase(), tidy(app).toLowerCase()];
  if (QUITS.has(item) || (program && [`quit ${program}`, `quit ${program} and keep windows`, `keluar ${program}`, `keluar dari ${program}`].includes(item))) return "program";
  return CLOSE_ONE_RE.test(item) ? "window" : CLOSE_ALL_RE.test(item) ? "windows" : undefined;
}

/**
 * What a step that always asks closes, when that is all it does (E6): a manager chat may answer that question. Only from the step itself and what the
 * helper read, never from an agent's words. In doubt undefined: then only the owner answers.
 */
export function closesOnly(act: Act, p: Probe): Closes | undefined {
  if (p.panel || p.owner || p.end || (p.where !== undefined && p.where !== "behind")) return undefined;
  if (act.verb === "window") return act.op === "close" ? "window" : undefined;
  if (act.verb === "key") {
    if (isEndingKey(act, p) || act.times !== undefined || act.ms !== undefined) return undefined;
    const { mods, key } = parseKeys(act.keys)!;
    if (mods.join() !== "cmd" || (key !== "q" && key !== "w")) return undefined;
    const usual = key === "q" ? "program" : "window";
    if (!tidy(p.effect ?? "")) return usual;
    const said = closedBy(p.effect!, p.app); // a program may give the shortcut another meaning
    return (said === "program") === (key === "q") ? said : undefined;
  }
  if ((act.verb !== "choose" && !(act.verb === "click" && isPlainClick(act) && !act.hold?.length)) || p.web || isEndingItem(act, p.target)) return undefined;
  if (act.verb === "click" && /^(?:ax)?closebutton$/i.test(p.target.subrole)) return "window";
  return isMenuItem(p.target) ? closedBy(p.target.name, p.app) : undefined;
}

/** Text that ends in the Enter for a button with a name: the second look would hear only of that Enter, so the text goes in as a step of its own. */
export const hidesText = (act: Act, { effect }: Probe): boolean =>
  (act.verb === "type" || act.verb === "fill") && !!tidy(effect ?? "") && NEWLINE_RE.test(act.text) && !!act.text.replace(/(?:\r\n|.)$/su, "");
