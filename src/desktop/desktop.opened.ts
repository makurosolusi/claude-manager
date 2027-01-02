import { parseKeys } from "./desktop.gate.ts";
import type { Act, Step, StepAct } from "./desktop.types.ts";
import { tidy } from "./desktop.words.ts";

// What each chat opened itself, and what of it may be closed again. Pure: no clock, no effects.

/**
 * `his`: the owner used it, or somebody else may have. `start`: it came with the start of its program. Text may be dropped only when the
 * window is shown to hold nothing of the owner, by `made` (the agent's own step to open a window made it) or by `empty` (however it came:
 * nothing was in it directly before the agent's first step there, and no tab was opened in it), and `sure`: since then the owner's hand
 * was watched without a gap and no other agent worked in it. `young`: an agent's list started its program, which may bring back a draft of
 * the owner late, in the very step that should open a window. Then one window too many turns up, and that takes `made` away.
 * `decided`: the agent wanted its text there gone (release --close) and it stays all the same. `noted`: its chat was reminded of it.
 * `past`: "named": the agent's last release named its text. "before": a step came after that, so it belongs to earlier work.
 */
export interface Opened { agent: string; kind: "window" | "tab"; pid: number; bundleId: string; app: string;
  windowId: number; title: string; wrote: boolean; his: boolean; start: boolean; told: boolean; made: boolean; sure: boolean; young: boolean; empty: boolean; decided?: boolean; noted?: boolean; past?: "named" | "before" }
export interface Now { frontId: number | null; titles: { id: number; title: string }[]; protectedApp: boolean }

const BLANK = new Set(["untitled", "start page", "new tab", "favorites", "tanpa judul", "halaman awal", "tab baru"]);
/** macOS puts it on a window with unsaved changes. */
export const unedited = (title: string): string => tidy(title).replace(/\s*— Edited$/i, "");
export const isEdited = (title: string): boolean => unedited(title) !== tidy(title);

export const isBlank = (title: string): boolean => BLANK.has(unedited(title).replace(/\s+\d+$/, "").toLowerCase());

/** Only here a text area that reads "" has nothing in it: web and code editors keep an empty hidden one beside the real text, and a read that failed says "" too. */
const READS_TRUE = new Set(["com.apple.textedit"]);
export const readsTrue = (bundleId: string): boolean => READS_TRUE.has(bundleId.toLowerCase());

/** In "bbc.co.uk" the name stands before two endings. */
const SECOND_LEVEL = new Set(["co", "com", "net", "org", "ac", "or", "go", "web"]);

/** "youtube" for a bare address of a site's front page; null for anything else, also a subdomain other than www. */
export function siteOf(text: string): string | null {
  const host = text.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/$/, "").replace(/^www\./, "");
  if (!/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/.test(host)) return null;
  const labels = host.split(".");
  return labels.length === 2 || (labels.length === 3 && SECOND_LEVEL.has(labels[1]!)) ? labels[0]! : null;
}

/** What this step makes when it works: a new tab, a new window, or neither. */
export function opener(act: Act | StepAct): "tab" | "window" | null {
  if (act.verb === "key") {
    const pressed = parseKeys(act.keys);
    if (pressed?.mods.join() !== "cmd") return null;
    return pressed.key === "t" ? "tab" : pressed.key === "n" ? "window" : null;
  }
  if (act.verb !== "choose") return null;
  const item = tidy(act.path.at(-1) ?? "").toLowerCase();
  if (item === "new tab") return "tab";
  return item === "new window" || item === "new" ? "window" : null;
}

