import { useEffect, useSyncExternalStore } from "react";
import { goToTerminal } from "./terminal.goto.ts";
import { terminalWindowHref, type TerminalAddress } from "./terminal.window.address.ts";
import { LET_GO_MS, LOCK_PREFIX, readTerminalMessage, TERMINAL_CHANNEL, terminalLock, type TerminalMessage } from "./terminal.window.ts";

// The dashboard's side of a terminal's own window (docs/plans/terminal-window-screen-t2598.md, Rules): which terminals are in one,
// and opening it, bringing it to the front and taking it back. The Web Lock alone says who has a terminal; the messages only
// make it quicker and tell what the person asked for.

/** How long a window may take to say that it has the terminal; until then a second press opens nothing. */
export const OPEN_MS = 5_000;
const MIN_WIDTH = 640;
const MIN_HEIGHT = 400;

export interface Size { w: number; h: number }
type Win = Pick<Window, "closed" | "focus" | "close"> & { location: Pick<Location, "href"> };
export interface WindowsEnv {
  /** Missing in a browser without Web Locks, and on a page that is not secure: no terminal can be moved then. */
  locks?: Pick<LockManager, "request" | "query">;
  channel?: Pick<BroadcastChannel, "postMessage" | "addEventListener">;
  open: (url: string, name: string, features?: string) => Win | null;
  screen: () => Size;
  /** The person asked for this terminal back: show it with the keyboard in it. */
  returned: (shell: string) => void;
  openMs?: number;
  letGoMs?: number;
}

const windowName = (shell: string): string => `cm-term-${shell}`;
const within = (px: number, min: number, max: number): number => Math.round(Math.min(Math.max(px, min), max));

