import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { Columns2, Plus, SquareArrowOutUpRight, SquareTerminal } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { EmptyState } from "@/components/empty.state.tsx";
import type { Terminal } from "@xterm/xterm";
import { IconButton } from "@/components/workspace.panel.ui.tsx";
import { bytesToB64, inputChunks } from "@/lib/managers.term.ts";
import type { ManagersSocket } from "@/lib/managers.socket.ts";
import { usePhone } from "@/lib/phone.use.ts";
import { isMacPlatform } from "@/lib/terminal.keys.ts";
import { cyclePane, fits, focusPane, join, move, paneOf, panes, rects, roomFor, type DividerRect, type Edge, type PaneRect } from "@/lib/terminal.layout.ts";
import { layoutKey } from "@/lib/terminal.layout.keys.ts";
import { copySelection, readCopyOnSelect } from "@/lib/selection.actions.ts";
import { checkName } from "@/lib/terminal.names.ts";
import { MENU_SAY, splitItems, TerminalMenu, type Arrange, type Say } from "@/components/terminal.menu.tsx";
import { ContextMenu } from "@/components/workspace.context.menu.tsx";
import { ChatDropZone, useChatDrop } from "@/components/terminal.drag.chat.tsx";
import { ACTION_TOAST_MS, Toast, type ToastAction } from "@/components/toaster.tsx";
import { AwayPlace, useShellWindows } from "@/components/workspace.shell.away.tsx";
import { landingAt, LandingArea, landingRect, movedText, moveTarget, PANE_GAP_PX, paneAt, PaneDivider, PaneHead, Tab, TabLine, useTabDrag, type Landing } from "@/components/workspace.shell.panes.tsx";
import { ShellView } from "@/components/workspace.shell.view.tsx";
import { liveSuggestions, SuggestionChips } from "@/components/workspace.suggestions.tsx";
import { endTitle, type Suggestion, type useShells } from "@/lib/workspace.shells.ts";
import { words } from "../../lang/lang.ts";

