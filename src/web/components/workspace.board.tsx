import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Search, X } from "lucide-react";
import { takeEscape } from "@/lib/escape.ts";
import { Z } from "@/lib/layers.ts";
import { BoardCard, BoardColumnView, PinnedStrip } from "@/components/workspace.board.column.tsx";
import { BoardPicker } from "@/components/workspace.board.picker.tsx";
import { buildBoard, edgeScrollSpeed } from "@/lib/workspace.board.ts";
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
// cards drag between columns, Esc or × closes it). A drop sets the tag or pins, through the sidebar's own edits.

interface Props {
  tags: readonly SidebarGroup[]; projects: readonly ProjectNode[]; now: number; selected?: string; editable: boolean;
  /** A project being dragged from the sidebar: the board shows as its drop target. */ dragId?: string | null;
  onTag: (project: string, group: string | null) => void; onPin: (project: string) => void;
  onOpen?: (project: string) => void; onClose: () => void;
  /** The Untagged column's "+": the existing add-project flow (absent: that column has no "+"). */ onAddProject?: () => void;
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

export function WorkspaceBoard({ tags, projects, now, selected, editable, dragId = null, onTag, onPin, onOpen, onClose, onAddProject }: Props) {
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState<string | null>(null); // the tag whose "+" picker is open
  const scroller = useRef<HTMLDivElement>(null);
  const [own, setOwn] = useState<string | null>(null); // a card dragged inside the board
  const drag = dragId ?? own;
  const lang = useLang(); // the board names its Untagged column
  const t = SAY();
  const board = useMemo(() => buildBoard(tags, projects, query), [tags, projects, query, lang]);
  useEdgeAutoscroll(scroller, drag !== null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (takeEscape(e)) onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  if (typeof document === "undefined") return null;
  const dropped = (fn: (project: string) => void) => () => { if (drag) fn(drag); setOwn(null); };
  const card = (n: ProjectNode, compact?: boolean) => (
    <BoardCard key={n.root.id} node={n} now={now} selected={n.root.id === selected} compact={compact} editable={editable}
      onOpen={(id) => { if (onOpen) { onOpen(id); onClose(); } }} onDragStart={setOwn} onDragEnd={() => setOwn(null)} />
  );
  return createPortal(
    <div role="dialog" aria-modal="true" aria-label={t.board} data-tag-overlay="" className={`fixed inset-0 ${Z.overlay} flex flex-col bg-black/50 p-3 sm:p-8`}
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
        <PinnedStrip active={drag !== null} onDrop={dropped(onPin)}>
          {board.pinned.length > 0 ? board.pinned.map((n) => card(n, true)) : <span className="py-1 text-xs text-muted-foreground">{t.nonePinned}</span>}
        </PinnedStrip>
        <div ref={scroller} className="flex min-h-0 flex-1 gap-3 overflow-x-auto pb-1">
          {board.columns.map((c) => (
            <BoardColumnView key={c.id ?? "untagged"} column={c} active={drag !== null} onDrop={dropped((p) => onTag(p, c.id))}
              onAdd={!editable ? undefined : c.id === null ? onAddProject : () => setAdding(adding === c.id ? null : c.id)}
              adding={c.id !== null && adding === c.id ? <BoardPicker tag={c.id} projects={projects} onClose={() => setAdding(null)} onPick={(p) => { onTag(p, c.id); setAdding(null); }} /> : undefined}>
              {c.projects.map((n) => card(n))}
              {c.projects.length === 0 && (c.id === null || adding !== c.id) && <p className="px-1 py-2 text-xs text-muted-foreground">{query.trim() ? t.noMatch : t.drop}</p>}
            </BoardColumnView>
          ))}
        </div>
      </div>
    </div>,
    document.body,
  );
}