/** The terminals of this browser that are in a window of their own. */
export function createTerminalWindows(env: WindowsEnv) {
  const { locks, channel, openMs = OPEN_MS, letGoMs = LET_GO_MS } = env;
  /** Lock names; a new set at each change. */
  let away: ReadonlySet<string> = new Set();
  const refs = new Map<string, Win>();
  /** Asked to open, not here yet. */
  const opening = new Map<string, ReturnType<typeof setTimeout>>();
  /** Asked back by the person, still held. */
  const asked = new Set<string>();
  /** Just let go. The window's own word that he pressed "Back to the dashboard" may come after its lock is free. */
  const left = new Set<string>();
  /** The projects on this page, each with how many parts of it look. */
  const roots = new Map<string, number>();
  const listeners = new Set<() => void>();

  const set = (name: string, on: boolean) => {
    const next = new Set(away);
    if (on) next.add(name); else next.delete(name);
    away = next;
    for (const f of [...listeners]) f();
  };
  const settled = (name: string) => { clearTimeout(opening.get(name)); opening.delete(name); };
  const giveFocus = ({ root, shell }: TerminalAddress) => { if (roots.has(root)) env.returned(shell); };
  const addressOf = (name: string): TerminalAddress => {
    const at = name.lastIndexOf(":");
    return { root: name.slice(LOCK_PREFIX.length, at), shell: name.slice(at + 1) };
  };

  /** Waits until the window is gone, however it ended. */
  async function follow(name: string): Promise<void> {
    if (!locks || away.has(name)) return;
    set(name, true);
    try {
      // Shared: every dashboard of this browser waits at once. Another window that waits too gets the terminal next, so it stays away.
      while (await locks.request(name, { mode: "shared" }, async () => (await locks.query()).pending?.some((l) => l.name === name && l.mode === "exclusive")));
    } catch (err) {
      console.warn(`terminal window: wait for the lock ${name}: ${String(err)}`); // the terminal is shown here again: never one that nobody shows
    }
    refs.delete(name);
    left.add(name);
    setTimeout(() => left.delete(name), letGoMs);
    set(name, false);
    if (asked.delete(name)) giveFocus(addressOf(name));
  }

  channel?.addEventListener("message", (e) => {
    const m = readTerminalMessage(e.data);
    if (!m) return;
    const name = terminalLock(m);
    if (m.type === "here") {
      settled(name);
      asked.delete(name); // it went to another window
      void follow(name);
    } else if (m.type === "back") {
      if (away.has(name)) asked.add(name); else if (left.delete(name)) giveFocus(m);
    }
  });
  const say = (type: TerminalMessage["type"], address: TerminalAddress) => channel?.postMessage({ type, ...address } satisfies TerminalMessage);

  /** Settled once the windows that were there before this page are known. */
  const ready: Promise<void> = !locks ? Promise.resolve() : locks.query().then(
    ({ held }) => { for (const l of held ?? []) if (l.mode === "exclusive" && l.name?.startsWith(LOCK_PREFIX)) void follow(l.name); },
    (err: unknown) => console.warn(`terminal window: read the locks: ${String(err)}`),
  );

  /** Brings the terminal's window to the front; false when it has none. Only right in a click or key press. */
  function show(address: TerminalAddress): boolean {
    const name = terminalLock(address);
    if (!away.has(name)) return false;
    let win = refs.get(name);
    if (!win || win.closed) {
      win = env.open("", windowName(address.shell)) ?? undefined; // finds the window this page opened before it was reloaded
      if (win?.location.href === "about:blank") { win.close(); win = undefined; } // another page opened it, so the name found nothing
    }
    if (win) { refs.set(name, win); win.focus(); } else say("show", address);
    return true;
  }

  return {
    /** Whether a terminal can be moved at all. */
    works: !!locks,
    ready,
    away: (): ReadonlySet<string> => away,
    on: (f: () => void) => { listeners.add(f); return () => void listeners.delete(f); },
    /** This page shows the project `root`, until the returned function is called. */
    look(root: string): () => void {
      roots.set(root, (roots.get(root) ?? 0) + 1);
      return () => { const n = roots.get(root)! - 1; if (n) roots.set(root, n); else roots.delete(root); };
    },
    show,
    /** Moves the terminal to a window as large as its part. In the click itself, before anything is awaited, or the browser blocks it. */
    open(address: TerminalAddress, part: Size): "blocked" | "opened" {
      const name = terminalLock(address);
      if (show(address)) return "opened";
      const coming = opening.has(name) ? refs.get(name) : undefined;
      if (coming && !coming.closed) { coming.focus(); return "opened"; }
      settled(name);
      const { w, h } = env.screen();
      const size = `width=${within(part.w, MIN_WIDTH, w)},height=${within(part.h, MIN_HEIGHT, h)}`;
      const win = env.open(terminalWindowHref(address), windowName(address.shell), `popup,${size}`);
      if (!win || win.closed) return "blocked";
      refs.set(name, win);
      opening.set(name, setTimeout(() => opening.delete(name), openMs)); // its `here` alone moves the terminal
      return "opened";
    },
    /** Takes the terminal back with the keyboard in it. A window that does not answer loses it. */
    bringBack(address: TerminalAddress): void {
      const name = terminalLock(address);
      if (!locks || !away.has(name) || asked.has(name)) return;
      asked.add(name);
      say("back", address);
      setTimeout(() => {
        if (!asked.has(name)) return;
        refs.get(name)?.close();
        locks.request(name, { steal: true }, () => {}).catch((err: unknown) => console.warn(`terminal window: take the lock ${name}: ${String(err)}`));
      }, letGoMs);
    },
  };
}
export type TerminalWindows = ReturnType<typeof createTerminalWindows>;

let own: TerminalWindows | undefined;
/** This page's, made at the first use. */
export const terminalWindows = (): TerminalWindows => (own ??= createTerminalWindows({
  locks: navigator.locks,
  channel: navigator.locks && new BroadcastChannel(TERMINAL_CHANNEL),
  open: (url, name, features) => window.open(url, name, features),
  screen: () => ({ w: screen.availWidth, h: screen.availHeight }),
  returned: goToTerminal,
}));

/** Which terminals of the project `root` are in a window of their own; the component is drawn again when that changes. */
export function useAwayTerminals(root: string): (shell: string) => boolean {
  const windows = terminalWindows();
  const names = useSyncExternalStore(windows.on, windows.away);
  useEffect(() => windows.look(root), [windows, root]);
  return (shell) => names.has(terminalLock({ root, shell }));
}
