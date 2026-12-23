import { useEffect, useReducer, useRef, type RefObject } from "react";
import type { ITheme, Terminal } from "@xterm/xterm";
import { words } from "../../lang/lang.ts";
import { ManagersApiError, recover } from "@/lib/managers.client.ts";
import type { ManagersSocket } from "@/lib/managers.socket.ts";
import { XTERM_URL } from "../../server/xterm.asset.ts";
import { b64ToBytes, bytesToB64, emptyTerm, hasKeyboard, inputChunks, reduceTerm, shouldResubscribe, TAKING, type TermInput } from "@/lib/managers.term.ts";
import { fitGrid, measureCell } from "@/lib/terminal.fit.ts";

/** Fixed mono font: the grid is measured with the same one. */
export const TERM_FONT = { family: 'ui-monospace, "SF Mono", Menlo, Consolas, monospace', size: 13 };
export const RESIZE_DEBOUNCE_MS = 150;
/** Size asked for before the box can be measured (the TUI's own default). */
const FALLBACK = { cols: 100, rows: 30 };

// xterm.js is served by the host, not bundled: Bun's HTML import has no chunk splitting, so a bundled `import()` would land in the entry.
// `import(XTERM_URL)` takes a variable so the bundler leaves it alone; the constant (with its `?v=` cache buster) is shared with the server.

/** A design token as `rgb()`/`rgba()`: tokens are oklch, which a canvas converts for xterm's colour parser. */
function tokenColor(name: string, alpha = 1): string | undefined {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const ctx = document.createElement("canvas").getContext("2d");
  if (!v || !ctx) return undefined;
  ctx.fillStyle = v;
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export const themeFromTokens = (): ITheme => ({
  background: tokenColor("--background"),
  foreground: tokenColor("--foreground"),
  cursor: tokenColor("--foreground"),
  cursorAccent: tokenColor("--background"),
  selectionBackground: tokenColor("--brand", 0.3),
});

const SAY = words({ offline: "Not connected; try again in a moment" }, { offline: "Belum tersambung; coba lagi sebentar lagi" });

type Frame ={ managerId?: string; id?: string } & Record<string, any>;

/** One manager's terminal: xterm.js (loaded on demand) fed by `pty.*` frames; keystrokes and resizes go out only while this tab holds the keyboard. */
export function useTerminal(socket: ManagersSocket, id: string, host: RefObject<HTMLDivElement | null>) {
  const [state, dispatch] = useReducer(reduceTerm, undefined, emptyTerm);
  const now = useRef(state);
  now.current = state;
  const term = useRef<Terminal | null>(null);

  const grid = () => (host.current ? fitGrid(host.current.getBoundingClientRect(), measureCell(host.current, TERM_FONT)) : null);
  /** The holder sizes the PTY to its own box. */
  const pushSize = () => {
    const t = term.current;
    const g = grid();
    if (!t || !g || !hasKeyboard(now.current)) return;
    if (t.cols !== g.cols || t.rows !== g.rows) t.resize(g.cols, g.rows);
    socket.termSend({ type: "tresize", id, ...g });
  };

  useEffect(() => {
    let alive = true;
    const offs: (() => void)[] = [];
    dispatch({ type: "you", you: socket.you });
    offs.push(socket.on("ready", (f: { you?: string }) => dispatch({ type: "you", you: f.you ?? null })));
    void (import(XTERM_URL) as Promise<typeof import("@xterm/xterm")>).then(({ Terminal }) => {
      const el = host.current;
      if (!alive || !el) return;
      const t = new Terminal({ fontFamily: TERM_FONT.family, fontSize: TERM_FONT.size, lineHeight: 1, cursorBlink: true, scrollback: 5000, theme: themeFromTokens() });
      t.open(el);
      t.parser.registerOscHandler(7501, () => true); // the TUI's private `OSC 7501;?` query (PLAN/13 §5)
      term.current = t;
      const mine = (f: Frame) => f.managerId === id;
      // A paste over 64 KiB goes out as several `tin` frames: the host refuses a bigger one.
      const send = (data: Uint8Array | string) => {
        if (hasKeyboard(now.current)) for (const c of inputChunks(data)) socket.termSend({ type: "tin", id, data: bytesToB64(c) });
      };
      const input = [t.onData(send), t.onBinary((s) => send(Uint8Array.from(s, (c) => c.charCodeAt(0))))];
      let timer: ReturnType<typeof setTimeout> | undefined;
      const ro = new ResizeObserver(() => { clearTimeout(timer); timer = setTimeout(pushSize, RESIZE_DEBOUNCE_MS); });
      ro.observe(el);
      const retheme = () => (t.options.theme = themeFromTokens());
      const mo = new MutationObserver(retheme);
      mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class"] });
      const mq = matchMedia("(prefers-color-scheme: dark)");
      mq.addEventListener("change", retheme);
      offs.push(
        socket.on("pty", (f: Frame) => mine(f) && t.write(b64ToBytes(f.data))),
        socket.on("pty.snapshot", (f: Frame) => {
          if (!mine(f)) return;
          dispatch(f as TermInput);
          t.reset();
          if (!hasKeyboard(now.current) && f.cols > 0 && f.rows > 0) t.resize(f.cols, f.rows); // a viewer shows the PTY's own grid
          t.write(b64ToBytes(f.data));
        }),
        socket.on("pty.keyboard", (f: Frame) => mine(f) && dispatch(f as TermInput)),
        socket.on("pty.exit", (f: Frame) => mine(f) && dispatch(f as TermInput)),
        socket.on("terror", (f: Frame) => f.id === id && dispatch(f as TermInput)),
        // The manager was restarted from elsewhere (CLI, another tab): watch the new terminal without a click on Resume.
        socket.on("status", (f: Frame) => {
          if (f.manager?.id !== id || !shouldResubscribe(now.current, f.manager)) return;
          dispatch({ type: "resubscribe" });
          const g = grid() ?? FALLBACK;
          socket.termSubscribe(id, g.cols, g.rows, true);
        }),
        () => { clearTimeout(timer); ro.disconnect(); mo.disconnect(); mq.removeEventListener("change", retheme); input.forEach((d) => d.dispose()); },
      );
      const g = grid() ?? FALLBACK;
      socket.termSubscribe(id, g.cols, g.rows);
    });
    return () => {
      alive = false;
      offs.forEach((off) => off());
      socket.termUnsubscribe(id);
      term.current?.dispose();
      term.current = null;
    };
  }, [socket, id]);

  // Once the server confirms this tab holds the keyboard, size the PTY to this box and unlock typing.
  useEffect(() => {
    if (term.current) term.current.options.disableStdin = !hasKeyboard(state);
    if (state.me !== TAKING && hasKeyboard(state)) pushSize();
  }, [state.me, state.holder, state.you]);

  const take = (on: boolean) => {
    dispatch({ type: "take", take: on });
    if (!socket.termSend({ type: "tkey", id, take: on })) dispatch({ type: "terror", error: SAY().offline,status: 0 });
    else if (on) term.current?.focus();
  };

  /** Restarts an ended terminal manager, then watches it again. */
  const resume = async () => {
    dispatch({ type: "resubscribe" });
    try {
      await recover(id, "resume");
      const g = grid() ?? FALLBACK;
      socket.termSubscribe(id, g.cols, g.rows, true);
    } catch (e) {
      dispatch({ type: "terror", error: e instanceof ManagersApiError ? e.serverMessage : (e as Error).message, status: e instanceof ManagersApiError ? e.status : 0 });
    }
  };

  return { state, take, resume };
}
