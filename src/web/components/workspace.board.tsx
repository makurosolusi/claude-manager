import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { Search, X } from "lucide-react";
import { Z } from "@/lib/layers.ts";
import { BoardCard, BoardColumnView, PinnedStrip } from "@/components/workspace.board.column.tsx";
import { buildBoard } from "@/lib/workspace.board.ts";
import type { ProjectNode } from "@/lib/workspace.sidebar.model.ts";
import type { SidebarGroup } from "@/lib/workspace.sidebar.ops.ts";

// The Workspace board (as in Orca): every tag as a column of project cards, with a Pinned strip on top. It opens in two
// ways: while a project is dragged in the sidebar (`dragId`, the drop closes it) and from the header button (browse mode,
// cards drag between columns, Esc or × closes it). A drop sets the tag or pins, through the sidebar's own edits.

interface Props {
  tags: readonly SidebarGroup[]; projects: readonly ProjectNode[]; now: number; selected?: string; editable: boolean;
  /** A project being dragged from the sidebar: the board shows as its drop target. */ dragId?: string | null;
  onTag: (project: string, group: string | null) => void; onPin: (project: string) => void;
  onOpen?: (project: string) => void; onClose: () => void;
}

export function WorkspaceBoard({ tags, projects, now, selected, editable, dragId = null, onTag, onPin, onOpen, onClose }: Props) {
  const [query, setQuery] = useState("");
  const [own, setOwn] = useState<string | null>(null); // a card dragged inside the board
  const drag = dragId ?? own;
  const board = useMemo(() => buildBoard(tags, projects, query), [tags, projects, query]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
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
    <div role="dialog" aria-modal="true" aria-label="Workspace board" data-tag-overlay="" className={`fixed inset-0 ${Z.overlay} flex flex-col bg-black/50 p-3 sm:p-8`}
      onMouseDown={(e) => { if (e.target === e.currentTarget && !dragId) onClose(); }}>
      <div className="flex min-h-0 flex-1 flex-col gap-3 rounded-xl border bg-background p-4 text-foreground shadow-xl">
        <header className="flex flex-none items-center gap-3">
          <h2 className="text-base font-semibold">Workspace board</h2>
          <label className="relative ml-auto flex w-full max-w-72 items-center">
            <Search aria-hidden className="pointer-events-none absolute left-2 size-3.5 text-muted-foreground" />
            <input type="search" autoFocus={!dragId} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search workspaces" aria-label="Search workspaces"
              className="h-8 w-full rounded-md border bg-background pl-7 pr-2 text-sm max-sm:h-11" />
          </label>
          <button type="button" onClick={onClose} aria-label="Close the board" className="flex size-8 flex-none items-center justify-center rounded-md hover:bg-surface-hover max-sm:size-11"><X aria-hidden className="size-4" /></button>
        </header>
        <PinnedStrip active={drag !== null} onDrop={dropped(onPin)}>
          {board.pinned.length > 0 ? board.pinned.map((n) => card(n, true)) : <span className="py-1 text-xs text-muted-foreground">Nothing pinned</span>}
        </PinnedStrip>
        <div className="flex min-h-0 flex-1 gap-3 overflow-x-auto pb-1">
          {board.columns.map((c) => (
            <BoardColumnView key={c.id ?? "untagged"} column={c} active={drag !== null} onDrop={dropped((p) => onTag(p, c.id))}>
              {c.projects.map((n) => card(n))}
              {c.projects.length === 0 && <p className="px-1 py-2 text-xs text-muted-foreground">{query.trim() ? "No match" : "Drop a project here"}</p>}
            </BoardColumnView>
          ))}
        </div>
      </div>
    </div>,
    document.body,
  );
}
