import { useEffect, useLayoutEffect, useRef, useState, type DragEvent, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from "react";
import { AppWindow, CircleCheck, PanelRightClose, Sparkles, X } from "lucide-react";
import { IconButton } from "@/components/workspace.panel.ui.tsx";
import { cn } from "@/lib/cn.ts";
import { dropSide, equalize, fits, move, neighbour, paneOf, panes, roomFor, setRatio, type DividerRect, type Edge, type Layout, type Node, type PaneRect, type Rect, type Side, type Split } from "@/lib/terminal.layout.ts";
import { carriedTerminal, carryTerminal } from "@/lib/terminal.drag.ts";
import { NAME_MAX } from "@/lib/terminal.names.ts";
import { shellStatus, type ShellInfo } from "@/lib/workspace.shells.ts";
import { words } from "../../lang/lang.ts";
import { personName } from "../../host/manager.people.ts";

// The parts of the split Terminal tab: tabs that can be dragged, where a dragged one lands, and the bars between panes.

/** Thickness of the bar between two panes. */
export const PANE_GAP_PX = 5;
const KEY_STEP_PX = 16;
const FOCUS = "focus-ring-inset";

const SAY = words(
  {
    rename: (name: string) => `Rename ${name}`, tip: (name: string, status: string) => `${name}: ${status}. Double-click to rename.`, drag: "Drag to move.", opener: (name: string) => `Opened by ${name}`,
    close: (name: string) => `Close ${name}`, exited: "(exited)", away: "in another window",
    resize: "Resize terminals", how: "Drag to resize, double-click to make both halves equal",
    moved: { left: (name: string) => `Moved ${name} to the left`, right: (name: string) => `Moved ${name} to the right`, up: (name: string) => `Moved ${name} up`, down: (name: string) => `Moved ${name} down`, center: (name: string) => `Moved ${name} to another part` },
    placed: (name: string, at: number) => `Moved ${name} to place ${at}`,
    bringHere: "Drop to bring it back here",
  },
  {
    rename: (name) => `Ganti nama ${name}`, tip: (name, status) => `${name}: ${status}. Klik dua kali untuk ganti nama.`, drag: "Seret untuk memindah.", opener: (name) => `Dibuka oleh ${name}`,
    close: (name) => `Tutup ${name}`, exited: "(berhenti)", away: "ada di jendela lain",
    resize: "Ubah ukuran terminal", how: "Seret untuk ubah ukuran, klik dua kali untuk samakan ukuran",
    moved: { left: (name) => `${name} dipindah ke kiri`, right: (name) => `${name} dipindah ke kanan`, up: (name) => `${name} dipindah ke atas`, down: (name) => `${name} dipindah ke bawah`, center: (name) => `${name} dipindah ke bagian lain` },
    placed: (name, at) => `${name} dipindah ke posisi ${at}`,
    bringHere: "Lepaskan untuk mengembalikannya ke sini",
  },
);

/** Where a tab goes: beside a pane, or into it (`index`: its place among the tabs). `stay`: it only comes back, the layout keeps its place. */
export type Landing = { pane: string; side: Side; index?: number; stay?: true };
type Size = { w: number; h: number };
type At = { x: number; y: number };

export const paneAt = (drawn: readonly PaneRect[], at: At): PaneRect | undefined => drawn.find((p) => at.x >= p.x && at.x < p.x + p.w && at.y >= p.y && at.y < p.y + p.h);

/** What a screen reader hears after a move. */
export const movedText = (name: string, to: Landing): string => (to.index === undefined ? SAY().moved[to.side](name) : SAY().placed(name, to.index + 1));

/** `to`, or null when it would leave everything as it is. */
const changing = (layout: Layout, shell: string, to: Landing): Landing | null => (move(layout, shell, to.pane, to.side, to.index) === layout ? null : to);

/**
 * Where the tab `shell` lands when it is let go at `at` (inside the box of all panes), or null where that changes nothing.
 * `heads`: height of each strip; `middles`: the middle of each of a strip's other tabs. A half without room joins the pane instead.
 */
export function landingAt(layout: Layout, shell: string, at: At, drawn: readonly PaneRect[], heads: Record<string, number>, size: Size, middles: (pane: string) => number[]): Landing | null {
  const r = paneAt(drawn, at);
  if (!r) return null;
  const head = heads[r.id] ?? 0;
  if (at.y < r.y + head) return changing(layout, shell, { pane: r.id, side: "center", index: middles(r.id).filter((x) => x < at.x).length });
  const side = dropSide({ ...r, y: r.y + head, h: r.h - head }, at.x, at.y);
  return changing(layout, shell, { pane: r.id, side: side !== "center" && !roomFor(layout, r.id, side, size.w, size.h, PANE_GAP_PX) ? "center" : side });
}

/** "Move left" and so on: into the pane on that side, else into a new one there. Null when it changes nothing. */
export function moveTarget(layout: Layout, shell: string, side: Edge): Landing | null {
  const from = paneOf(layout, shell);
  if (!from) return null;
  const next = neighbour(layout, from.id, side);
  return changing(layout, shell, next ? { pane: next.id, side: "center" } : { pane: from.id, side });
}

/** The part of a pane a landing covers. */
export function landingRect(r: Rect, side: Side): Rect {
  const w = side === "left" || side === "right" ? r.w / 2 : r.w;
  const h = side === "up" || side === "down" ? r.h / 2 : r.h;
  return { x: side === "right" ? r.x + w : r.x, y: side === "down" ? r.y + h : r.y, w, h };
}

interface TabDragProps {
  area: RefObject<HTMLElement | null>;
  /** The terminals that may land here; one of them can also come from another browser window: its own, or a second dashboard. */
  ids: readonly string[];
  /** `own`: the drag began in this page. */
  landing: (shell: string, at: At, own: boolean) => Landing | null;
  onDrop: (shell: string, to: Landing | null, own: boolean) => void;
  /** A drag of this page ended, wherever that was. */
  onEnd: (shell: string, e: DragEvent) => void;
}

/** Dragging a tab over the panes: the handlers for the tabs and for the box `area` around the panes, and where it would land now. */
export function useTabDrag({ area, ids, landing, onDrop, onEnd }: TabDragProps) {
  const [kept, setDrag] = useState<{ shell: string; own: boolean; over: Landing | null } | null>(null);
  const drag = kept && ids.includes(kept.shell) ? kept : null; // closed while it was dragged: nothing lands any more
  const end = () => setDrag(null);
  const under = kept !== null;
  useEffect(() => {
    if (!under) return;
    // Something else is dragged now: the end of this one was lost, as its tab was drawn anew or closed.
    const enter = (e: globalThis.DragEvent) => {
      const types = [...(e.dataTransfer?.types ?? [])]; // read now: the browser empties them after the event, and React may run the updater later
      setDrag((d) => (d && carriedTerminal(types, [d.shell]) ? d : null));
    };
    window.addEventListener("dragenter", enter);
    return () => window.removeEventListener("dragenter", enter);
  }, [under]);
  /** What is dragged and where it would land; null when it is no terminal of the list. */
  const held = (e: DragEvent) => {
    const shell = carriedTerminal(e.dataTransfer.types, ids);
    const box = area.current?.getBoundingClientRect();
    if (!shell || !box) return null;
    const own = !!drag?.own && drag.shell === shell;
    return { shell, own, over: landing(shell, { x: e.clientX - box.left, y: e.clientY - box.top }, own) };
  };
  return {
    shell: drag?.shell ?? null,
    own: !!drag?.own,
    over: drag?.over ?? null,
    tab: (shell: string) => ({
      draggable: true,
      onDragStart: (e: DragEvent) => { carryTerminal(e.dataTransfer, shell); setDrag({ shell, own: true, over: null }); },
      onDragEnd: (e: DragEvent) => { end(); onEnd(shell, e); }, // also after Escape and after letting go outside
    }),
    area: {
      onDragOver: (e: DragEvent) => {
        const next = held(e);
        if (!next) return;
        if (next.over || !next.own) { e.preventDefault(); e.dataTransfer.dropEffect = "move"; } // taken from another window even where nothing moves: there it would count as let go outside
        if (JSON.stringify(next) !== JSON.stringify(drag)) setDrag(next);
      },
      onDragLeave: (e: DragEvent) => { if (drag && !e.currentTarget.contains(e.relatedTarget as HTMLElement | null)) setDrag(drag.own ? { ...drag, over: null } : null); },
      onDrop: (e: DragEvent) => {
        const last = held(e);
        if (!last) return;
        e.preventDefault();
        end(); // here too: a tab drawn anew in another strip never hears its own dragend
        onDrop(last.shell, last.over, last.own);
      },
    },
  };
}
export type TabDrag = ReturnType<typeof useTabDrag>;

interface TabProps {
  shell: ShellInfo;
  active: boolean;
  /** Its pane has the focus. */
  strong: boolean;
  unseen: boolean;
  /** It is in a window of its own, and that window tells its state. */
  away: boolean;
  editing: boolean;
  onEdit: (on: boolean) => void;
  onSelect: () => void;
  onClose: () => void;
  onRename: (name: string) => void;
  onMenu: (at: { x: number; y: number }) => void;
  /** Given when the tab can be moved. */
  drag?: ReturnType<TabDrag["tab"]>;
  dragged: boolean;
  /** The dragged tab lands before this one. */
  line: boolean;
}

/** The box a terminal's name is changed in: Enter and leaving it save, Escape does not. `onDone` hears the new name once, or null when it stays. */
export function NameBox({ name, onDone }: { name: string; onDone: (name: string | null) => void }) {
  const settled = useRef(false);
  const finish = (save: string | null) => { if (settled.current) return; settled.current = true; onDone(save !== null && save.trim() !== name ? save : null); };
  return (
    <input autoFocus aria-label={SAY().rename(name)} defaultValue={name} maxLength={NAME_MAX} onFocus={(e) => e.currentTarget.select()}
      onKeyDown={(e) => { if (e.key === "Enter") finish(e.currentTarget.value); else if (e.key === "Escape") { e.preventDefault(); finish(null); } }}
      onBlur={(e) => finish(e.currentTarget.value)} className={`h-6 w-36 rounded bg-transparent px-1 text-[13px] ${FOCUS}`} />
  );
}

/** The agent that opened the terminal. */
export function OwnerMark({ shell }: { shell: ShellInfo }) {
  if (!shell.owner) return null;
  const name = personName(shell.owner.name);
  return <span data-marker="owner" title={SAY().opener(name)} className="rounded bg-primary/15 px-1 text-[11px]">{name}</span>;
}

/** A tab's dot: green running is the default and shows nothing; new output or an exit shows one, a window of its own the window mark. */
export function Tab({ shell, active, strong, unseen, away, editing, onEdit, onSelect, onClose, onRename, onMenu, drag, dragged, line }: TabProps) {
  const name = shell.title;
  const t = SAY();
  const exited = !away && shell.state === "exited";
  const port = shell.ports[0];
  const status = away ? t.away : shellStatus(shell, unseen);
  if (editing) {
    return (
      <div role="presentation" className="flex h-7 flex-none items-center rounded-md bg-background px-1 shadow-xs">
        <NameBox name={name} onDone={(next) => { onEdit(false); if (next !== null) onRename(next); }} />
      </div>
    );
  }
  return (
    <div role="presentation" data-shell={shell.id} {...drag} onContextMenu={(e) => { e.preventDefault(); onMenu({ x: e.clientX, y: e.clientY }); }}
      className={cn("relative flex h-7 flex-none items-center rounded-md", !active ? "hover:bg-background/60" : strong ? "bg-background shadow-xs" : "bg-background/60", dragged && "opacity-50")}>
      {line && <TabLine className="absolute left-0" />}
      <button type="button" role="tab" id={`shell-tab-${shell.id}`} aria-selected={active} title={drag ? `${t.tip(name, status)} ${t.drag}` : t.tip(name, status)} onClick={onSelect}
        onDoubleClick={() => onEdit(true)}
        className={cn("inline-flex h-7 max-w-40 items-center gap-1.5 rounded-md pr-1 pl-2 text-[13px] max-sm:min-h-11", FOCUS, drag && "cursor-grab active:cursor-grabbing", exited ? "text-muted-foreground line-through" : active && strong ? "font-medium" : "text-muted-foreground")}>
        {away ? <AppWindow aria-hidden data-marker="away" className="size-3 flex-none" /> : unseen && <Sparkles aria-hidden data-marker="activity" className="size-3 flex-none text-primary" />}
        <span className="truncate">{name}</span>
        <OwnerMark shell={shell} />
        {exited && <span data-marker="exited" className="inline-flex flex-none items-center gap-1 text-xs whitespace-nowrap"><CircleCheck aria-hidden className="size-3 flex-none" />{t.exited}</span>}
        {port !== undefined && <span data-marker="port" className="rounded bg-primary/15 px-1 text-[11px] tabular-nums">:{port}</span>}
        <span className="sr-only">{status}</span>
      </button>
      <IconButton label={t.close(name)} onClick={onClose} className="size-6 max-sm:size-11"><X aria-hidden className="size-3" /></IconButton>
    </div>
  );
}

/** Where a dragged tab lands between two others. */
export function TabLine({ className }: { className?: string }) {
  return <span aria-hidden data-landing="line" className={cn("pointer-events-none h-5 w-0.5 flex-none self-center rounded-full bg-primary", className)} />;
}

/** Smallest area that holds the card with its words. */
const WORDS_MIN = { w: 220, h: 90 };

/** The area a dragged tab would take. `back`: it comes from its own window, so the area says what letting go does, as ChatDropZone. */
export function LandingArea({ rect, back }: { rect: Rect; back?: boolean }) {
  const style = { left: rect.x, top: rect.y, width: rect.w, height: rect.h };
  if (!back) return <div aria-hidden data-landing="area" style={style} className="pointer-events-none absolute z-10 rounded-md border-2 border-primary/60 bg-primary/20" />;
  const small = rect.w < WORDS_MIN.w || rect.h < WORDS_MIN.h;
  return (
    <div role="presentation" data-landing="area" style={style} className="pointer-events-none absolute z-10 flex items-center justify-center rounded-md border-2 border-dashed border-ring bg-primary/10">
      <p className={cn("flex items-center gap-2 rounded-2xl border bg-card text-sm font-medium shadow-md", small ? "p-2" : "mx-2 px-4 py-3")}>
        <PanelRightClose aria-hidden className="size-4 flex-none text-muted-foreground" />
        <span className={small ? "sr-only" : undefined}>{SAY().bringHere}</span>
      </p>
    </div>
  );
}

/** The top of a pane (its strip and what belongs under it); tells its height, so the terminal starts below it. `rect` null: the whole width. */
export function PaneHead({ rect, onHeight, children }: { rect: Rect | null; onHeight: (px: number) => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const tell = useRef(onHeight);
  tell.current = onHeight;
  useLayoutEffect(() => {
    const el = box.current!;
    const read = () => { if (el.offsetHeight) tell.current(el.offsetHeight); }; // 0: the whole tab is hidden
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return <div ref={box} style={rect ? { left: rect.x, top: rect.y, width: rect.w } : { left: 0, top: 0, width: "100%" }} className="absolute flex flex-col">{children}</div>;
}

const splitsOf = (n: Node): Split[] => (n.kind === "pane" ? [] : [n, ...splitsOf(n.a), ...splitsOf(n.b)]);

/** How long both halves of a split are together, in px. */
function lengthOf(layout: Layout, split: Split, drawn: readonly PaneRect[]): number {
  const own = new Set(panes({ ...layout, root: split }).map((p) => p.id));
  const row = split.dir === "row";
  const mine = drawn.filter((p) => own.has(p.id));
  return Math.max(...mine.map((p) => (row ? p.x + p.w : p.y + p.h))) - Math.min(...mine.map((p) => (row ? p.x : p.y))) - PANE_GAP_PX;
}

/** The layout with the bar of `id` moved to `px` from the start; a pane that would get too small stops it. */
export function dragBar(layout: Layout, id: string, px: number, length: number, size: Size): Layout {
  const split = splitsOf(layout.root).find((s) => s.id === id);
  if (!split || length <= 0) return layout;
  const now = split.ratio * length;
  const back = Math.sign(now - px);
  for (let at = px; back && (now - at) * back > 0; at += back) {
    const next = setRatio(layout, id, at / length);
    if (fits(next, size.w, size.h, PANE_GAP_PX)) return next;
  }
  return layout;
}

/** The bar between two halves: drag or arrow keys move it, a double-click or Enter makes both equal. */
export function PaneDivider({ rect, layout, drawn, size, arrange }: { rect: DividerRect; layout: Layout; drawn: readonly PaneRect[]; size: Size; arrange: (change: (l: Layout) => Layout) => void }) {
  const split = splitsOf(layout.root).find((s) => s.id === rect.id)!;
  const row = rect.dir === "row";
  const length = lengthOf(layout, split, drawn);
  const to = (px: number) => arrange((l) => dragBar(l, split.id, px, length, size));
  const even = () => arrange((l) => { const next = equalize(l, split.id); return fits(next, size.w, size.h, PANE_GAP_PX) ? next : l; });
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const start = split.ratio * length - (row ? e.clientX : e.clientY);
    const moved = (ev: globalThis.PointerEvent) => to(start + (row ? ev.clientX : ev.clientY));
    const up = () => {
      document.body.style.removeProperty("cursor");
      removeEventListener("pointermove", moved);
      removeEventListener("pointerup", up);
      removeEventListener("pointercancel", up);
    };
    document.body.style.cursor = row ? "col-resize" : "row-resize";
    addEventListener("pointermove", moved);
    addEventListener("pointerup", up);
    addEventListener("pointercancel", up);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const by = e.key === (row ? "ArrowLeft" : "ArrowUp") ? -KEY_STEP_PX : e.key === (row ? "ArrowRight" : "ArrowDown") ? KEY_STEP_PX : 0;
    if (!by && e.key !== "Enter") return;
    e.preventDefault();
    if (by) to(split.ratio * length + by); else even();
  };
  return (
    <div role="separator" aria-orientation={row ? "vertical" : "horizontal"} aria-label={SAY().resize} aria-valuemin={10} aria-valuemax={90} aria-valuenow={Math.round(split.ratio * 100)} tabIndex={0} title={SAY().how}
      onPointerDown={onPointerDown} onKeyDown={onKeyDown} onDoubleClick={even} style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}
      className={cn("absolute touch-none bg-border/60 outline-hidden after:absolute after:bg-transparent after:transition-colors hover:after:bg-ring/60 focus-visible:after:bg-ring motion-reduce:after:transition-none",
        row ? "cursor-col-resize after:inset-y-0 after:left-[1.5px] after:w-0.5" : "cursor-row-resize after:inset-x-0 after:top-[1.5px] after:h-0.5")} />
  );
}
