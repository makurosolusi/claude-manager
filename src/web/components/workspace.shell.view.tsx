import { useEffect, useRef, type CSSProperties } from "react";
import type { Terminal } from "@xterm/xterm";
import { themeFromTokens, TERM_FONT, RESIZE_DEBOUNCE_MS } from "@/components/manager.session.terminal.ts";
import { cn } from "@/lib/cn.ts";
import { bytesToB64, inputChunks } from "@/lib/managers.term.ts";
import type { ManagersSocket } from "@/lib/managers.socket.ts";
import { fitGrid, measureCell } from "@/lib/terminal.fit.ts";
import { isMacPlatform, terminalKeyBytes } from "@/lib/terminal.keys.ts";
import { feed, Live, putLive, RESET } from "@/lib/terminal.live.ts";
import type { ShellInfo } from "@/lib/workspace.shells.ts";
import { XTERM_URL } from "../../server/xterm.asset.ts";
import { words } from "../../lang/lang.ts";

const SAY = words({ terminal: (title: string) => `Terminal ${title}` }, { terminal: (title) => `Terminal ${title}` });

/** The space around the text (`p-1.5`), not part of the grid: counted in, the last row and columns are cut off. */
const PAD_PX = 6;
/** The key code of a key the IME took. */
const IME_KEY = 229;

type Grid ={ cols: number; rows: number };
type LinkTerm = Grid & { buffer: { active: { type: string } }; resize(cols: number, rows: number): void; write(data: Uint8Array | string, done?: () => void): void };

/** The events in which xterm sends what the person does. Its answers to a program come from its parser, outside all of them. */
const PERSON = new Set(["keydown", "keypress", "input", "paste", "drop", "mousedown", "mouseup", "mousemove", "wheel", "touchstart", "touchmove", "touchend"]);

/** Tells what the person does in a terminal from what xterm says by itself. */
export function createHand(el: Pick<HTMLElement, "addEventListener" | "removeEventListener">, handled: () => { type: string } | undefined = () => window.event) {
  let acting = false;
  // xterm reads IME text from its box one timer after these events, so that timer runs between these two: `before` is set on the way down to the box, `after` on the way up.
  const isIme = (e: Event) => e.type === "compositionend" || (e as KeyboardEvent).keyCode === IME_KEY;
  const before = (e: Event) => { if (isIme(e)) setTimeout(() => (acting = true), 0); };
  const after = (e: Event) => { if (isIme(e)) setTimeout(() => (acting = false), 0); };
  const ime = ["compositionend", "keydown"] as const;
  for (const type of ime) { el.addEventListener(type, before, true); el.addEventListener(type, after); }
  return {
    acts: () => acting || PERSON.has(handled()?.type ?? ""),
    /** Runs `fn` as the person's own doing: a menu's paste comes after the clipboard was read, outside any event. */
    as(fn: () => void) {
      acting = true;
      try { fn(); } finally { acting = false; }
    },
    off() { for (const type of ime) { el.removeEventListener(type, before, true); el.removeEventListener(type, after); } },
  };
}

