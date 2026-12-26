import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Search, X } from "lucide-react";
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
import { BoardColumnView, PinnedStrip, StatusColumn } from "@/components/workspace.board.column.tsx";
import { BoardPicker } from "@/components/workspace.board.picker.tsx";
import { buildBoard, edgeScrollSpeed } from "@/lib/workspace.board.ts";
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
// from the header button (browse mode, Esc or × closes it). A drop sets the tag or pins, through the sidebar's own edits.

const NO_FEED: BoardFeed = { live: [], workers: {}, fresh: false };
/** The widest a column grows, so a few projects make a small centred panel. */
const COLUMN_REM = 26;
const MIN_COLUMNS = 2;

interface Props {
  tags: readonly SidebarGroup[]; projects: readonly ProjectNode[]; now: number; selected?: string; editable: boolean;
  /** A project being dragged from the sidebar: the board shows as its drop target. */ dragId?: string | null;
  onTag: (project: string, group: string | null) => void; onPin: (project: string) => void;
  onOpen?: (project: string) => void; onClose: () => void;
  /** The Untagged column's "+": the existing add-project flow (absent: that column has no "+"). */ onAddProject?: () => void;
  /** What the cards say: the managers list and running helpers the pane holds. */ feed?: BoardFeed;
  view?: "status" | "tag"; onView?: (view: "status" | "tag") => void;
  onMenu?: (at: { x: number; y: number }, node: ProjectNode) => void; onAct?: (act: BoardAct) => void;
  /** The pane's notice (an Undo, a save error): the board covers its usual place. */ notice?: ReactNode;
}

/** While a card is dragged, scrolls the board sideways when the pointer nears the scroller's left or right edge (rAF, faster the closer to the edge). */
function useEdgeAutoscroll(ref: RefObject<HTMLElement | null>, dragging: boolean) {
  useEffect(() => {
    if (!dragging) return;
    let x: number | null = null;
    let raf = 0;
    const onOver = (e: globalThis.DragEvent) => { x = e.clientX; };
    const tick = () => {
      const el = ref.current;
      if (el && x !== null) {
        const r = el.getBoundingClientRect();
        const v = edgeScrollSpeed(x, r.left, r.right);
        if (v !== 0) el.scrollLeft += v;
      }
      raf = requestAnimationFrame(tick);
    };
    document.addEventListener("dragover", onOver);
    raf = requestAnimationFrame(tick);
    return () => { document.removeEventListener("dragover", onOver); cancelAnimationFrame(raf); };
  }, [ref, dragging]);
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

export function WorkspaceBoard({ tags, projects, now, selected, editable, dragId = null, onTag, onPin, onOpen, onClose, onAddProject, feed = NO_FEED, view = "status", onView, onMenu, onAct, notice }: Props) {
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState<string | null>(null); // the tag whose "+" picker is open
  const scroller = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  // Read while rendering: the search box takes the focus before any effect runs.
  const [opener] = useState(() => (typeof document === "undefined" ? null : (document.activeElement as HTMLElement | null)));
  const [own, setOwn] = useState<string | null>(null); // a card dragged inside the board
  const drag = dragId ?? own;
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
  useEdgeAutoscroll(scroller, drag !== null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (!takeEscape(e)) return; if (query) setQuery(""); else onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose, query]);
  useEffect(() => () => { if (!dragId && opener?.isConnected) opener.focus(); }, []);
  if (typeof document === "undefined") return null;
  const dropped = (fn: (project: string) => void) => () => { if (drag) fn(drag); setOwn(null); };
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
        {...(extra?.draggable && { onDragStart: setOwn, onDragEnd: () => setOwn(null) })} />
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
    if (!button.matches("[data-board-open]") || !/^Arrow/.test(e.key)) return;
    const { columns: keys, byKey } = cardButtons(scroller.current);
    const at = [...byKey].find(([, el]) => el === button)?.[0];
    const to = at && nextCard(keys, at, e.key);
    e.preventDefault();
    if (to) byKey.get(to)?.focus();
    else if (e.key === "ArrowUp") search.current?.focus();
  };
  const views = [{ id: "status" as const, label: t.status }, { id: "tag" as const, label: t.tag }];
  return createPortal(
    <div role="dialog" aria-modal="true" aria-label={t.board} data-tag-overlay="" className={`fixed inset-0 ${Z.overlay} flex items-center justify-center bg-black/60 p-3 backdrop-blur-sm sm:p-8`}
      onMouseDown={(e) => { if (e.target === e.currentTarget && !dragId) onClose(); }}>
      <div className="flex max-h-full w-full flex-col gap-4 rounded-2xl border bg-background p-4 text-foreground shadow-2xl sm:p-5" style={{ maxWidth: `${width}rem` }}>
        <header className="flex flex-none flex-wrap items-center gap-x-4 gap-y-2">
          <h2 className="flex-none whitespace-nowrap text-lg font-semibold tracking-tight max-sm:basis-[calc(100%-3.75rem)]">{t.board}</h2>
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
        {shown === "tag" && (board.pinned.length > 0 || drag !== null) && (
          <PinnedStrip active={drag !== null} onDrop={dropped(onPin)}>{board.pinned.map((n) => tagged(n, true))}</PinnedStrip>
        )}
        <div ref={scroller} id={`board-panel-${shown}`} onKeyDown={cardKeys}
          className={`flex min-h-0 flex-col gap-5 overflow-auto overscroll-contain sm:grid sm:auto-cols-[minmax(16rem,1fr)] sm:grid-flow-col sm:gap-4 ${shown === "status" ? "sm:items-start" : ""}`}>
          {shown === "status" ? columns.map((c) => <StatusColumn key={c.id} id={c.id} cards={c.cards} render={(f) => card(f, { tag: tags.find((g) => g.id === f.node.group) })} />) : board.columns.map((c) => (
            <BoardColumnView key={c.id ?? "untagged"} column={c} active={drag !== null} onDrop={dropped((p) => onTag(p, c.id))}
              onAdd={!editable ? undefined : c.id === null ? onAddProject : () => setAdding(adding === c.id ? null : c.id)}
              adding={c.id !== null && adding === c.id ? <BoardPicker tag={c.id} projects={projects} onClose={() => setAdding(null)} onPick={(p) => { onTag(p, c.id); setAdding(null); }} /> : undefined}>
              {c.projects.map((n) => tagged(n))}
              {c.projects.length === 0 && (c.id === null || adding !== c.id) && <p className="px-1 py-2 text-xs text-muted-foreground">{query.trim() ? t.noMatch : t.drop}</p>}
            </BoardColumnView>
          ))}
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
