import { useCallback, useEffect, useRef, useState } from "react";
import { CircleCheck, Maximize2, Minimize2, Minus, Plus, Sparkles, SquareTerminal, X } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { EmptyState } from "@/components/empty.state.tsx";
import type { Terminal } from "@xterm/xterm";
import { themeFromTokens, TERM_FONT, RESIZE_DEBOUNCE_MS } from "@/components/manager.session.terminal.ts";
import { IconButton } from "@/components/workspace.panel.ui.tsx";
import { b64ToBytes, bytesToB64, inputChunks } from "@/lib/managers.term.ts";
import type { ManagersSocket } from "@/lib/managers.socket.ts";
import { fitGrid, measureCell } from "@/lib/terminal.fit.ts";
import { isMacPlatform, terminalKeyBytes } from "@/lib/terminal.keys.ts";
import { copySelection, readCopyOnSelect } from "@/lib/selection.actions.ts";
import { checkName, NAME_MAX } from "@/lib/terminal.names.ts";
import { TerminalMenu, type Say } from "@/components/terminal.menu.tsx";
import { Toast } from "@/components/toaster.tsx";
import { liveSuggestions, SuggestionChips } from "@/components/workspace.suggestions.tsx";
import { endTitle, shellStatus, type ShellInfo, type Suggestion, type useShells } from "@/lib/workspace.shells.ts";
import { XTERM_URL } from "../../server/xterm.asset.ts";
import { words } from "../../lang/lang.ts";
import { personName } from "../../host/manager.people.ts";

const FOCUS = "focus-ring-inset";
const TOAST_MS = 1800;

const SAY = words(
  {
    terminal: (title: string) => `Terminal ${title}`, rename: (name: string) => `Rename ${name}`, tip: (name: string, status: string) => `${name}: ${status}. Double-click to rename.`, opener: (name: string) => `Opened by ${name}`,
    close: (name: string) => `Close ${name}`, copied: "Copied", terminals: "Terminals", fresh: "New", minimize: "Minimize terminal", restore: "Restore terminal size", maximize: "Maximize terminal",
    none: "No terminal yet", open: "Open a shell in this project.", newShell: "New shell", noCopy: "Couldn't copy; select the command and copy it.",
    closing: (name: string) => `Closing the terminal ${name} stops it for good.`, end: "End it", keep: "Keep it running", exited: "(exited)",
  },
  {
    terminal: (title) => `Terminal ${title}`, rename: (name) => `Ganti nama ${name}`, tip: (name, status) => `${name}: ${status}. Klik dua kali untuk ganti nama.`, opener: (name) => `Dibuka oleh ${name}`,
    close: (name) => `Tutup ${name}`, copied: "Tersalin", terminals: "List terminal", fresh: "Baru", minimize: "Kecilkan terminal", restore: "Kembalikan ukuran terminal", maximize: "Besarkan terminal",
    none: "Belum ada terminal", open: "Buka shell di proyek ini.", newShell: "Shell baru", noCopy: "Tidak bisa menyalin; pilih perintahnya lalu salin.",
    closing: (name) => `Menutup terminal ${name} menghentikannya untuk selamanya.`, end: "Akhiri", keep: "Biarkan berjalan", exited: "(sudah berhenti)",
  },
);

type Grid = { cols: number; rows: number };
type LinkTerm = Grid & { buffer: { active: { type: string } }; resize(cols: number, rows: number): void; reset(): void; write(data: Uint8Array, done?: () => void): void };

