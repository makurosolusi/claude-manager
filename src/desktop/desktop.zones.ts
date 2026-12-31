import { aboutOf, isMenuClick, isPlainClick, nameOf, NEWLINE_RE, parseKeys } from "./desktop.gate.ts";
import { runsByName } from "./desktop.starts.ts";
import type { Act, Front, Opens, Probe, Target, Verdict } from "./desktop.types.ts";
import { tidy } from "./desktop.words.ts";

// The rules for macOS's own places: Spotlight, Control Centre, the Dock, the menu bar and notifications. Pure, as desktop.gate.ts.

const kind = (s: string) => s.toLowerCase().replace(/^ax/, "");
const lower = (s: string | undefined) => (s ?? "").toLowerCase();
export const DOCK_ID = "com.apple.dock", FINDER_ID = "com.apple.finder", SPOTLIGHT_ID = "com.apple.spotlight";
const CONTROL_CENTRE_ID = "com.apple.controlcenter", NOTIFICATIONS_ID = "com.apple.notificationcenterui";

/** The program that gets the keys: the panel over the one in front, when there is one. */
export const keysIn = (p: Probe): string => lower(p.owner?.bundleId ?? p.bundleId);
export const inSpotlight = (p: Probe): boolean => keysIn(p) === SPOTLIGHT_ID;
export const isDockIcon = (t: Target): boolean => kind(t.role) === "dockitem" || kind(t.subrole).endsWith("dockitem");
export const isMenuBarIcon = (t: Target): boolean => kind(t.role) === "menubaritem" || kind(t.subrole) === "menuextra";

/** A tab says what it shows, not what it does. Many are drawn as radio buttons. */
export const isTab = (t: Target): boolean => kind(t.role) === "tab" || kind(t.subrole) === "tabbutton";
export const isMenuItem = (t: Target): boolean => kind(t.role) === "menuitem";

/** These put the Mac to sleep, lock it or end a program by force, in any program's menu. "Quit Safari" is that program's own. */
const ENDING_RE = /^(?:sleep|lock screen|force quit|tidur(?:kan)?|kunci layar|paksa keluar)[ .]*$/i;
export const isEndingItem = (act: Act, t: Target): boolean => (act.verb === "choose" || (act.verb === "click" && isMenuItem(t))) && ENDING_RE.test(aboutOf(act, t));

/** The shortcuts of macOS itself for that and for logging out, and alt+cmd+q, which ends the chosen process in Activity Monitor; no menu need say so. */
const ENDING_KEYS = new Set(["cmd+ctrl+q", "alt+cmd+q", "alt+cmd+esc", "alt+cmd+esc+shift", "cmd+q+shift", "alt+cmd+q+shift"]);
export function isEndingKey(act: Act, { effect }: Probe): boolean {
  const keys = act.verb === "key" ? parseKeys(act.keys) : null;
  return !!keys && (ENDING_KEYS.has([...keys.mods, keys.key].sort().join("+")) || ENDING_RE.test(tidy(effect ?? "")));
}

const ARROWS = new Set(["up", "down", "left", "right"]);
/** The keys that only show another program, window, desktop or Spotlight, or move the keys there. */
export function isSwitchKey(act: Act): boolean {
  const keys = act.verb === "key" ? parseKeys(act.keys) : null;
  if (!keys) return false;
  const { mods, key } = keys, held = mods.filter((m) => m !== "shift").join();
  if (held === "cmd") return key === "tab" || key === "`" || (key === "space" && mods.length === 1);
  return (mods.join() === "ctrl" && ARROWS.has(key)) || (mods.join() === "fn" && key === "f11");
}

/** A program known by name, a folder, or a file that runs nothing: what it opens can be judged. */
export const opensKnown = (o: Opens | undefined): boolean =>
  !!o && !o.runs && (o.kind === "folder" || (o.kind === "file" && !runsByName(o.app ?? "")) || (o.kind === "program" && !!(o.app || o.bundleId)));
/** The same for an icon or row, whose own name counts too. */
const opensPlainly = (p: Probe): boolean => opensKnown(p.opens) && !(p.opens!.kind === "file" && [nameOf(p.target), ...(p.target.row ?? [])].some(runsByName));