const FOCUS = "focus-ring-inset";
const TOAST_MS = 1800;
const EDGES: readonly Edge[] = ["left", "right", "up", "down"];
const ARROWS: Record<string, Edge> = { ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down" };
const MODIFIERS = ["Alt", "Shift", "Control", "Meta"];

const SAY = words(
  {
    copied: "Copied", terminals: "Terminals", fresh: "New", freshHere: "New terminal",
    none: "No terminal yet", open: "Open a shell in this project.", newShell: "New shell", noCopy: "Couldn't copy; select the command and copy it.",
    closing: (name: string) => `Closing the terminal ${name} stops it for good.`, end: "End it", keep: "Keep it running",
    arrow: (name: string) => `Use the arrow keys to move ${name}.`,
  },
  {
    copied: "Tersalin", terminals: "List terminal", fresh: "Baru", freshHere: "Terminal baru",
    none: "Belum ada terminal", open: "Buka shell di proyek ini.", newShell: "Shell baru", noCopy: "Tidak bisa menyalin; pilih perintahnya lalu salin.",
    closing: (name) => `Menutup terminal ${name} menghentikannya untuk selamanya.`, end: "Akhiri", keep: "Biarkan berjalan",
    arrow: (name) => `Pakai tombol panah untuk memindah ${name}.`,
  },
);

interface Props { socket: ManagersSocket; shells: ReturnType<typeof useShells>; chatId?: string | null }

/**
 * The Terminal tab: one or more panes, each a strip of shells and the shown one's xterm. What is shown where stands in
 * `state.layout` only. The xterms are flat siblings that get a place, so no move draws one anew.
 */
export function ShellTab({ socket, shells, chatId = null }: Props) {
  const { state, error, create, close, select, rename, dismissSuggestion, arrange, setAlone } = shells;
  const { layout } = state;
  const byId = new Map(state.items.map((s) => [s.id, s]));
  const activeShell = state.active ? byId.get(state.active) : undefined;
  const chips = liveSuggestions(activeShell?.suggestions, Date.now());
  /** The owner's own click: the suggested command is typed into that terminal and sent, as if typed by hand. */
  const runSuggestion = (s: Suggestion) => {
    if (!activeShell) return;
    for (const c of inputChunks(new TextEncoder().encode(`${s.command}\r`))) socket.shSend({ type: "shin", id: activeShell.id, data: bytesToB64(c) });
    void dismissSuggestion(activeShell.id, s.id);
  };
  const [editing, setEditing] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ at: { x: number; y: number }; id: string; tab: boolean } | null>(null);
  /** The strip's split button that is open: the terminal it splits and the button that gets the focus back. */
  const [splitMenu, setSplitMenu] = useState<{ at: { x: number; y: number }; id: string; from: HTMLElement } | null>(null);
  const [ending, setEnding] = useState<{ id: string; name: string; command: string } | null>(null);
  const [say, setSay] = useState<(Say & { long?: true; action?: ToastAction }) | null>(null);
  const [said, setSaid] = useState("");
  const closeSay = useCallback(() => setSay(null), []);
  const terms = useRef(new Map<string, Terminal>());
  const onTerm = useCallback((id: string, term: Terminal | null) => { if (term) terms.current.set(id, term); else terms.current.delete(id); }, []);
  const renameTo = async (id: string, raw: string) => {
    const checked = checkName(raw, state.items.filter((i) => i.id !== id).map((i) => i.title));
    const why = checked.ok ? await rename(id, checked.name) : checked.error;
    if (why) setSay({ tone: "danger", text: why });
  };
  const copied = (text: string) => {
    if (!readCopyOnSelect()) return;
    void copySelection(text, navigator.clipboard).then((r) => setSay(r.ok ? { tone: "success", text: SAY().copied } : { tone: "info", text: r.note }));
  };

  const area = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [heads, setHeads] = useState<Record<string, number>>({});
  useLayoutEffect(() => {
    const el = area.current!;
    const read = () => { if (el.clientWidth) setSize({ w: el.clientWidth, h: el.clientHeight }); }; // 0: the tab is hidden, its last size stays
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const phone = usePhone();
  const all = panes(layout);
  const many = all.length > 1;
  const alone = !state.loaded || (many && (phone || !fits(layout, size.w, size.h, PANE_GAP_PX)));
  useEffect(() => setAlone(alone), [alone, setAlone]);
  // a narrow strip shows only some of its tabs: the current one is always among them
  useEffect(() => {
    for (const tab of area.current!.querySelectorAll('[data-shell]:has([aria-selected="true"])')) tab.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [layout, alone, size.w]);
  const drawn: { panes: PaneRect[]; dividers: DividerRect[] } = alone ? { panes: [{ id: layout.focus, x: 0, y: 0, ...size }], dividers: [] } : rects(layout, size.w, size.h, PANE_GAP_PX);
  const whole = drawn.panes.length === 1;
  const rectOf = (pane: string) => drawn.panes.find((p) => p.id === pane);
  const tabsOf = (pane: string) => all.filter((p) => alone || p.id === pane).flatMap((p) => p.tabs).flatMap((id) => byId.get(id) ?? []);

  const own = useShellWindows({
    root: shells.root, off: phone, blocked: (text, action) => setSay({ tone: "info", text, action, long: true }), // something to do, but it lies over the button he then presses again
    sizeOf: (id) => rectOf(paneOf(layout, id)?.id ?? layout.focus) ?? size,
  });

  const nameOf = (id: string) => byId.get(id)?.title ?? id;
  const roomAt = (pane: string, side: Edge) => !phone && !alone && roomFor(layout, pane, side, size.w, size.h, PANE_GAP_PX);
  const place = (id: string, to: Landing) => {
    arrange((l) => move(l, id, to.pane, to.side, to.index));
    setSaid(movedText(nameOf(id), to));
    terms.current.get(id)?.focus();
  };
  const splitting = useRef(false);
  /** A new terminal beside `id`; the half appears only once it has started. */
  const splitAt = async (id: string, side: "right" | "down") => {
    const pane = paneOf(layout, id)?.id ?? layout.focus;
    if (splitting.current) return; // the room is known again only when the first one is there
    if (!roomAt(pane, side)) return setSay({ tone: "info", text: MENU_SAY().noRoom });
    splitting.current = true;
    await create(undefined, { pane, side });
    splitting.current = false;
  };
  const moves = (id: string) => (alone ? [] : EDGES.flatMap((side) => {
    const to = moveTarget(layout, id, side);
    return to ? [{ side, to, room: to.side === "center" || roomAt(to.pane, to.side) }] : [];
  }));
  const moveTo = (id: string, side: Edge) => {
    const m = moves(id).find((x) => x.side === side);
    if (m?.room) place(id, m.to);
    else if (m) setSay({ tone: "info", text: MENU_SAY().noRoom });
  };
  const joinPane = many && !alone ? (pane: string) => arrange((l) => join(l, pane)) : undefined;
  const mac = isMacPlatform();
  const arrangeOf = (id: string): Arrange => {
    const pane = paneOf(layout, id)?.id ?? layout.focus;
    return { mac, room: (side) => roomAt(pane, side), split: (side) => void splitAt(id, side), moves: moves(id), move: (side) => moveTo(id, side), join: joinPane && (() => joinPane(pane)), window: own.can ? own.of(id) : undefined };
  };

  /** After the move key: the next arrow moves the terminal, any other key ends the wait. */
  const moving = useRef(false);
  const onKey = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement).tagName === "INPUT") return; // a tab's name is being typed
    const take = () => { e.preventDefault(); e.stopPropagation(); }; // captured above xterm: nothing of it reaches the shell
    const id = state.active;
    if (moving.current && !MODIFIERS.includes(e.key)) {
      moving.current = false;
      const side = ARROWS[e.key];
      if (side || e.key === "Escape") { take(); setSay(null); if (side && id) moveTo(id, side); return; }
    }
    const key = layoutKey(e.nativeEvent, mac);
    if (!key || (key.kind === "window" && !own.can)) return;
    take();
    if (e.repeat && key.kind !== "cycle") return; // a key held down must not open one terminal after another
    if (key.kind === "cycle") arrange((l) => cyclePane(l, key.by));
    else if (key.kind === "window") { if (id) own.of(id).open(); }
    else if (key.kind === "join") joinPane?.(layout.focus);
    else if (key.kind === "split") { if (id) void splitAt(id, key.side); }
    else if (id && moves(id).length) { moving.current = true; setSay({ tone: "info", text: SAY().arrow(nameOf(id)) }); }
  };

  /** The middle of each tab of `pane` but the dragged one, from the left of the area. */
  const middles = (pane: string, dragged: string) => {
    const box = area.current!.getBoundingClientRect();
    return [...area.current!.querySelectorAll<HTMLElement>("[data-shell]")]
      .filter((el) => el.dataset.shell !== dragged && paneOf(layout, el.dataset.shell!)?.id === pane)
      .map((el) => { const r = el.getBoundingClientRect(); return r.left + r.width / 2 - box.left; });
  };
  const canLand = !phone && !(alone && many) && state.items.length > 1;
  const canDrag = canLand || own.can;
  const drag = useTabDrag({
    area, ids: phone ? [] : state.items.map((s) => s.id), onEnd: own.letGo,
    landing: (id, at, mine) => {
      const to = canLand ? landingAt(layout, id, at, drawn.panes, heads, size, (pane) => middles(pane, id)) : null;
      const pane = !to && !mine && own.away(id) ? paneAt(drawn.panes, at) : undefined; // from its window it can always be let go here
      return pane ? { pane: pane.id, side: "center", stay: true } : to;
    },
    onDrop: (id, to, mine) => {
      if (to && !to.stay) place(id, to);
      if (!mine && own.away(id)) own.of(id).back();
    },
  });
  // Over the chat it opens a window, or its window comes to the front; where this page can do neither, nothing is offered.
  const opens = (id: string) => byId.has(id) && (!own.away(id) || own.of(id).canShow);
  const chatZone = useChatDrop(own.can && drag.own && opens(drag.shell!), (at) => own.openAt(drag.shell!, at));
  const over = drag.over;
  const overRect = over && over.index === undefined ? rectOf(over.pane) : undefined;
  const comingBack = !!overRect && !drag.own && own.away(drag.shell!); // a drag of this page leaves it in its window

  const t = SAY();
  const strip = (pane: string) => {
    const tabs = tabsOf(pane);
    const front = alone ? state.active : all.find((p) => p.id === pane)?.active;
    const at = over?.pane === pane ? over.index : undefined;
    const next = at === undefined ? undefined : tabs.filter((s) => s.id !== drag.shell)[at]?.id;
    return (
      <div className="flex flex-none items-center gap-1 border-b px-2 py-1">
        <div role="tablist" aria-label={t.terminals} className="flex min-w-0 flex-1 gap-1 overflow-x-auto">
          {tabs.map((s) => (
            <Tab key={s.id} shell={s} active={s.id === front} strong={whole || pane === layout.focus} unseen={!!state.activity[s.id]} away={own.away(s.id)} editing={editing === s.id} onEdit={(on) => setEditing(on ? s.id : null)} onSelect={() => select(s.id)}
              onClose={() => void close(s.id).then((command) => { if (command !== null) setEnding({ id: s.id, name: s.title, command }); })} onRename={(n) => void renameTo(s.id, n)}
              onMenu={(p) => setMenu({ at: p, id: s.id, tab: true })} drag={canDrag || drag.shell === s.id ? drag.tab(s.id) : undefined /* under way: its own dragend must still be heard */} dragged={drag.shell === s.id} line={next === s.id} />
          ))}
          {at !== undefined && !next && <TabLine />}
        </div>
        {whole
          ? <button type="button" onClick={() => void create()} className={`inline-flex h-7 flex-none items-center gap-1 rounded-md px-2 text-[13px] text-muted-foreground hover:text-foreground max-sm:min-h-11 ${FOCUS}`}><Plus aria-hidden className="size-3.5" />{t.fresh}</button>
          : <IconButton label={t.freshHere} onClick={() => { arrange((l) => focusPane(l, pane)); void create(); }} className="size-7"><Plus aria-hidden className="size-3.5" /></IconButton>}
        {!phone && front && byId.has(front) && (
          <IconButton label={MENU_SAY().split} aria-haspopup="menu" aria-expanded={splitMenu?.id === front} className="size-7"
            onClick={(e) => { const from = e.currentTarget; const r = from.getBoundingClientRect(); setSplitMenu({ at: { x: r.left, y: r.bottom }, id: front, from }); }}><Columns2 aria-hidden className="size-3.5" /></IconButton>
        )}
        {own.can && front && byId.has(front) && !own.away(front) && (
          <IconButton label={MENU_SAY().toWindow} onClick={() => own.of(front).open()} className="size-7"><SquareArrowOutUpRight aria-hidden className="size-3.5" /></IconButton>
        )}
      </div>
    );
  };
  /** The place of a pane's terminal: all of the pane under its head. */
  const bodyOf = (r: PaneRect): CSSProperties => {
    const head = heads[r.id] ?? 0;
    return whole ? { left: 0, top: head, width: "100%", height: `calc(100% - ${head}px)` } : { left: r.x, top: r.y + head, width: r.w, height: Math.max(0, r.h - head) };
  };
  const paneShowing = (id: string) => drawn.panes.find((r) => all.some((p) => p.id === r.id && p.active === id));
  return (
    <>
      <div ref={area} data-terminal-area onKeyDownCapture={onKey} onBlur={() => { moving.current = false; }} {...drag.area} className="relative min-h-0 flex-1 overflow-hidden">
        {drawn.panes.map((r) => (
          <PaneHead key={r.id} rect={whole ? null : r} onHeight={(px) => setHeads((h) => (h[r.id] === px ? h : { ...h, [r.id]: px }))}>
            {strip(r.id)}
            {r.id === layout.focus && <>
              {error && <p role="alert" className="px-3 py-2 text-sm text-destructive">{error}</p>}
              {state.loaded && state.items.length === 0 && !error && <EmptyState size="compact" icon={SquareTerminal} title={t.none} line={t.open} action={{ label: t.newShell, onClick: () => void create() }} />}
              <SuggestionChips items={chips} onRun={runSuggestion} onCopy={(s) => void navigator.clipboard.writeText(s.command).then(() => setSay({ tone: "success", text: SAY().copied }), () => setSay({ tone: "info", text: SAY().noCopy }))} onDismiss={(s) => activeShell && void dismissSuggestion(activeShell.id, s.id)} />
            </>}
          </PaneHead>
        ))}
        {state.items.map((s) => {
          const r = paneShowing(s.id);
          return <ShellView key={s.id} socket={socket} shell={s} shown={!!r} away={own.away(s.id)} focused={r?.id === layout.focus} asked={shells.asked?.id === s.id ? shells.asked : null} style={r ? bodyOf(r) : {}} onUse={() => r && arrange((l) => focusPane(l, r.id))} onTerm={onTerm} onMenu={(at) => setMenu({ at, id: s.id, tab: false })} onSelected={copied} />;
        })}
        {state.items.filter((s) => own.away(s.id)).map((s) => {
          const r = paneShowing(s.id);
          return r && <AwayPlace key={s.id} of={own.of(s.id)} style={bodyOf(r)} covered={comingBack && r.id === over!.pane} onUse={() => arrange((l) => focusPane(l, r.id))} />;
        })}
        {drawn.dividers.map((d) => <PaneDivider key={d.id} rect={d} layout={layout} drawn={drawn.panes} size={size} arrange={arrange} />)}
        {over && overRect && <LandingArea rect={landingRect(overRect, over.side)} back={comingBack} />}
      </div>
      <p role="status" className="sr-only">{said}</p>
      <TerminalMenu at={menu?.at ?? null} ctx={menu && { term: (!own.away(menu.id) && terms.current.get(menu.id)) || null, chat: chatId, say: setSay, rename: () => setEditing(menu.id), tab: menu.tab, arrange: arrangeOf(menu.id) }}
        onClose={() => { if (menu?.tab) document.getElementById(`shell-tab-${menu.id}`)?.focus(); else if (menu) terms.current.get(menu.id)?.focus(); setMenu(null); }} />
      <ContextMenu at={splitMenu?.at ?? null} label={MENU_SAY().split} items={splitMenu ? splitItems(arrangeOf(splitMenu.id)) : []}
        onClose={() => { splitMenu?.from.focus(); setSplitMenu(null); }} />
      <ConfirmDialog open={ending !== null} destructive title={endTitle(ending?.command ?? "")} body={t.closing(ending?.name ?? "")} confirmLabel={t.end} cancelLabel={t.keep}
        onCancel={() => setEnding(null)} onConfirm={() => { const e = ending; setEnding(null); if (e) void close(e.id, true); }} />
      {say && <Toast tone={say.tone} autoDismissMs={say.long ? ACTION_TOAST_MS : TOAST_MS} action={say.action} onClose={closeSay}>{say.text}</Toast>}
      <ChatDropZone zone={chatZone} />
    </>
  );
}
