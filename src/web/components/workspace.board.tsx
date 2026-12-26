import { useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Search, X } from "lucide-react";
import { takeEscape } from "@/lib/escape.ts";
import { Z } from "@/lib/layers.ts";
import { BoardCard, BoardColumnView, PinnedStrip, SlotList, type Lift } from "@/components/workspace.board.column.tsx";
import { BoardPicker } from "@/components/workspace.board.picker.tsx";
import { CARD_GAP, CARD_HEIGHT, dropIndex, STRIP_CARD_WIDTH } from "@/lib/board.drag.ts";
import { scrollerSpeed } from "@/lib/drag.autoscroll.ts";
import { buildBoard, edgeScrollSpeed, landingIndex, planMove, type BoardMove, type BoardPlace } from "@/lib/workspace.board.ts";
import type { ProjectNode } from "@/lib/workspace.sidebar.model.ts";
import type { SidebarGroup } from "@/lib/workspace.sidebar.ops.ts";
import { useLang } from "@/lib/lang.use.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { board: "Workspace board", search: "Search workspaces", close: "Close the board", nonePinned: "Nothing pinned", noMatch: "No match", drop: "Drop a project here" },
  { board: "Workspace board", search: "Cari workspace", close: "Tutup board", nonePinned: "Belum ada yang disematkan", noMatch: "Tidak ada yang cocok", drop: "Taruh proyek di sini" },
);

// The Workspace board (as in Orca): every tag as a column of project cards, with a Pinned strip on top. It opens in two
// ways: while a project is dragged in the sidebar (`dragId`, the drop closes it) and from the header button (browse mode,
// cards move by drag or Alt+arrows, Esc or × closes it). While a card is held, a slot shows where it lands; the drop
// stores that place through the sidebar's own edits.

/** How long a placed card stays highlighted. */
const SETTLE_MS = 1000;
/** How long a card takes to slide after a move made with the keys (0 under reduced motion). */
const SLIDE_MS = 170;

interface Props {
  tags: readonly SidebarGroup[]; projects: readonly ProjectNode[]; now: number; selected?: string; editable: boolean;
  /** A project being dragged from the sidebar: the board shows as its drop target. */ dragId?: string | null;
  /** The column "+": puts a project in a tag. */ onTag: (project: string, group: string | null) => void;
  /** A card placed by drag or keys. */ onMove: (move: BoardMove) => void;
  onOpen?: (project: string) => void; onClose: () => void;
  /** The Untagged column's "+": the existing add-project flow (absent: that column has no "+"). */ onAddProject?: () => void;
  /** The outcome line with its Undo, shown under the columns. */ notice?: ReactNode;
}

/** Where the held card would land; `strip`: the pointer is on the Pinned strip. */
type Aim = BoardPlace & { strip: boolean };

/** While a card is dragged, scrolls the board sideways and the list under the pointer when it nears an edge (rAF, faster the closer). */
function useEdgeAutoscroll(ref: RefObject<HTMLElement | null>, dragging: boolean) {
  useEffect(() => {
    if (!dragging) return;
    let at: { x: number; y: number; list: HTMLElement | null } | null = null;
    let raf = 0;
    const onOver = (e: globalThis.DragEvent) => {
      const over = (e.target as HTMLElement | null)?.closest?.<HTMLElement>("[data-tag-drop], [data-board-pinned]");
      at = { x: e.clientX, y: e.clientY, list: over?.querySelector<HTMLElement>("[data-board-list]") ?? null };
    };
    const tick = () => {
      const el = ref.current;
      if (el && at) {
        const r = el.getBoundingClientRect();
        el.scrollLeft += edgeScrollSpeed(at.x, r.left, r.right);
        if (at.list) {
          const box = at.list.getBoundingClientRect();
          at.list.scrollTop += scrollerSpeed(at.y, box, window.innerHeight);
          at.list.scrollLeft += edgeScrollSpeed(at.x, box.left, box.right);
        }
      }
      raf = requestAnimationFrame(tick);
    };
    document.addEventListener("dragover", onOver);
    raf = requestAnimationFrame(tick);
    return () => { document.removeEventListener("dragover", onOver); cancelAnimationFrame(raf); };
  }, [ref, dragging]);
}