/** What one view sends to its shell. Only the view that holds the size types and resizes; the others draw the holder's size. */
export function createShellLink(o: { t: LinkTerm; socket: Pick<ManagersSocket, "shSend">; id: string; isLog: () => boolean; /** The size that fits the box, or null while hidden. */ grid: () => Grid | null; onMine: (mine: boolean) => void }) {
  const { t, socket, id } = o;
  let mine = true; // a host that never sends `sh.size` leaves it so
  let replaying = 0;
  const setMine = (on: boolean) => { mine = on; o.onMine(on); };
  const resize = (g: Grid, claim?: true) => socket.shSend({ type: "shresize", id, cols: g.cols, rows: g.rows, ...(claim ? { claim } : {}) });
  /** Fits the box; `force` sends the size even when it did not change (to take the hold). */
  const fit = (force = false, claim?: true) => {
    const g = mine ? o.grid() : null;
    if (!g) return;
    const changed = g.cols !== t.cols || g.rows !== t.rows;
    if (changed) t.resize(g.cols, g.rows);
    if ((changed || force) && !o.isLog()) resize(g, claim);
  };
  return {
    fit: () => fit(),
    /** The owner is using this view. */
    claim() {
      if (mine) return;
      setMine(true);
      fit(true, true);
    },
    input(data: Uint8Array | string) {
      // while a snapshot is replayed, what xterm emits are its answers to old requests: they must not reach the program
      if (o.isLog() || !mine || replaying) return;
      for (const c of inputChunks(data)) socket.shSend({ type: "shin", id, data: bytesToB64(c) });
    },
    size(f: Grid & { holder: "you" | "other" | null }) {
      if (o.isLog()) return; // no process: every view fits its own box
      setMine(f.holder !== "other");
      if (mine) fit(f.holder === null);
      else if (f.cols > 0 && f.rows > 0) t.resize(f.cols, f.rows);
    },
    snapshot(f: Grid & { data: string }) {
      t.reset();
      if (f.cols > 0 && f.rows > 0) t.resize(f.cols, f.rows);
      replaying++;
      t.write(b64ToBytes(f.data), () => {
        replaying--;
        fit(); // the snapshot is at the PTY's size; the holder's box wins
        const g = mine && !o.isLog() && t.buffer.active.type === "alternate" ? o.grid() : null;
        if (!g || g.cols !== f.cols || g.rows !== f.rows || g.rows < 2) return;
        resize({ cols: g.cols, rows: g.rows - 1 }); // a full-screen program draws again only when its size changes
        resize(g);
      });
    },
  };
}

/** One shell's xterm. It stays mounted while another tab is shown, so scrollback survives; `shsub` again gives a fresh snapshot. */
function ShellView({ socket, shell, shown, onMenu, onSelected }: { socket: ManagersSocket; shell: ShellInfo; shown: boolean; onMenu: (at: { x: number; y: number }, t: Terminal) => void; onSelected: (text: string) => void }) {
  const host = useRef<HTMLDivElement>(null);
  const cb = useRef({ onMenu, onSelected });
  cb.current = { onMenu, onSelected };
  const term = useRef<Terminal | null>(null);
  const fit = useRef<() => void>(() => {});
  const { id } = shell;
  const shownNow = useRef(shown);
  shownNow.current = shown;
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
      const link = createShellLink({
        t, socket, id, isLog: () => logRef.current,
        grid: () => (el.clientWidth > 0 ? fitGrid(el.getBoundingClientRect(), measureCell(el, TERM_FONT)) : null), // hidden: no box to measure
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
      offs.push(
        socket.on("sh.data", (f: { id: string; data: string }) => f.id === id && t.write(b64ToBytes(f.data))),
        socket.on("sh.size", (f: { id: string; cols: number; rows: number; holder: "you" | "other" | null }) => f.id === id && link.size(f)),
        socket.on("sh.snapshot", (f: { id: string; data: string; cols: number; rows: number }) => f.id === id && link.snapshot(f)),
        () => { using.forEach((e) => el.removeEventListener(e, link.claim, true)); el.removeEventListener("contextmenu", menu); el.removeEventListener("mouseup", released); clearTimeout(timer); ro.disconnect(); mo.disconnect(); mq.removeEventListener("change", retheme); input.forEach((d) => d.dispose()); },
      );
      socket.shSubscribe(id, true); // listeners first, so the snapshot is not missed
      if (shownNow.current) t.focus(); // a shell just made with "+ New" finishes loading after the tab was shown
    });
    return () => { alive = false; offs.forEach((off) => off()); term.current?.dispose(); term.current = null; fit.current = () => {}; };
  }, [socket, id]);

  useEffect(() => { if (term.current) term.current.options.disableStdin = exited || isLog; }, [exited, isLog]);
  useEffect(() => { if (shown) { fit.current(); term.current?.focus(); } }, [shown]);

  return <div ref={host} aria-label={SAY().terminal(shell.title)} hidden={!shown} className="min-h-0 flex-1 overflow-hidden bg-background p-1.5 [&[hidden]]:hidden" />;
}