const keysOf = (step: Step) => (step.do === "act" && step.act.verb === "key" ? parseKeys(step.act.keys) : null);
const isEnter = (step: Step | undefined): boolean => !!step && !step.place && keysOf(step)?.key === "enter" && !keysOf(step)!.mods.length;
/** The tab in front stays the same one through these, so a new title is that of its new page. */
export function staysInTab(step: Step): boolean {
  if (step.do !== "act") return step.do !== "draw";
  const { act } = step;
  return act.verb === "type" || act.verb === "fill" || act.verb === "scroll" || isEnter(step) || (act.verb === "key" && act.keys.toLowerCase() === "cmd+l");
}
/** This step may put text or lines of its own into the window. */
export function writes(step: Step): boolean {
  if (step.do !== "act") return step.do === "draw";
  if (step.act.verb === "type" || step.act.verb === "fill") return true;
  const pressed = keysOf(step);
  if (!pressed) return false;
  return pressed.mods.join() === "cmd" ? pressed.key === "v" : pressed.key.length === 1 && !pressed.mods.includes("cmd") && !pressed.mods.includes("ctrl");
}
/** The site that the two steps after a new tab go to. */
export function siteAhead([address, enter]: Step[]): string | null {
  if (address?.do !== "act" || address.place || (address.act.verb !== "type" && address.act.verb !== "fill")) return null;
  return isEnter(enter) ? siteOf(address.act.text) : null;
}

/** Everything speaks for dropping the text in it: a missing proof means no. */
export const mayDrop = (e: Opened): boolean => e.kind === "window" && e.wrote && (e.made || e.empty) && e.sure && !e.his;

/** "discard": close it and drop the text the agent typed there. "close": in the ordinary way; when it asks to save, it stays. */
export function plan(entry: Opened, now: Now, close: boolean): "close" | "discard" | "keep" {
  if (entry.his || now.protectedApp) return "keep";
  const found = now.titles.filter((t) => (entry.kind === "tab" ? !!entry.title && t.title === entry.title : t.id === entry.windowId));
  if (found.length !== 1) return "keep";
  if (now.frontId === entry.windowId && !close) return "keep";
  if (entry.start && !isBlank(found[0]!.title)) return "keep";
  if (!entry.wrote) return "close";
  if (!close) return "keep";
  return mayDrop(entry) ? "discard" : "close";
}

export function createOpened() {
  const entries: Opened[] = [];
  /** The window the last step was in, or the one in front at the last sample. */
  let front: number | null = null;
  const inWindow = (windowId: number) => entries.filter((e) => e.windowId === windowId);
  return {
    /** A step made this. A window already listed for the agent is kept as it is; every tab is its own. */
    add(entry: Opened): void {
      front = entry.windowId;
      const known = (e: Opened) => e.agent === entry.agent && e.kind === entry.kind && e.pid === entry.pid && e.windowId === entry.windowId;
      if (entry.kind === "tab" || !entries.some(known)) entries.push({ ...entry });
    },
    of: (agent: string): Opened[] => entries.filter((e) => e.agent === agent),
    /** Every agent's, oldest first; `inWindow`: those of one window. */
    all: (): Opened[] => [...entries],
    inWindow,
    drop(entry: Opened): void {
      const at = entries.indexOf(entry);
      if (at >= 0) entries.splice(at, 1);
    },
    /** A step typed or drew in this window. */
    wrote(windowId: number): void {
      front = windowId;
      for (const e of inWindow(windowId)) Object.assign(e, { wrote: true, decided: false }); // new text, a new decision
    },
    /** The title a step saw. It names the newest entry of the window; a changed one means saved, or a page loaded. */
    titled(windowId: number, title: string): void {
      front = windowId;
      const entry = inWindow(windowId).at(-1);
      if (!entry || !title) return;
      if (entry.title && unedited(entry.title) !== unedited(title)) entry.wrote = entry.empty = false;
      entry.title = title;
    },
    /** A look between steps. The owner's: in front while his hand is active (`paused`), or there without a step. */
    sample(frontId: number | null, paused: boolean): void {
      if (frontId === null) return;
      if (paused || frontId !== front) for (const e of inWindow(frontId)) e.his = true;
      front = frontId;
    },
    /** For a time nobody can say what the owner did. */
    unwatched(): void {
      for (const e of entries) e.sure = false;
    },
    /** A window of this program turned up that no step opened, so nobody can say which one a step did open. */
    extra(pid: number): void {
      for (const e of entries) if (e.young && e.pid === pid) e.made = false;
    },
    /** Another agent worked in this window; null: somewhere in this program, or, without `pid`, in any. */
    others(agent: string, windowId: number | null, pid: number | null): void {
      for (const e of entries) {
        if (e.agent === agent) continue;
        if (windowId !== null) e.his ||= e.windowId === windowId;
        else if (pid === null || e.pid === pid) e.sure = false;
      }
    },
    size: (): number => entries.length,
  };
}
