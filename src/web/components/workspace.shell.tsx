import { useEffect, useRef, useState } from "react";
import { Maximize2, Minimize2, Minus, Plus, SquareTerminal, X } from "lucide-react";
import { EmptyState } from "@/components/empty.state.tsx";
import type { Terminal } from "@xterm/xterm";
import { themeFromTokens, TERM_FONT, RESIZE_DEBOUNCE_MS } from "@/components/manager.session.terminal.ts";
import { IconButton } from "@/components/workspace.panel.ui.tsx";
import { b64ToBytes, bytesToB64, inputChunks } from "@/lib/managers.term.ts";
import type { ManagersSocket } from "@/lib/managers.socket.ts";
import { fitGrid, measureCell } from "@/lib/terminal.fit.ts";
import { isMacPlatform, terminalKeyBytes } from "@/lib/terminal.keys.ts";
import { useTabNames } from "@/lib/terminal.tabs.ts";
import { shellStatus, type ShellInfo, type useShells } from "@/lib/workspace.shells.ts";
import { XTERM_URL } from "../../server/xterm.asset.ts";

const FOCUS = "focus-ring-inset";

/** One shell's xterm. It stays mounted while another tab is shown, so scrollback survives; `shsub` again gives a fresh snapshot. */
function ShellView({ socket, shell, shown }: { socket: ManagersSocket; shell: ShellInfo; shown: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const term = useRef<Terminal | null>(null);
  const fit = useRef<() => void>(() => {});
  const { id } = shell;
  const shownNow = useRef(shown);
  shownNow.current = shown;
  const exited = shell.state === "exited";

  useEffect(() => {
    let alive = true;
    const offs: (() => void)[] = [];
    void (import(XTERM_URL) as Promise<typeof import("@xterm/xterm")>).then(({ Terminal }) => {
      const el = host.current;
      if (!alive || !el) return;
      const t = new Terminal({ fontFamily: TERM_FONT.family, fontSize: TERM_FONT.size, lineHeight: 1, cursorBlink: true, scrollback: 5000, theme: themeFromTokens() });
      t.open(el);
      term.current = t;
      const send = (data: Uint8Array | string) => { for (const c of inputChunks(data)) socket.shSend({ type: "shin", id, data: bytesToB64(c) }); };
      const mac = isMacPlatform();
      t.attachCustomKeyEventHandler((e) => { // false = xterm ignores the key; we send what a native terminal would
        const bytes = terminalKeyBytes(e, mac);
        if (bytes === null) return true;
        e.preventDefault();
        if (bytes) send(bytes);
        return false;
      });
      const input = [t.onData(send), t.onBinary((s) => send(Uint8Array.from(s, (c) => c.charCodeAt(0))))];
      fit.current = () => {
        const g = el.clientWidth > 0 ? fitGrid(el.getBoundingClientRect(), measureCell(el, TERM_FONT)) : null; // hidden: no box to measure
        if (!g || (g.cols === t.cols && g.rows === t.rows)) return;
        t.resize(g.cols, g.rows);
        socket.shSend({ type: "shresize", id, ...g });
      };
      let timer: ReturnType<typeof setTimeout> | undefined;
      const ro = new ResizeObserver(() => { clearTimeout(timer); timer = setTimeout(fit.current, RESIZE_DEBOUNCE_MS); });
      ro.observe(el);
      const retheme = () => (t.options.theme = themeFromTokens());
      const mo = new MutationObserver(retheme);
      mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class"] });
      offs.push(
        socket.on("sh.data", (f: { id: string; data: string }) => f.id === id && t.write(b64ToBytes(f.data))),
        socket.on("sh.snapshot", (f: { id: string; data: string; cols: number; rows: number }) => {
          if (f.id !== id) return;
          t.reset();
          if (f.cols > 0 && f.rows > 0) t.resize(f.cols, f.rows);
          t.write(b64ToBytes(f.data));
          fit.current(); // the snapshot is at the PTY's size; this box wins
        }),
        () => { clearTimeout(timer); ro.disconnect(); mo.disconnect(); input.forEach((d) => d.dispose()); },
      );
      socket.shSubscribe(id, true); // listeners first, so the snapshot is not missed
      if (shownNow.current) t.focus(); // a shell just made with "+ New" finishes loading after the tab was shown
    });
    return () => { alive = false; offs.forEach((off) => off()); term.current?.dispose(); term.current = null; fit.current = () => {}; };
  }, [socket, id]);

  useEffect(() => { if (term.current) term.current.options.disableStdin = exited; }, [exited]);
  useEffect(() => { if (shown) { fit.current(); term.current?.focus(); } }, [shown]);

  return <div ref={host} aria-label={`Terminal ${shell.title}`} hidden={!shown} className="min-h-0 flex-1 overflow-hidden bg-background p-1.5 [&[hidden]]:hidden" />;
}

/** A tab's dot: green running is the default and shows nothing; new output or an exit shows one. */
function Tab({ shell, name, active, unseen, onSelect, onClose, onRename }: { shell: ShellInfo; name: string; active: boolean; unseen: boolean; onSelect: () => void; onClose: () => void; onRename: (name: string) => void }) {
  const [editing, setEditing] = useState(false);
  const settled = useRef(false);
  const exited = shell.state === "exited";
  const port = shell.ports[0];
  const status = shellStatus(shell, unseen);
  const finish = (save: string | null) => { if (settled.current) return; settled.current = true; setEditing(false); if (save !== null) onRename(save); };
  if (editing) {
    return (
      <div role="presentation" className="flex h-7 flex-none items-center rounded-md bg-background px-1 shadow-xs">
        <input autoFocus aria-label={`Rename ${name}`} defaultValue={name} maxLength={60} onFocus={(e) => e.currentTarget.select()}
          onKeyDown={(e) => { if (e.key === "Enter") finish(e.currentTarget.value); else if (e.key === "Escape") finish(null); }}
          onBlur={(e) => finish(e.currentTarget.value)} className={`h-6 w-36 rounded bg-transparent px-1 text-[13px] ${FOCUS}`} />
      </div>
    );
  }
  return (
    <div role="presentation" className={`flex h-7 flex-none items-center rounded-md ${active ? "bg-background shadow-xs" : "hover:bg-background/60"}`}>
      <button type="button" role="tab" id={`shell-tab-${shell.id}`} aria-selected={active} title={`${name}: ${status}. Double-click to rename.`} onClick={onSelect}
        onDoubleClick={() => { settled.current = false; setEditing(true); }}
        className={`inline-flex h-7 max-w-40 items-center gap-1.5 rounded-md pr-1 pl-2 text-[13px] max-sm:min-h-11 ${FOCUS} ${exited ? "text-muted-foreground line-through" : active ? "font-medium" : "text-muted-foreground"}`}>
        {unseen && <span aria-hidden data-marker="activity" className="size-1.5 flex-none rounded-full bg-primary" />}
        <span className="truncate">{name}</span>
        {exited && <span data-marker="exited" className="text-xs">(exited)</span>}
        {port !== undefined && <span data-marker="port" className="rounded bg-primary/15 px-1 text-[11px] tabular-nums">:{port}</span>}
        <span className="sr-only">{status}</span>
      </button>
      <IconButton label={`Close ${name}`} onClick={onClose} className="size-6 max-sm:size-11"><X aria-hidden className="size-3" /></IconButton>
    </div>
  );
}

/** The Terminal tab: a strip of shells, "+ New", and one xterm per shell. */
export function ShellTab({ socket, shells, max = false, onMax, canMax = false }: { socket: ManagersSocket; shells: ReturnType<typeof useShells>; max?: boolean; onMax?: () => void; canMax?: boolean }) {
  const { state, error, create, close, select } = shells;
  const { names, rename } = useTabNames();
  const [minimized, setMinimized] = useState(false); // the shells keep running: their views stay mounted, only hidden
  return (
    <>
      <div className="flex flex-none items-center gap-1 border-b px-2 py-1">
        <div role="tablist" aria-label="Terminals" className="flex min-w-0 flex-1 gap-1 overflow-x-auto">
          {state.items.map((s) => <Tab key={s.id} shell={s} name={names[s.id] ?? s.title} active={s.id === state.active} unseen={!!state.activity[s.id]} onSelect={() => { select(s.id); setMinimized(false); }} onClose={() => void close(s.id)} onRename={(n) => rename(s.id, n)} />)}
        </div>
        <button type="button" onClick={() => void create()} className={`inline-flex h-7 flex-none items-center gap-1 rounded-md px-2 text-[13px] text-muted-foreground hover:text-foreground max-sm:min-h-11 ${FOCUS}`}><Plus aria-hidden className="size-3.5" />New</button>
        <IconButton label={minimized ? "Restore terminal" : "Minimize terminal"} onClick={() => setMinimized((m) => !m)} className="size-7"><Minus aria-hidden className="size-3.5" /></IconButton>
        {canMax && onMax && <IconButton label={max ? "Restore terminal size" : "Maximize terminal"} pressed={max} onClick={onMax} className="size-7">{max ? <Minimize2 aria-hidden className="size-3.5" /> : <Maximize2 aria-hidden className="size-3.5" />}</IconButton>}
      </div>
      {minimized && state.items.length > 0 && (
        <button type="button" onClick={() => setMinimized(false)} className={`flex-none px-3 py-1.5 text-left text-[13px] text-muted-foreground hover:text-foreground ${FOCUS}`}>Terminal minimized. Your shells keep running. Click to restore.</button>
      )}
      {error && <p role="alert" className="px-3 py-2 text-sm text-destructive">{error}</p>}
      {state.items.length === 0 && !error && <EmptyState size="compact" icon={SquareTerminal} title="No terminal yet" line="Open a shell in this project." action={{ label: "New shell", onClick: () => void create() }} />}
      {state.items.map((s) => <ShellView key={s.id} socket={socket} shell={s} shown={s.id === state.active && !minimized} />)}
    </>
  );
}