/** A tab's dot: green running is the default and shows nothing; new output or an exit shows one. */
function Tab({ shell, name, active, unseen, editing, onEdit, onSelect, onClose, onRename }: { shell: ShellInfo; name: string; active: boolean; unseen: boolean; editing: boolean; onEdit: (on: boolean) => void; onSelect: () => void; onClose: () => void; onRename: (name: string) => void }) {
  const settled = useRef(false);
  const exited = shell.state === "exited";
  const port = shell.ports[0];
  const status = shellStatus(shell, unseen);
  const finish = (save: string | null) => { if (settled.current) return; settled.current = true; onEdit(false); if (save !== null && save.trim() !== name) onRename(save); };
  if (editing) {
    settled.current = false;
    return (
      <div role="presentation" className="flex h-7 flex-none items-center rounded-md bg-background px-1 shadow-xs">
        <input autoFocus aria-label={SAY().rename(name)} defaultValue={name} maxLength={NAME_MAX} onFocus={(e) => e.currentTarget.select()}
          onKeyDown={(e) => { if (e.key === "Enter") finish(e.currentTarget.value); else if (e.key === "Escape") { e.preventDefault(); finish(null); } }}
          onBlur={(e) => finish(e.currentTarget.value)} className={`h-6 w-36 rounded bg-transparent px-1 text-[13px] ${FOCUS}`} />
      </div>
    );
  }
  return (
    <div role="presentation" className={`flex h-7 flex-none items-center rounded-md ${active ? "bg-background shadow-xs" : "hover:bg-background/60"}`}>
      <button type="button" role="tab" id={`shell-tab-${shell.id}`} aria-selected={active} title={SAY().tip(name, status)} onClick={onSelect}
        onDoubleClick={() => onEdit(true)}
        className={`inline-flex h-7 max-w-40 items-center gap-1.5 rounded-md pr-1 pl-2 text-[13px] max-sm:min-h-11 ${FOCUS} ${exited ? "text-muted-foreground line-through" : active ? "font-medium" : "text-muted-foreground"}`}>
        {unseen && <Sparkles aria-hidden data-marker="activity" className="size-3 flex-none text-primary" />}
        <span className="truncate">{name}</span>
        {shell.owner && <span data-marker="owner" title={SAY().opener(personName(shell.owner.name))} className="rounded bg-primary/15 px-1 text-[11px]">{personName(shell.owner.name)}</span>}
        {exited && <span data-marker="exited" className="inline-flex items-center gap-1 text-xs"><CircleCheck aria-hidden className="size-3 flex-none" />{SAY().exited}</span>}
        {port !== undefined && <span data-marker="port" className="rounded bg-primary/15 px-1 text-[11px] tabular-nums">:{port}</span>}
        <span className="sr-only">{status}</span>
      </button>
      <IconButton label={SAY().close(name)}onClick={onClose} className="size-6 max-sm:size-11"><X aria-hidden className="size-3" /></IconButton>
    </div>
  );
}