/** A move made with the keys slides the cards from where they were; returns the call that remembers where they are. */
function useSlideAfterMove(root: RefObject<HTMLElement | null>): () => void {
  const was = useRef<Map<string, DOMRect> | null>(null);
  const cards = () => [...(root.current?.querySelectorAll<HTMLElement>("[data-board-card]") ?? [])];
  const keyOf = (el: HTMLElement) => `${el.closest("[data-board-pinned]") ? "pinned" : ""}:${el.dataset.boardCard}`;
  useLayoutEffect(() => {
    const before = was.current;
    was.current = null;
    if (!before || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    for (const el of cards()) {
      const old = before.get(keyOf(el));
      if (!old) continue;
      const now = el.getBoundingClientRect();
      if (old.left !== now.left || old.top !== now.top) el.animate?.([{ transform: `translate(${old.left - now.left}px,${old.top - now.top}px)` }, { transform: "none" }], { duration: SLIDE_MS, easing: "ease-out" });
    }
  });
  return () => { was.current = new Map(cards().map((el) => [keyOf(el), el.getBoundingClientRect()])); };
}

export function WorkspaceBoard({ tags: liveTags, projects: liveProjects, now, selected, editable, dragId = null, onTag, onMove, onOpen, onClose, onAddProject, notice }: Props) {
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState<string | null>(null); // the tag whose "+" picker is open
  const dialog = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const [own, setOwn] = useState<string | null>(null); // a card dragged inside the board
  const drag = dragId ?? own;
  const [aim, setAim] = useState<Aim | null>(null);
  const [lifted, setLifted] = useState<{ id: string; size: number; moving: boolean } | null>(null);
  const [settled, setSettled] = useState<string | null>(null);
  // While a card is held, live updates wait: nothing moves under the pointer.
  const held = useRef<{ tags: readonly SidebarGroup[]; projects: readonly ProjectNode[] } | null>(null);
  held.current = drag === null ? null : held.current ?? { tags: liveTags, projects: liveProjects };
  const { tags, projects } = held.current ?? { tags: liveTags, projects: liveProjects };
  const lang = useLang(); // the board names its Untagged column
  const t = SAY();
  const board = useMemo(() => buildBoard(tags, projects, query), [tags, projects, query, lang]);
  const lift: Lift | null = lifted && lifted.id === drag ? lifted : null;
  const node = projects.find((p) => p.root.id === drag);
  const home = board.columns.find((c) => c.projects.some((p) => p.root.id === drag));
  useEdgeAutoscroll(scroller, drag !== null);
  const remember = useSlideAfterMove(dialog);

  const release = () => { setOwn(null); setAim(null); setLifted(null); };
  const cancel = () => { release(); if (dragId) onClose(); };
  const latest = useRef({ drag, cancel, onClose });
  latest.current = { drag, cancel, onClose };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (!takeEscape(e)) return; if (latest.current.drag !== null) latest.current.cancel(); else latest.current.onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  // The card leaves its place one frame after the pick up (a change during dragstart cancels the drag in Chromium), and the
  // others slide only from the frame after that. A drag whose dragend never comes ends with the first free mouse move.
  useEffect(() => {
    if (drag === null) return;
    let raf = requestAnimationFrame(() => {
      const card = dialog.current?.querySelector<HTMLElement>(`[data-tag-drop] [data-board-card="${CSS.escape(drag)}"]`);
      setLifted({ id: drag, size: card?.offsetHeight || CARD_HEIGHT, moving: false });
      raf = requestAnimationFrame(() => setLifted((l) => l && { ...l, moving: true }));
    });
    const onEnd = () => latest.current.cancel();
    const onMouse = (e: MouseEvent) => { if (e.buttons === 0) latest.current.cancel(); };
    window.addEventListener("dragend", onEnd);
    window.addEventListener("mousemove", onMouse);
    return () => { cancelAnimationFrame(raf); window.removeEventListener("dragend", onEnd); window.removeEventListener("mousemove", onMouse); };
  }, [drag]);
  useEffect(() => { if (own && !liveProjects.some((p) => p.root.id === own)) release(); }, [own, liveProjects]); // removed meanwhile
  useEffect(() => { if (!settled) return; const timer = setTimeout(() => setSettled(null), SETTLE_MS); return () => clearTimeout(timer); }, [settled]);
  if (typeof document === "undefined") return null;

  /** The pinned cards of the columns before the held card's own: where its stretch of the Pinned strip starts. */
  const pinsBefore = home ? board.columns.slice(0, board.columns.indexOf(home)).flatMap((c) => c.projects).filter((p) => p.pinned && p.root.id !== drag).length : 0;
  const others = (list: readonly ProjectNode[]) => list.filter((p) => p.root.id !== drag);

  /** The place under the pointer in a column or on the strip. */
  const placeAt = (e: DragEvent, group: string | null, strip: boolean): Aim | null => {
    const list = (e.currentTarget as HTMLElement).querySelector<HTMLElement>("[data-board-list]");
    const column = board.columns.find((c) => c.id === (strip ? home?.id : group));
    if (!drag || !node || !list || !column) return null;
    const rect = list.getBoundingClientRect();
    const items = [...list.querySelectorAll<HTMLElement>("[data-board-item]")].filter((el) => el.getAttribute("data-board-item") !== drag);
    const boxes = items.map((el) => (strip ? { start: el.offsetLeft, size: el.offsetWidth } : { start: el.offsetTop, size: el.offsetHeight }));
    const pos = strip ? e.clientX - rect.left + list.scrollLeft : e.clientY - rect.top + list.scrollTop;
    const index = dropIndex(pos, boxes, (strip ? STRIP_CARD_WIDTH : lift?.size ?? CARD_HEIGHT) + CARD_GAP);
    return { group: column.id, strip, pin: strip, index: landingIndex(others(column.projects), node.pinned || strip, strip ? index - pinsBefore : index) };
  };
  const target = (group: string | null, strip: boolean) => ({
    onDragOver: (e: DragEvent) => {
      e.stopPropagation();
      const next = placeAt(e, group, strip);
      if (!next) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      if (!aim || aim.group !== next.group || aim.strip !== next.strip || aim.index !== next.index) setAim(next);
    },
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const place = placeAt(e, group, strip);
      const move = place && drag && planMove(tags, projects, query, drag, place);
      if (move && liveProjects.some((p) => p.root.id === drag)) { onMove(move); setSettled(drag); }
      release();
      if (dragId) onClose();
    },
  });

  /** Alt+↑/↓ moves within the column, Alt+←/→ to the neighbouring one. */
  const keyMove = (id: string, e: ReactKeyboardEvent) => {
    e.preventDefault();
    const at = board.columns.findIndex((c) => c.projects.some((p) => p.root.id === id));
    const column = board.columns[at];
    if (!column) return;
    const index = column.projects.findIndex((p) => p.root.id === id);
    const up = e.key === "ArrowUp", down = e.key === "ArrowDown";
    const to = up || down ? column : board.columns[at + (e.key === "ArrowLeft" ? -1 : 1)];
    if (!to) return;
    const move = planMove(tags, projects, query, id, { group: to.id, index: up ? index - 1 : down ? index + 1 : index });
    if (!move) return;
    const strip = !!(e.currentTarget as HTMLElement).closest?.("[data-board-pinned]");
    remember();
    onMove(move);
    setSettled(id);
    requestAnimationFrame(() => dialog.current?.querySelector<HTMLElement>(`${strip ? "[data-board-pinned]" : "[data-tag-drop]"} [data-board-card="${CSS.escape(id)}"]`)?.focus());
  };

  const card = (n: ProjectNode, compact?: boolean) => (
    <BoardCard node={n} now={now} selected={n.root.id === selected} compact={compact} editable={editable} settled={settled === n.root.id}
      onOpen={(id) => { if (onOpen) { onOpen(id); onClose(); } }} onDragStart={setOwn} onDragEnd={release} onKeyMove={keyMove} />
  );
  const originIn = (list: readonly ProjectNode[]): number | null => { const i = list.findIndex((p) => p.root.id === drag); return i < 0 ? null : i; };
  const stripAt = aim?.strip ? pinsBefore + aim.index : originIn(board.pinned);
  return createPortal(
    <div ref={dialog} role="dialog" aria-modal="true" aria-label={t.board} data-tag-overlay="" className={`fixed inset-0 ${Z.overlay} flex flex-col bg-black/50 p-3 sm:p-8`}
      onDragOver={() => setAim(null)} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setAim(null); }}
      onMouseDown={(e) => { if (e.target === e.currentTarget && !dragId) onClose(); }}>
      <div className="flex min-h-0 flex-1 flex-col gap-3 rounded-xl border bg-background p-4 text-foreground shadow-xl">
        <header className="flex flex-none items-center gap-3">
          <h2 className="flex-none whitespace-nowrap text-base font-semibold">{t.board}</h2>
          <label className="relative ml-auto flex w-full min-w-0 max-w-72 items-center">
            <Search aria-hidden className="pointer-events-none absolute left-2 size-3.5 text-muted-foreground" />
            <input type="search" autoFocus={!dragId} value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t.search} aria-label={t.search}
              className="h-8 w-full rounded-md border bg-background pl-7 pr-2 text-sm max-sm:h-11" />
          </label>
          <button type="button" onClick={onClose} aria-label={t.close} className="flex size-8 flex-none items-center justify-center rounded-md hover:bg-surface-hover max-sm:size-11"><X aria-hidden className="size-4" /></button>
        </header>
        <PinnedStrip hot={!!aim?.strip} {...target(null, true)}>
          <SlotList cards={board.pinned} render={(n) => card(n, true)} lift={lift && { ...lift, size: STRIP_CARD_WIDTH }} at={stripAt} sideways />
          {board.pinned.length === 0 && !aim?.strip && <span className="py-1 text-xs text-muted-foreground">{t.nonePinned}</span>}
        </PinnedStrip>
        <div ref={scroller} className="flex min-h-0 flex-1 gap-3 overflow-x-auto pb-1">
          {board.columns.map((c) => {
            const at = aim ? (aim.group === c.id ? aim.index : null) : originIn(c.projects);
            const count = lift ? others(c.projects).length + (at === null ? 0 : 1) : c.projects.length;
            return (
              <BoardColumnView key={c.id ?? "untagged"} column={c} count={count} hot={!!aim && !aim.strip && aim.group === c.id} {...target(c.id, false)}
                onAdd={!editable ? undefined : c.id === null ? onAddProject : () => setAdding(adding === c.id ? null : c.id)}
                adding={c.id !== null && adding === c.id ? <BoardPicker tag={c.id} projects={projects} onClose={() => setAdding(null)} onPick={(p) => { onTag(p, c.id); setAdding(null); }} /> : undefined}>
                <SlotList cards={c.projects} render={card} lift={lift} at={at} />
                {at === null && c.projects.length === 0 && (c.id === null || adding !== c.id) && <p className="px-1 py-2 text-xs text-muted-foreground">{query.trim() ? t.noMatch : t.drop}</p>}
              </BoardColumnView>
            );
          })}
        </div>
        {notice && <div className="flex-none">{notice}</div>}
      </div>
    </div>,
    document.body,
  );
}
