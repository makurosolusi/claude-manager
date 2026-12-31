import { existsSync, readdirSync, readlinkSync } from "node:fs";
import { home } from "../app.paths.ts";
import { isMenuClick, isTextField, nameOf, NEWLINE_RE, parseKeys } from "./desktop.gate.ts";
import { fileMayLeave } from "./desktop.leaves.ts";
import type { Act, Probe, Verdict } from "./desktop.types.ts";
import { tidy } from "./desktop.words.ts";
import { FINDER_ID, isMenuItem, keysIn } from "./desktop.zones.ts";

// Where a file given to an Open or Save window, or put into a folder of Finder, lies. Judged by the path as text: links are not followed, but for the
// start disk's own name in /Volumes. Pure but for that and the home folder.

const OURS = ["/.claude", "/.claude-manager"];
/** Outside the home folder, as `plain` writes them: without /private. */
const FREE = ["/volumes", "/tmp", "/var/folders"];
/** In ~/Library: iCloud Drive and the other clouds. */
const CLOUDS = ["/library/mobile documents", "/library/cloudstorage"];

const isIn = (path: string, dirs: string[]): boolean => dirs.some((d) => path === d || path.startsWith(`${d}/`));

const fold = (s: string): string => s.normalize("NFC").toLowerCase().normalize("NFC");
/** Whether /Volumes/<name> is only a link to /. Read in /Volumes itself, so a network disk that does not answer is not waited for. */
const isStartDisk = (name: string): boolean =>
  existsSync("/Volumes") && readdirSync("/Volumes", { withFileTypes: true }).some((e) => e.isSymbolicLink() && fold(e.name) === name && readlinkSync(`/Volumes/${e.name}`) === "/");

/** From /, without "." and ".." and double slashes, in lower case and without the other names macOS has for the same place. */
function plain(path: string, isStart: (name: string) => boolean): string {
  const parts: string[] = [];
  for (const part of fold(path.replace(/\p{Default_Ignorable_Code_Point}/gu, "")).split("/")) {
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
    if (parts.length === 2 && parts[0] === "volumes" && isStart(parts[1]!)) parts.length = 0; // here already: ".." after it leads to /
  }
  const all = `/${parts.join("/")}`, there = all.replace(/^\/system\/volumes\/data(?=\/)/, "");
  if (there !== all) return plain(there, isStart);
  return all.replace(/^\/private(?=\/(?:tmp|var)(?:\/|$))/, "");
}

/** never: the settings of Claude Code and claude-manager. ask: a place that programs read or run by themselves, such as ~/Library or ~/.ssh. */
export function pathRule(path: string, isStart = isStartDisk): "never" | "ask" | "go" {
  const own = plain(home(), isStart);
  let p = plain(path.replace(/^~(?=\/|$)/, () => home()), isStart);
  // Another disk can hold a home folder of the same name, such as a copy of this one.
  const onDisk = p.replace(/^\/volumes\/[^/]+(?=\/)/, "");
  if (isIn(onDisk, [own])) p = onDisk;
  const inHome = isIn(p, [own]);
  const rest = inHome ? p.slice(own.length) : p;
  if (inHome && isIn(rest, OURS)) return "never";
  if (rest.includes("/.")) return "ask";
  if (inHome) return isIn(rest, ["/library"]) && !isIn(rest, CLOUDS) ? "ask" : "go";
  return isIn(p, FREE) ? "go" : "ask";
}

// ---- the same done by hand ----

const PATH_BY_HAND = 'A path is not typed or pasted in an Open or Save window. Give it whole in one step: file "~/Documents/a.pdf".';
const PASTE_RE = /^(?:paste|tempel)(?!\p{L})/iu;
const MOVE_RE = /^(?:move|pindahkan)\b.*\b(?:here|ke sini)$/iu;
/** The menu items a step names or presses, and that of its shortcut. */
const itemsOf = (act: Act, p: Probe): string[] =>
  [...(act.verb === "choose" ? act.path : act.verb === "click" && isMenuItem(p.target) ? [nameOf(p.target)] : []), p.effect ?? ""].map(tidy);
export const pastes = (act: Act, p: Probe): boolean => {
  const keys = act.verb === "key" ? parseKeys(act.keys) : null;
  return (!!keys && keys.key === "v" && keys.mods.includes("cmd")) || itemsOf(act, p).some((s) => PASTE_RE.test(s));
};

/** Why this step is refused in an Open or Save window: it brings a path that no question would show. */
export function pathByHand(act: Act, p: Probe): string | null {
  if (!p.panel) return null;
  if (pastes(act, p)) return PATH_BY_HAND;
  if (act.verb === "type" || act.verb === "fill") return act.text.includes("/") || /^\s*~/.test(act.text) ? PATH_BY_HAND : null;
  if (act.verb !== "key") return null;
  const { mods, key } = parseKeys(act.keys)!, held = mods.filter((m) => m !== "shift");
  if (!held.length) return key === "/" || key === "~" || (key === "`" && mods.length > 0) ? PATH_BY_HAND : null;
  return held.join() === "cmd" && mods.length === 2 && ["g", ".", ">"].includes(key) ? PATH_BY_HAND : null; // "Go to Folder" and hidden files
}