/** What one view sends to its shell. Only the view that holds the size types and resizes; the others draw the holder's size. */
export function createShellLink(o: { t: LinkTerm; socket: Pick<ManagersSocket, "shSend" | "shDrawn">; id: string; /** The person is doing something in this terminal right now. */ acts: () => boolean; isLog: () => boolean; /** Another window has this terminal: that one alone types and answers. */ away?: () => boolean; /** A page made for this terminal: it takes the size from whoever holds it when it opens. */ takes?: boolean; /** The size that fits the box, or null while hidden. */ grid: () => Grid | null; /** The browser tab is in front. */ visible: () => boolean; onMine: (mine: boolean) => void }) {
  const { t, socket, id } = o;
  let mine = true; // a host that never sends `sh.size` leaves it so
  let free = false; // nobody holds the size: the first view in front of somebody takes it
  let replaying = 0;
  let opening = true; // until the first `sh.size`
  const grid = () => (mine && !o.away?.() && (!free || o.visible()) ? o.grid() : null);
  const setMine = (on: boolean) => { mine = on; o.onMine(on); };
  const resize = (g: Grid, claim?: true) => socket.shSend({ type: "shresize", id, cols: g.cols, rows: g.rows, ...(claim ? { claim } : {}) });
  /** Fits the box; `force` sends the size even when it did not change (to take the hold). */
  const fit = (force = false, claim?: true) => {
    const g = grid();
    if (!g) return;
    const changed = g.cols !== t.cols || g.rows !== t.rows;
    if (changed) t.resize(g.cols, g.rows);
    if ((changed || force || free) && !o.isLog()) resize(g, claim);
    free = false;
  };
  /** The owner is using this view. */
  const claim = () => {
    if (mine || o.away?.()) return;
    setMine(true);
    fit(true, true);
  };
  return {
    /** The box changed, or the view came in front: also takes a size nobody holds. */
    fit: () => fit(),
    claim,
    input(data: Uint8Array | string) {
      // while a snapshot is replayed, what xterm emits by itself are answers to old requests: they must not reach the program
      if (o.isLog() || !mine || o.away?.() || (replaying && !o.acts())) return;
      for (const c of inputChunks(data)) socket.shSend({ type: "shin", id, data: bytesToB64(c) });
    },
    size(f: Grid & { holder: "you" | "other" | null }) {
      if (o.isLog()) return; // no process: every view fits its own box
      const take = opening && o.takes && f.holder === "other";
      opening = false;
      setMine(f.holder !== "other");
      free = f.holder === null;
      if (mine) fit();
      else if (f.cols > 0 && f.rows > 0) t.resize(f.cols, f.rows);
      if (take) claim(); // its xterm had the focus before this said who holds the size
    },
    snapshot(f: Grid & { data: string }) {
      t.write(RESET); // queued, not t.reset(): that runs at once, and a snapshot still waiting to be drawn would stay above this one
      if (f.cols > 0 && f.rows > 0) t.resize(f.cols, f.rows);
      replaying++;
      feed(socket, t, { id, data: f.data }, () => {
        replaying--;
        fit(); // the snapshot is at the PTY's size; the holder's box wins
        const g = !o.isLog() && t.buffer.active.type === "alternate" ? grid() : null;
        if (!g || g.cols !== f.cols || g.rows !== f.rows || g.rows < 2) return;
        resize({ cols: g.cols, rows: g.rows - 1 }); // a full-screen program draws again only when its size changes
        resize(g);
      });
    },
  };
}

/**
 * One shell's xterm. It stays mounted while another tab is shown, so scrollback survives. `useShells` watches the shell; this only asks
 * for its picture, and lets the Terminal card read it.
 * With `style` it is placed inside a `relative` box, so moving it to another pane changes a style and never the element; without, it
 * fills its flex column. Only the `focused` one takes the keyboard by itself; `onUse`: the owner clicked or focused it.
 */