/** The Terminal tab: a strip of shells, "+ New", and one xterm per shell. */
export function ShellTab({ socket, shells, chatId = null, max = false, onMax, canMax = false, onMin }: { socket: ManagersSocket; shells: ReturnType<typeof useShells>; chatId?: string | null; max?: boolean; onMax?: () => void; canMax?: boolean; onMin?: () => void }) {
  const { state, error, create, close, select, rename, dismissSuggestion } = shells;
  const activeShell = state.items.find((s) => s.id === state.active);
  const chips = liveSuggestions(activeShell?.suggestions, Date.now());
  /** The owner's own click: the suggested command is typed into that terminal and sent, as if typed by hand. */
  const runSuggestion = (s: Suggestion) => {
    if (!activeShell) return;
    for (const c of inputChunks(new TextEncoder().encode(`${s.command}\r`))) socket.shSend({ type: "shin", id: activeShell.id, data: bytesToB64(c) });
    void dismissSuggestion(activeShell.id, s.id);
  };
  const [editing, setEditing] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ at: { x: number; y: number }; id: string; term: Terminal } | null>(null);
  const [ending, setEnding] = useState<{ id: string; name: string; command: string } | null>(null);
  const [say, setSay] = useState<Say | null>(null);
  const closeSay = useCallback(() => setSay(null), []);
  const renameTo = async (id: string, raw: string) => {
    const checked = checkName(raw, state.items.filter((i) => i.id !== id).map((i) => i.title));
    const why = checked.ok ? await rename(id, checked.name) : checked.error;
    if (why) setSay({ tone: "danger", text: why });
  };
  const copied = (text: string) => {
    if (!readCopyOnSelect()) return;
    void copySelection(text, navigator.clipboard).then((r) => setSay(r.ok ? { tone: "success", text: SAY().copied } : { tone: "info", text: r.note }));
  };
  const t = SAY();
  return (
    <>
      <div className="flex flex-none items-center gap-1 border-b px-2 py-1">
        <div role="tablist" aria-label={t.terminals}className="flex min-w-0 flex-1 gap-1 overflow-x-auto">
          {state.items.map((s) => <Tab key={s.id} shell={s} name={s.title} active={s.id === state.active} unseen={!!state.activity[s.id]} editing={editing === s.id} onEdit={(on) => setEditing(on ? s.id : null)} onSelect={() => select(s.id)} onClose={() => void close(s.id).then((command) => { if (command !== null) setEnding({ id: s.id, name: s.title, command }); })} onRename={(n) => void renameTo(s.id, n)} />)}
        </div>
        <button type="button" onClick={() => void create()} className={`inline-flex h-7 flex-none items-center gap-1 rounded-md px-2 text-[13px] text-muted-foreground hover:text-foreground max-sm:min-h-11 ${FOCUS}`}><Plus aria-hidden className="size-3.5" />{t.fresh}</button>
        {onMin && <IconButton label={t.minimize}onClick={onMin} className="size-7"><Minus aria-hidden className="size-3.5" /></IconButton>}
        {canMax && onMax && <IconButton label={max ? t.restore : t.maximize} pressed={max} onClick={onMax} className="size-7">{max ? <Minimize2 aria-hidden className="size-3.5" /> : <Maximize2 aria-hidden className="size-3.5" />}</IconButton>}
      </div>
      {error && <p role="alert" className="px-3 py-2 text-sm text-destructive">{error}</p>}
      {state.items.length === 0 && !error && <EmptyState size="compact" icon={SquareTerminal} title={t.none} line={t.open} action={{ label: t.newShell,onClick: () => void create() }} />}
      <SuggestionChips items={chips} onRun={runSuggestion} onCopy={(s) => void navigator.clipboard.writeText(s.command).then(() => setSay({ tone: "success", text: SAY().copied }), () => setSay({ tone: "info", text: SAY().noCopy }))} onDismiss={(s) => activeShell && void dismissSuggestion(activeShell.id, s.id)} />
      {state.items.map((s) => <ShellView key={s.id} socket={socket} shell={s} shown={s.id === state.active} onMenu={(at, term) => setMenu({ at, id: s.id, term })} onSelected={copied} />)}
      <TerminalMenu at={menu?.at ?? null} ctx={menu && { term: menu.term, chat: chatId, say: setSay, rename: () => setEditing(menu.id) }} onClose={() => { menu?.term.focus(); setMenu(null); }} />
      <ConfirmDialog open={ending !== null} destructive title={endTitle(ending?.command ?? "")} body={t.closing(ending?.name ?? "")} confirmLabel={t.end} cancelLabel={t.keep}
        onCancel={() => setEnding(null)} onConfirm={() => { const e = ending; setEnding(null); if (e) void close(e.id, true); }} />
      {say && <Toast tone={say.tone} autoDismissMs={TOAST_MS} onClose={closeSay}>{say.text}</Toast>}
    </>
  );
}
