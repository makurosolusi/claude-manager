import { aboutOf, isMenuClick, isTextField, nameOf, parseKeys } from "./desktop.gate.ts";
import type { Act, Probe, Verdict } from "./desktop.types.ts";
import { tidy } from "./desktop.words.ts";
import { protectedApp } from "./desktop.programs.ts";
import { DOCK_ID, FINDER_ID, isDockIcon, isMenuItem, isTab, keysIn } from "./desktop.zones.ts";

// Opening a file that runs or installs something: a script, an installer, or one nobody can name. Pure, as desktop.gate.ts.

/** What macOS runs or installs once it is opened, and links to a file or a server. */
const RUNS_RE = /\.(?:pkg|mpkg|command|tool|terminal|workflow|scpt|scptd|applescript|jar|mobileconfig|prefpane|fileloc|inetloc)$/i;
/** Scripts only a shell runs. As a link it is a page or a download: "main.py" on GitHub, "allegro.pl". */
const SCRIPT_RE = /\.(?:sh|zsh|bash|csh|ksh|tcsh|py|rb|pl)$/i;
export const runsByName = (name: string): boolean => RUNS_RE.test(tidy(name)) || SCRIPT_RE.test(tidy(name));
/** Where one click on such a name only chooses it or places the caret. */
const PLAIN_ROLES = /^(?:ax)?(?:row|cell|statictext)$/i;
const OPEN_RE = /^(?:(?:always|selalu) )?(?:open|buka)(?!\p{L})/iu;

const OPEN_WITH_RE = /^(?:open|buka) (?:with|dengan) (.+)$/iu;
/** "Open with Preview" in Quick Look: a button that opens the file shown, whose name is the window's title. */
const isLookButton = (act: Act, p: Probe): boolean =>
  act.verb === "click" && !isMenuClick(act) && keysIn(p) === FINDER_ID && /^(?:ax)?(?:menu|popup)?button$/i.test(p.target.role) && OPEN_RE.test(nameOf(p.target));
/** What lies in an open stack of the Dock: one click opens it. */
const isInStack = (act: Act, p: Probe): boolean =>
  act.verb === "click" && !isMenuClick(act) && p.bundleId.toLowerCase() === DOCK_ID && !isDockIcon(p.target) && !isMenuItem(p.target);

/** Whether this opens what is selected in Finder, or what it clicks on twice. In "Open With" the item itself is only a program's name. */
function opensItem(act: Act, p: Probe): boolean {
  if (act.verb === "choose") return act.path.slice(1).some((name) => OPEN_RE.test(tidy(name)));
  if (act.verb === "key") {
    const { mods, key } = parseKeys(act.keys)!;
    return mods.includes("cmd") && (key === "o" || key === "down");
  }
  if (act.verb !== "click") return false;
  // The helper says what a menu item opens only when it, or the menu it lies in, says "Open".
  return isMenuItem(p.target) || isLookButton(act, p) || isInStack(act, p) || ((act.count ?? 1) >= 2 && !isMenuClick(act));
}

/** Null: it opens nothing that runs. The caller has checked programs, passwords, yes keys and macOS's own places. */
export function startRule(act: Act, p: Probe): Verdict | null {
  const { target: t, opens } = p;
  if (opens?.runs && opensItem(act, p)) return { ask: "install", name: tidy(opens.app ?? "") || aboutOf(act, t) || p.app };
  if (isLookButton(act, p)) {
    const app = OPEN_WITH_RE.exec(nameOf(t))?.[1];
    if (runsByName(p.title) || (app && protectedApp("", app))) return { ask: "install", name: nameOf(t) };
  }
  // Nobody could tell what it is.
  if (isInStack(act, p) && opens?.kind === "other") return { ask: "install", name: nameOf(t) || p.app };
  const single = act.verb === "click" && (act.count ?? 1) < 2, inFinder = keysIn(p) === FINDER_ID;
  // By its name, also while the helper does not say what it opens. Outside Finder one click opens: a browser's list of downloads.
  if (act.verb !== "click" || isMenuClick(act) || isTab(t) || (isTextField(t) && !(inFinder && !single)) || opens?.kind === "folder" || opens?.kind === "program") return null;
  if (single && inFinder) return null;
  const isPage = /^(?:ax)?link$/i.test(t.role) || (single && !isInStack(act, p) && PLAIN_ROLES.test(t.role));
  const name = [nameOf(t), ...(t.row ?? []).map(tidy)].find((s) => RUNS_RE.test(s) || (!isPage && SCRIPT_RE.test(s)));
  return name ? { ask: "install", name } : null;
}