export function ShellView({ socket, shell, shown: inPlace, focused = inPlace, away = false, takes, asked = null, style, onUse, onTerm, onMenu, onSelected }: {
  socket: ManagersSocket; shell: ShellInfo; shown: boolean; focused?: boolean; /** A window of its own has it: the text goes on out of sight, and nothing is sent. */ away?: boolean; /** The terminal's own window: it takes the size when it opens. */ takes?: boolean; /** A new object each time somebody asks for this terminal. */ asked?: object | null; style?: CSSProperties; onUse?: () => void;
  /** Its xterm once it is there, null when it goes. */ onTerm?: (id: string, t: Terminal | null) => void;
  onMenu: (at: { x: number; y: number }, t: Terminal) => void; onSelected: (text: string) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const cb = useRef({ onMenu, onSelected, onTerm });
  cb.current = { onMenu, onSelected, onTerm };
  const term = useRef<Terminal | null>(null);
  const fit = useRef<() => void>(() => {});
  const { id } = shell;
  const shown = inPlace && !away;
  const typing = inPlace && focused; // without `away`: a window that closes by itself moves no focus
  const typingNow = useRef(typing);
  typingNow.current = typing && !away;
  const awayRef = useRef(away);
  awayRef.current = away;
  const exited = shell.state === "exited";
  const isLog = shell.kind === "log"; // an agent's output log: nothing typed here reaches anything
  const logRef = useRef(isLog);
  logRef.current = isLog;

  useEffect(() => {
    let alive = true;
    const offs: (() => void)[] = [];
    void (import(XTERM_URL) as Promise<typeof import("@xterm/xterm")>).then(({ Terminal }) => {
      const el = host.current;
      if (!alive || !el) return;
      const t = new Terminal({ fontFamily: TERM_FONT.family, fontSize: TERM_FONT.size, lineHeight: 1, cursorBlink: true, scrollback: 5000, theme: themeFromTokens() });
      t.open(el);
      term.current = t;
      cb.current.onTerm?.(id, t);
      const hand = createHand(el);
      const paste = t.paste.bind(t);
      t.paste = (text) => hand.as(() => paste(text)); // for the menu; Cmd+V does not come through here
      const link = createShellLink({
        t, socket, id, takes, acts: hand.acts, isLog: () => logRef.current, away: () => awayRef.current,
        grid: () => {
          const box = el.getBoundingClientRect(); // all 0 while hidden: no grid
          return fitGrid({ width: box.width - 2 * PAD_PX, height: box.height - 2 * PAD_PX }, measureCell(el, TERM_FONT));
        },
        visible: () => document.visibilityState !== "hidden",
        onMine: (mine) => { el.style.overflow = mine ? "" : "auto"; if (mine) el.scrollTo(0, 0); }, // another view's size may not fit this box
      });
      const send = link.input;
      const using = ["focusin", "pointerdown", "keydown"] as const;
      using.forEach((e) => el.addEventListener(e, link.claim, true)); // capture: before xterm handles the key
      const mac = isMacPlatform();
      t.attachCustomKeyEventHandler((e) => { // false = xterm ignores the key; we send what a native terminal would
        const bytes = terminalKeyBytes(e, mac, t.buffer.active.type === "alternate"); // vim, tmux, less, the claude TUI need xterm's own sequences
        if (bytes === null) return true;
        e.preventDefault();
        if (bytes) send(bytes);
        return false;
      });
      const menu = (e: MouseEvent) => { e.preventDefault(); cb.current.onMenu({ x: e.clientX, y: e.clientY }, t); };
      let lastCopied = "";
      const released = () => { const s = t.getSelection(); if (s && s !== lastCopied) cb.current.onSelected(s); lastCopied = s; }; // copy once per new selection, when the mouse is let go
      el.addEventListener("contextmenu", menu);
      el.addEventListener("mouseup", released);
      const input = [t.onData(send), t.onBinary((s) => send(Uint8Array.from(s, (c) => c.charCodeAt(0))))];
      fit.current = link.fit;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const ro = new ResizeObserver(() => { clearTimeout(timer); timer = setTimeout(fit.current, RESIZE_DEBOUNCE_MS); });
      ro.observe(el);
      const retheme = () => (t.options.theme = themeFromTokens());
      const mo = new MutationObserver(retheme);
      mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class"] });
      const mq = matchMedia("(prefers-color-scheme: dark)"); // theme "System" sets no class on <html>
      mq.addEventListener("change", retheme);
      document.addEventListener("visibilitychange", link.fit);
      const live = new Live(t);
      offs.push(
        putLive(id, live),
        hand.off,
        () => document.removeEventListener("visibilitychange", link.fit),
        socket.on("sh.data", (f: { id: string; data: string }) => f.id === id && feed(socket, t, f)),
        socket.on("sh.size", (f: { id: string; cols: number; rows: number; holder: "you" | "other" | null }) => f.id === id && link.size(f)),
        socket.on("sh.snapshot", (f: { id: string; data: string; cols: number; rows: number }) => { if (f.id === id) { link.snapshot(f); live.drawing(); } }),
        () => { using.forEach((e) => el.removeEventListener(e, link.claim, true)); el.removeEventListener("contextmenu", menu); el.removeEventListener("mouseup", released); clearTimeout(timer); ro.disconnect(); mo.disconnect(); mq.removeEventListener("change", retheme); input.forEach((d) => d.dispose()); },
      );
      socket.shRefresh(id); // listeners first, so the snapshot is not missed
      if (typingNow.current) t.focus(); // a shell just made with "+ New" finishes loading after the tab was shown
    });
    return () => { alive = false; offs.forEach((off) => off()); cb.current.onTerm?.(id, null); term.current?.dispose(); term.current = null; fit.current = () => {}; };
  }, [socket, id]);

  useEffect(() => { if (term.current) term.current.options.disableStdin = exited || isLog; }, [exited, isLog]);
  // The window needs the size, and the host keeps it with this page until it says that it let go.
  useEffect(() => { if (away) socket.shRefresh(id, true); }, [socket, id, away]);
  useEffect(() => { if (shown) fit.current(); }, [shown]);
  useEffect(() => { if (typingNow.current) term.current?.focus(); }, [typing]);
  // Asked for while already shown: `typing` does not change then. An xterm still loading takes the focus when it is there.
  useEffect(() => { if (asked && typingNow.current) term.current?.focus(); }, [asked]);

  return <div ref={host} aria-label={SAY().terminal(shell.title)} hidden={!shown} style={style} onPointerDownCapture={onUse} onFocusCapture={onUse}
    className={cn("overflow-hidden bg-background p-1.5 [&[hidden]]:hidden", style ? "absolute" : "min-h-0 flex-1")} />;
}
