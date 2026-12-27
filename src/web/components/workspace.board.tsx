import { useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { LayoutGrid, Search, X } from "lucide-react";
import { useWriteMode } from "@/lib/agent.write.ts";
import { takeEscape } from "@/lib/escape.ts";
import { touchScreen } from "@/lib/first.field.ts";
import { useInbox } from "@/lib/use.managers.ts";
import { boardAsk } from "@/components/workspace.board.ask.ts";
import { useBoardDecide } from "@/components/workspace.board.decide.tsx";
import { failureOf, type Failure } from "@/lib/workspace.board.failed.ts";
import type { NeedAct } from "@/lib/overview.suggest.ts";
import { Z } from "@/lib/layers.ts";
import { Button } from "@/components/ui/button.tsx";
import { Tabs } from "@/components/ui/tabs.tsx";
import { BoardBrief } from "@/components/workspace.board.brief.tsx";
import { BoardCard } from "@/components/workspace.board.card.tsx";
import { BoardColumnView, PinnedStrip, SlotList, StatusColumn, type Lift } from "@/components/workspace.board.column.tsx";
import { BoardPicker } from "@/components/workspace.board.picker.tsx";
import { CARD_GAP, CARD_HEIGHT, dropIndex, STRIP_CARD_WIDTH } from "@/lib/board.drag.ts";
import { scrollerSpeed } from "@/lib/drag.autoscroll.ts";
import { buildBoard, edgeScrollSpeed, landingIndex, planMove, type BoardMove, type BoardPlace } from "@/lib/workspace.board.ts";
import { boardBrief, cardFacts, nextCard, statusColumns, type BoardAct, type BoardFeed, type CardFacts } from "@/lib/workspace.board.status.ts";
import { useNeeds } from "@/lib/needs.store.ts";
import type { ProjectNode } from "@/lib/workspace.sidebar.model.ts";
import type { SidebarGroup } from "@/lib/workspace.sidebar.ops.ts";
import { useLang } from "@/lib/lang.use.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { board: "Workspace board", search: "Search workspaces", close: "Close the board", view: "Board view", status: "Status", tag: "Tag", noMatch: "No match", drop: "Drop a project here", empty: "No projects yet", addProject: "Add a project", open: "Open" },
  { board: "Workspace board", search: "Cari workspace", close: "Tutup board", view: "Tampilan board", status: "Status", tag: "Tag", noMatch: "Tidak ada yang cocok", drop: "Taruh proyek di sini", empty: "Belum ada proyek", addProject: "Tambah proyek", open: "Buka" },
);

// The Workspace board: what every project is doing (Status) or the projects by tag (Tag, as in Orca, with a Pinned strip).
// It opens in two ways: while a project is dragged in the sidebar (`dragId`, always the Tag view, the drop closes it) and
// from the header button (browse mode, Esc or × closes it). Tag view cards move by drag or Alt+arrows: while one is held,
// a slot shows where it lands, and the drop stores that place through the sidebar's own edits.

/** How long a placed card stays highlighted. */
const SETTLE_MS = 1000;
/** How long a card takes to slide after a move made with the keys (none under reduced motion). */
const SLIDE_MS = 170;
const NO_FEED: BoardFeed = { live: [], workers: {}, fresh: false };
/** The widest a column grows, so a few projects make a small centred panel. */
const COLUMN_REM = 26;
const MIN_COLUMNS = 2;

interface Props {
  tags: readonly SidebarGroup[]; projects: readonly ProjectNode[]; now: number; selected?: string; editable: boolean;
  /** A project being dragged from the sidebar: the board shows as its drop target. */ dragId?: string | null;
  /** The column "+": puts a project in a tag. */ onTag: (project: string, group: string | null) => void;
  /** A card placed by drag or keys. */ onMove: (move: BoardMove) => void;
  onOpen?: (project: string) => void; onClose: () => void;
  /** The Untagged column's "+": the existing add-project flow (absent: that column has no "+"). */ onAddProject?: () => void;
  /** What the cards say: the managers list and running helpers the pane holds. */ feed?: BoardFeed;
  view?: "status" | "tag"; onView?: (view: "status" | "tag") => void;
  onMenu?: (at: { x: number; y: number }, node: ProjectNode) => void; onAct?: (act: BoardAct) => void;
  /** The pane's notice (an Undo, a save error): the board covers its usual place. */ notice?: ReactNode;
}