const isSearch = ({ role, subrole }: Probe["target"]): boolean => /^(?:ax)?searchfield$/i.test(subrole) || /^(?:ax)?searchfield$/i.test(role);
const isHidden = (name: string): boolean => /^\.[^.]/.test(name) || /^(?:library|perpustakaan|pustaka)$/i.test(name);

/** Whether this gives the program what is chosen there, as `file` does at its end. */
export function answers(act: Act, p: Probe): boolean {
  const { target: t, panel, opens } = p;
  if (act.verb === "type" || act.verb === "fill") return NEWLINE_RE.test(act.text);
  if (act.verb === "key") {
    const { mods, key } = parseKeys(act.keys)!;
    return key === "enter" || (key === "space" && isOwn(p)) || (mods.includes("cmd") && (key === "o" || (key === "down" && opens?.kind !== "folder")));
  }
  if (act.verb !== "click" || isMenuClick(act)) return false;
  return isOwn(p) || ((act.count ?? 1) >= 2 && opens?.kind !== "folder" && !isSearch(t) && !(panel!.kind === "save" && isTextField(t)));
}
/** By its name too: an older helper does not say that it is the panel's own button. While nobody knows what that is called, any button may be it. */
const isOwn = ({ target: t, panel }: Probe): boolean => !!panel!.own || (/^(?:ax)?button$/i.test(t.role) && [nameOf(t), ""].includes(tidy(panel!.button)));
/** The folder a Save window saves into, among the values of its other pop-ups. Read by this rule alone, so checked here. */
function foldersOf({ panel }: Probe): string[] {
  const folders: unknown = panel!.folders;
  if (folders === undefined) return [];
  if (!Array.isArray(folders) || !folders.every((f) => typeof f === "string")) throw new Error("desktop probe: unreadable folder of a Save window");
  return folders.map(tidy);
}

/** What is done by hand in an Open or Save window is judged as `file` is. Null: the general rules decide. */
export function panelRule(act: Act, p: Probe): Verdict | null {
  const { target: t, panel, paths = [] } = p;
  if (!panel) return null;
  const given = answers(act, p);
  if (given && panel.kind === "open" && fileMayLeave(p)) return { ask: "send", name: p.app };
  if (given && panel.kind === "save" && (foldersOf(p).some(isStartFolder) || panel.foldersCut)) return { ask: "protected-app", name: p.app };
  const names = act.verb === "choose" ? act.path.slice(-1) : act.verb === "pick" ? act.rows
    : (act.verb === "click" && !isMenuClick(act)) || given ? [nameOf(t), ...(t.row ?? [])] : [];
  // A path that goes without a question may lie in ~/Library, as iCloud Drive does.
  const inHidden = paths.some((path) => pathRule(path) !== "go" && path.split("/").some(isHidden));
  if (inHidden || names.map(tidy).some(isHidden)) return { ask: "protected-app", name: p.app };
  if ((act.verb === "type" || act.verb === "fill") && /^\s*\.[^.]/.test(act.text) && !isSearch(t)) return { ask: "protected-app", name: p.app };
  return null;
}

/** Folders whose files programs or macOS run by themselves, or that are hidden. */
const isStartFolder = (name: string): boolean => isHidden(name) || /^(?:launchagents|launchdaemons|startupitems)$/i.test(name);

/** Where a paste, a move or a drop in Finder puts the files: by the folder's path, or by its name while the helper does not tell it. */
export function intoRule(act: Act, p: Probe): "never" | "ask" | "go" {
  const isDrop = act.verb === "drag" && (p.end?.bundleId ?? p.bundleId).toLowerCase() === FINDER_ID;
  const isMove = (act.verb === "key" && /^(?:alt\+cmd|cmd\+alt)$/.test(parseKeys(act.keys)!.mods.join("+")) && parseKeys(act.keys)!.key === "v") || itemsOf(act, p).some((s) => MOVE_RE.test(s));
  const isPaste = keysIn(p) === FINDER_ID && (isMove || (pastes(act, p) && (p.pastes === "files" || !isTextField(p.target))));
  if (!isDrop && !isPaste) return "go";
  if (p.paths?.length) {
    const found = p.paths.map((path) => pathRule(path));
    return found.find((r) => r === "never") ?? found.find((r) => r === "ask") ?? "go";
  }
  const title = (isDrop && p.end ? p.end.title : p.title).split("/").at(-1)!;
  return [title, ...(isDrop && p.to ? [nameOf(p.to), ...(p.to.row ?? [])] : [])].map(tidy).some(isStartFolder) ? "ask" : "go";
}