/** What a click or Enter in Spotlight opens; null: it opens nothing, the general rules decide. */
function spotlightRule(act: Act, p: Probe): Verdict | null {
  const ask: Verdict = { ask: "enter", name: act.verb === "click" ? aboutOf(act, p.target) || "Enter" : "Enter" };
  if (act.verb === "key") {
    const { mods, key } = parseKeys(act.keys)!;
    if (key !== "enter") return null;
    return !mods.length && act.times === undefined && act.ms === undefined && opensKnown(p.opens) ? { go: true } : ask;
  }
  if (act.verb === "type" || act.verb === "fill") return NEWLINE_RE.test(act.text) ? ask : null; // the row it would open is not there yet
  if (act.verb !== "click" || !p.opens) return null;
  return isPlainClick(act) && !act.hold?.length && opensPlainly(p) ? { go: true } : ask;
}

/** The parts of Control Centre that change nothing but what the owner hears and sees at once. */
const HARMLESS_IDS = new Set(["sound", "volume", "brightness", "playing", "nowplaying"]);
/** These count only as the whole id: `airplay-play` or an arrow's `forward` is something else. */
const PLAYER_IDS = new Set(["play", "pause", "forward", "backward"]);
/** Words that only say how it is drawn: `…-volume-slider`, `play.fill`. */
const DRAWN_AS = new Set(["slider", "fill"]);
const isHarmlessId = (id: string | undefined): boolean => {
  const words = lower(id).split(/[^\p{L}]+/u).filter(Boolean);
  const [first = "", ...rest] = words;
  if (PLAYER_IDS.has(first) && (!rest.length || rest.join() === "fill")) return true;
  if (DRAWN_AS.has(words.at(-1) ?? "")) words.pop();
  return HARMLESS_IDS.has(words.at(-1) ?? "");
};

/** By id, as the names are in the language of the Mac. */
function controlCentreRule(act: Act, p: Probe): Verdict | null {
  if (act.verb === "key" && parseKeys(act.keys)?.key === "esc") return { go: true };
  const turns = (act.verb === "click" && isPlainClick(act) && !act.hold?.length) || act.verb === "set" || act.verb === "pick" || act.verb === "scroll";
  return turns && isHarmlessId(p.target.id) ? null : { ask: "protected-app", name: aboutOf(act, p.target) || p.app };
}

function dockIconRule(act: Act, p: Probe): Verdict | null {
  const name = aboutOf(act, p.target) || p.app;
  if (act.verb === "scroll") return null;
  if (act.verb === "click" && isMenuClick(act)) return { go: true };
  if (p.target.trash) return { ask: "delete", name };
  const plain = act.verb === "click" && isPlainClick(act) && !act.hold?.length;
  return plain && (opensPlainly(p) || p.opens?.kind === "other") ? { go: true } : { ask: "protected-app", name };
}

/** What ends a program or the owner's session, in a menu of the Dock or the menu bar. */
const ENDS_RE = /^(?:force quit|quit|keluar|paksa keluar|berhenti|paksa berhenti|hentikan|restart|mulai ulang|shut down|matikan|sleep|tidurkan|tidur|log ?out|lock screen|kunci layar)(?!\p{L})/iu;

/** The verdict of the place itself; null: the general rules decide. The caller has checked programs, passwords and yes keys. */
export function zoneRule(act: Act, p: Probe): Verdict | null {
  const t = p.target, bundle = lower(p.bundleId);
  if (inSpotlight(p)) return spotlightRule(act, p);
  if ((keysIn(p) === CONTROL_CENTRE_ID || bundle === CONTROL_CENTRE_ID) && !isMenuBarIcon(t)) return controlCentreRule(act, p);
  if (bundle === DOCK_ID && isDockIcon(t)) return dockIconRule(act, p);
  if (p.where !== "dock" && p.where !== "menubar") return null;
  const name = aboutOf(act, t);
  if (act.verb !== "scroll" && ENDS_RE.test(name)) return { ask: "protected-app", name };
  return p.where === "menubar" && isMenuBarIcon(t) && name === "Apple" ? { ask: "protected-app", name } : null;
}

/** What stands in a name's place where the name is a notification's text or a window's title: neither is shown or kept anywhere. */
export function unsaid({ where, target }: Probe): string | undefined {
  if (where === "notifications" && kind(target.role) !== "button") return "a notification";
  return where === "dock" && kind(target.subrole) === "minimizedwindowdockitem" ? "a window" : undefined;
}
/** The same for the end of a drag in another place: there only the program is said. */
export const isUnsaidEnd = (to: Target, end: Front): boolean =>
  kind(to.role) === "window" || kind(to.subrole) === "minimizedwindowdockitem" || lower(end.bundleId) === NOTIFICATIONS_ID || (!!tidy(end.title) && tidy(to.name) === tidy(end.title));