/** Where the held card would land; `strip`: the pointer is on the Pinned strip. */
type Aim = BoardPlace & { strip: boolean };

/** While a card is dragged, scrolls the board (and the Pinned strip) when the pointer nears an edge (rAF, faster the closer). */
function useEdgeAutoscroll(ref: RefObject<HTMLElement | null>, dragging: boolean) {
  useEffect(() => {
    if (!dragging) return;
    let at: { x: number; y: number; strip: HTMLElement | null } | null = null;
    let raf = 0;
    const onOver = (e: globalThis.DragEvent) => {
      const pinned = (e.target as HTMLElement | null)?.closest?.<HTMLElement>("[data-board-pinned]");
      at = { x: e.clientX, y: e.clientY, strip: pinned?.querySelector<HTMLElement>("[data-board-list]") ?? null };
    };
    const tick = () => {
      const el = ref.current;
      if (el && at) {
        const r = el.getBoundingClientRect();
        el.scrollLeft += edgeScrollSpeed(at.x, r.left, r.right);
        el.scrollTop += scrollerSpeed(at.y, r, window.innerHeight);
        if (at.strip) {
          const box = at.strip.getBoundingClientRect();
          at.strip.scrollLeft += edgeScrollSpeed(at.x, box.left, box.right);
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

/** The card buttons as columns, in the order shown. A pinned project shows twice, so the key carries its column. */
function cardButtons(root: HTMLElement | null) {
  const byKey = new Map<string, HTMLElement>();
  const columns = [...(root?.querySelectorAll("[data-board-column]") ?? [])].map((column, n) => [...column.querySelectorAll<HTMLElement>("[data-board-open]")].map((button) => {
    const key = `${n}:${button.closest<HTMLElement>("[data-board-card]")!.dataset.boardCard}`;
    byKey.set(key, button);
    return key;
  })).filter((keys) => keys.length > 0);
  return { columns, byKey };
}

export function WorkspaceBoard({ tags: liveTags, projects: liveProjects, now, selected, editable, dragId = null, onTag, onMove, onOpen, onClose, onAddProject, feed = NO_FEED, view = "status", onView, onMenu, onAct, notice }: Props) {
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState<string | null>(null); // the tag whose "+" picker is open
  const dialog = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  // Read while rendering: the search box takes the focus before any effect runs.
  const [opener] = useState(() => (typeof document === "undefined" ? null : (document.activeElement as HTMLElement | null)));
  const [own, setOwn] = useState<string | null>(null); // a card dragged inside the board
  const drag = dragId ?? own;
  const [aim, setAim] = useState<Aim | null>(null);
  const [lifted, setLifted] = useState<Lift | null>(null);
  const [placed, setPlaced] = useState<string | null>(null);
  // While a card is held, live updates wait: nothing moves under the pointer.
  const frozen = useRef<{ tags: readonly SidebarGroup[]; projects: readonly ProjectNode[] } | null>(null);
  frozen.current = drag === null ? null : frozen.current ?? { tags: liveTags, projects: liveProjects };
  const { tags, projects } = frozen.current ?? { tags: liveTags, projects: liveProjects };
  const shown = dragId || !onView ? "tag" : view;
  const lang = useLang(); // the board names its Untagged column
  const t = SAY();
  const needs = useNeeds().view;
  const inbox = useInbox(); // the pending approvals behind a card's Allow and Deny
  const decide = useBoardDecide();
  const readOnly = useWriteMode() === false;
  const known = feed.fresh && needs?.partial.length === 0;
  // What he answered here leaves at once: the approval is gone from the inbox before the lists say so.
  const settled = decide.answered.filter((a) => !inbox.approvals.some((x) => x.status === "pending" && x.managerId === a.chat));
  const gone = new Set(settled.flatMap((a) => a.keys));
  const waiting = (needs?.items ?? []).filter((n) => !n.keys.every((k) => gone.has(k)));
  const cards = projects.map((n) => cardFacts(n, feed, waiting,new Map(settled.map((a) => [a.chat, a.at]))));
  const factsOf = new Map(cards.map((c) => [c.node.root.id, c]));
  const board = useMemo(() => buildBoard(tags, projects, query), [tags, projects, query, lang]);
  const columns = shown === "status" ? statusColumns(cards, query) : [];
  // Counted before the search, so typing never resizes the panel.
  const width = Math.max(MIN_COLUMNS, shown === "status" ? statusColumns(cards, "").length : tags.length + 1) * COLUMN_REM;
  const lift = lifted && lifted.id === drag ? lifted : null;
  const node = projects.find((p) => p.root.id === drag);
  const home = board.columns.find((c) => c.projects.some((p) => p.root.id === drag));
  useEdgeAutoscroll(scroller, drag !== null);
  const remember = useSlideAfterMove(dialog);
  const release = () => { setOwn(null); setAim(null); setLifted(null); };
  const cancel = () => { release(); if (dragId) onClose(); };
  const latest = useRef({ drag, query, cancel, onClose });
  latest.current = { drag, query, cancel, onClose };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!takeEscape(e)) return;
      const { drag, query, cancel, onClose } = latest.current;
      if (drag !== null) cancel(); else if (query) setQuery(""); else onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  // The card leaves its place one frame after the pick up (a change during dragstart cancels the drag in Chromium), and the
  // others slide only from the frame after that. A drag whose dragend never comes ends with the first free mouse move.
  useEffect(() => {
    if (drag === null) return;
    let raf = requestAnimationFrame(() => {
      const held = dialog.current?.querySelector<HTMLElement>(`[data-tag-drop] [data-board-card="${CSS.escape(drag)}"]`);
      setLifted({ id: drag, size: held?.offsetHeight || CARD_HEIGHT, moving: false });
      raf = requestAnimationFrame(() => setLifted((l) => l && { ...l, moving: true }));
    });
    const onEnd = () => latest.current.cancel();
    const onMouse = (e: MouseEvent) => { if (e.buttons === 0) latest.current.cancel(); };
    window.addEventListener("dragend", onEnd);
    window.addEventListener("mousemove", onMouse);
    return () => { cancelAnimationFrame(raf); window.removeEventListener("dragend", onEnd); window.removeEventListener("mousemove", onMouse); };
  }, [drag]);
  useEffect(() => { if (own && !liveProjects.some((p) => p.root.id === own)) release(); }, [own, liveProjects]); // removed meanwhile
  useEffect(() => { if (!placed) return; const timer = setTimeout(() => setPlaced(null), SETTLE_MS); return () => clearTimeout(timer); }, [placed]);
  useEffect(() => () => { if (!dragId && opener?.isConnected) opener.focus(); }, []);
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
      if (move && liveProjects.some((p) => p.root.id === drag)) { onMove(move); setPlaced(drag); }
      release();
      if (dragId) onClose();
    },
  });
  /** Alt+↑/↓ moves within the column, Alt+←/→ to the neighbouring one. */
  const keyMove = (id: string, e: ReactKeyboardEvent | KeyboardEvent) => {
    e.preventDefault();
    const at = board.columns.findIndex((c) => c.projects.some((p) => p.root.id === id));
    const column = board.columns[at];
    if (!column) return;
    const index = column.projects.findIndex((p) => p.root.id === id);
    const up = e.key === "ArrowUp", down = e.key === "ArrowDown";
    const to = up || down ? column : board.columns[at + (e.key === "ArrowLeft" ? -1 : 1)];
    const move = to && planMove(tags, projects, query, id, { group: to.id, index: up ? index - 1 : down ? index + 1 : index });
    if (!move) return;
    const strip = !!(e.currentTarget as HTMLElement).closest?.("[data-board-pinned]");
    remember();
    onMove(move);
    setPlaced(id);
    requestAnimationFrame(() => dialog.current?.querySelector<HTMLElement>(`${strip ? "[data-board-pinned]" : "[data-tag-drop]"} [data-board-card="${CSS.escape(id)}"] [data-board-open]`)?.focus());
  };
  const open = (id: string) => { if (onOpen) { onOpen(id); onClose(); } };
  const askOf = (facts: CardFacts) => (!readOnly && facts.act?.kind === "allow" && facts.act.need ? boardAsk(facts.act.need, inbox) : null);
  const press = (facts: CardFacts, act: NeedAct, deletes?: boolean) => facts.act?.need && decide.decide(facts.node.root.name, facts.act.need, act, inbox.requests, deletes);
  /** Why a stopped card's chat stopped, and its next step; a button that resumes runs here, any other opens the chat. */
  const stopped = (facts: CardFacts): (Failure & { press: () => void }) | undefined => {
    const { lead, act } = facts;
    if (!lead || !act || !(lead.state.state === "failed" || act.need?.kind === "crash")) return;
    const failure = failureOf(feed.live.find((m) => m.id === lead.id));
    const resume = failure.resume && !readOnly && act.need;
    return { ...failure, label: failure.resume && !resume ? t.open : failure.label, press: () => (resume ? press(facts, { kind: "resume", chat: lead.id }) : onAct?.(act)) };
  };
  const card = (facts: CardFacts, extra?: { compact?: boolean; tag?: SidebarGroup; draggable?: boolean }) => {
    const need = facts.act?.need;
    const ask = askOf(facts);
    return (
      <BoardCard key={facts.node.root.id} facts={facts} now={now} selected={facts.node.root.id === selected} editable={editable} compact={extra?.compact} tag={extra?.tag}
        onOpen={open} onMenu={onMenu} onAct={onAct} ask={ask} busy={need?.keys.some((k) => decide.busy.has(k))} onDecide={(b) => press(facts, b.act, ask?.deletes)} failure={stopped(facts)}
        settled={placed === facts.node.root.id} {...(extra?.draggable && { onDragStart: setOwn, onDragEnd: release, onKeyMove: editable ? keyMove : undefined })} />
    );
  };
  const brief = boardBrief(cards);
  const firstStopped = brief.first ? stopped(brief.first) : undefined;
  const tagged = (n: ProjectNode, compact?: boolean) => card(factsOf.get(n.root.id)!, { compact, draggable: true });
  const searchKeys = (e: ReactKeyboardEvent) => {
    if (e.nativeEvent.isComposing || (e.key !== "Enter" && e.key !== "ArrowDown")) return;
    const first = scroller.current?.querySelector<HTMLElement>("[data-board-open]");
    e.preventDefault();
    if (e.key === "Enter") first?.click(); else first?.focus();
  };
  const cardKeys = (e: ReactKeyboardEvent) => {
    const button = e.target as HTMLElement;
    if (e.altKey || !button.matches("[data-board-open]") || !/^Arrow/.test(e.key)) return;
    const { columns: keys, byKey } = cardButtons(scroller.current);
    const at = [...byKey].find(([, el]) => el === button)?.[0];
    const to = at && nextCard(keys, at, e.key);
    e.preventDefault();
    if (to) byKey.get(to)?.focus();
    else if (e.key === "ArrowUp") search.current?.focus();
  };
  const views = [{ id: "status" as const, label: t.status }, { id: "tag" as const, label: t.tag }];
  const originIn = (list: readonly ProjectNode[]): number | null => { const i = list.findIndex((p) => p.root.id === drag); return i < 0 ? null : i; };
  const stripAt = aim?.strip ? pinsBefore + aim.index : originIn(board.pinned);
  return createPortal(
    <div ref={dialog} role="dialog" aria-modal="true" aria-label={t.board} data-tag-overlay="" className={`fixed inset-0 ${Z.overlay} flex items-start justify-center bg-black/60 p-3 backdrop-blur-sm sm:px-8 sm:pb-8 sm:pt-[8vh]`}
      onDragOver={() => setAim(null)} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setAim(null); }}
      onMouseDown={(e) => { if (e.target === e.currentTarget && !dragId) onClose(); }}>
      <div className="flex max-h-full w-full flex-col gap-4 rounded-2xl border bg-background p-4 text-foreground shadow-2xl sm:p-5" style={{ maxWidth: `${width}rem` }}>
        <header className="flex flex-none flex-wrap items-center gap-x-4 gap-y-2">
          <h2 className="flex flex-none items-center gap-1.5 whitespace-nowrap text-lg font-semibold tracking-tight max-sm:basis-[calc(100%-3.75rem)]"><LayoutGrid aria-hidden className="size-4 shrink-0 text-muted-foreground" />{t.board}</h2>
          {onView && !dragId && <div className="max-sm:order-1"><Tabs items={views} value={view} onChange={onView} label={t.view} idBase="board" variant="segment" /></div>}
          <label className="relative ml-auto flex w-full min-w-0 max-w-72 flex-1 items-center max-sm:order-2 max-sm:max-w-none max-sm:basis-0">
            <Search aria-hidden className="pointer-events-none absolute left-2.5 size-3.5 text-muted-foreground" />
            <input ref={search} type="search" autoFocus={!dragId && !touchScreen()} value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={searchKeys} placeholder={t.search} aria-label={t.search}
              className="h-9 w-full rounded-lg border bg-background pl-8 pr-2 text-sm max-sm:h-11" />
          </label>
          <button type="button" onClick={onClose} aria-label={t.close} className="flex size-8 flex-none items-center justify-center rounded-md hover:bg-surface-hover max-sm:ml-auto max-sm:size-11"><X aria-hidden className="size-4" /></button>
        </header>
        {onAct && projects.length > 0 && <BoardBrief brief={brief} asks={firstStopped?.why ?? (brief.first ? askOf(brief.first)?.title : undefined)} offer={firstStopped} known={known} now={now} onOpen={open} onAct={onAct} />}
        {decide.said}
        {shown === "tag" && (
          <PinnedStrip empty={board.pinned.length === 0} active={drag !== null} hot={!!aim?.strip} {...target(null, true)}>
            <SlotList cards={board.pinned} render={(n) => tagged(n, true)} lift={lift && { ...lift, size: STRIP_CARD_WIDTH }} at={stripAt} sideways />
          </PinnedStrip>
        )}
        <div ref={scroller} id={`board-panel-${shown}`} onKeyDown={cardKeys}
          className={`flex min-h-0 flex-col gap-5 overflow-auto overscroll-contain sm:grid sm:auto-cols-[minmax(16rem,1fr)] sm:grid-flow-col sm:gap-4 ${shown === "status" ? "sm:items-start" : ""}`}>
          {shown === "status" ? columns.map((c) => <StatusColumn key={c.id} id={c.id} cards={c.cards} render={(f) => card(f, { tag: tags.find((g) => g.id === f.node.group) })} />) : board.columns.map((c) => {
            const at = aim ? (aim.group === c.id ? aim.index : null) : originIn(c.projects);
            return (
              <BoardColumnView key={c.id ?? "untagged"} column={c} count={lift ? others(c.projects).length + (at === null ? 0 : 1) : c.projects.length}
                hot={!!aim && !aim.strip && aim.group === c.id} {...target(c.id, false)}
                onAdd={!editable ? undefined : c.id === null ? onAddProject : () => setAdding(adding === c.id ? null : c.id)}
                adding={c.id !== null && adding === c.id ? <BoardPicker tag={c.id} projects={projects} onClose={() => setAdding(null)} onPick={(p) => { onTag(p, c.id); setAdding(null); }} /> : undefined}>
                <SlotList cards={c.projects} render={(n) => tagged(n)} lift={lift} at={at} />
                {at === null && c.projects.length === 0 && (c.id === null || adding !== c.id) && <p className="px-1 py-2 text-xs text-muted-foreground">{query.trim() ? t.noMatch : t.drop}</p>}
              </BoardColumnView>
            );
          })}
          {shown === "status" && projects.length > 0 && columns.length === 0 && <p className="px-1 py-2 text-sm text-muted-foreground">{t.noMatch}</p>}
          {shown === "status" && projects.length === 0 && (
            <div className="col-span-full flex flex-col items-center gap-3 py-8 text-sm text-muted-foreground">
              <p>{t.empty}</p>
              {onAddProject && <Button type="button" onClick={onAddProject}>{t.addProject}</Button>}
            </div>
          )}
        </div>
        {notice}
      </div>
    </div>,
    document.body,
  );
}
