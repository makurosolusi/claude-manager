import { aboutOf, isMenuClick, isTextField, nameOf, parseKeys } from "./desktop.gate.ts";
import type { Act, Probe, Verdict } from "./desktop.types.ts";
import { tidy } from "./desktop.words.ts";
import { FINDER_ID, isMenuItem, keysIn } from "./desktop.zones.ts";

// Opening a file that runs or installs something: a script, an installer, or one nobody can name. Pure, as desktop.gate.ts.

/** What macOS runs or installs once it is opened, and links to a file or a server. */
const RUNS_RE = /\.(?:pkg|mpkg|command|tool|terminal|workflow|scpt|scptd|applescript|jar|mobileconfig|prefpane|fileloc|inetloc)$/i;
/** Scripts only a shell runs. As a link it is a page or a download: "main.py" on GitHub, "allegro.pl". */
const SCRIPT_RE = /\.(?:sh|zsh|bash|csh|ksh|tcsh|py|rb|pl)$/i;
const OPEN_RE = /^(?:(?:always|selalu) )?(?:open|buka)(?!\p{L})/iu;

/** Whether this opens what is selected in Finder, or what it clicks on twice. In "Open With" the item itself is only a program's name. */
function opensItem(act: Act, p: Probe): boolean {
  if (act.verb === "choose") return act.path.slice(1).some((name) => OPEN_RE.test(tidy(name)));
  if (act.verb === "key") {
    const { mods, key } = parseKeys(act.keys)!;
    return mods.includes("cmd") && (key === "o" || key === "down");
  }
  if (act.verb !== "click") return false;
  // The helper says what a menu item opens only when it, or the menu it lies in, says "Open".
  return isMenuItem(p.target) || ((act.count ?? 1) >= 2 && !isMenuClick(act));
}

/** Null: it opens nothing that runs. The caller has checked programs, passwords, yes keys and macOS's own places. */
export function startRule(act: Act, p: Probe): Verdict | null {
  const { target: t, opens } = p;
  if (opens?.runs && opensItem(act, p) && !(act.verb === "click" && isTextField(t))) return { ask: "install", name: tidy(opens.app ?? "") || aboutOf(act, t) || p.app };
  // By its name, also while the helper does not say what it opens. Outside Finder one click opens: a browser's list of downloads.
  if (act.verb !== "click" || isMenuClick(act) || isTextField(t) || opens?.kind === "folder" || opens?.kind === "program") return null;
  if ((act.count ?? 1) < 2 && keysIn(p) === FINDER_ID) return null;
  const isLink = /^(?:ax)?link$/i.test(t.role);
  const name = [nameOf(t), ...(t.row ?? []).map(tidy)].find((s) => RUNS_RE.test(s) || (!isLink && SCRIPT_RE.test(s)));
  return name ? { ask: "install", name } : null;
}
