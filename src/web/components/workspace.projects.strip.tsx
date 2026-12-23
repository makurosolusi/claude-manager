import { Bell, ChevronsRight } from "lucide-react";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { markOfAll, spoken, StateMark } from "@/components/workspace.projects.mark.tsx";
import { SWATCH } from "@/components/workspace.projects.row.tsx";
import { cn } from "@/lib/cn.ts";
import { anyOf, familyOf, initials, type ProjectNode, type SidebarModel } from "@/lib/workspace.sidebar.model.ts";

// The collapsed projects pane: an icon strip of project initials with the same marks (working, waiting, failed, unread)
// and the group colour as a ring, plus the attention count and the expand control.

const TILE = `relative inline-flex size-9 flex-none items-center justify-center rounded-lg text-[11px] font-semibold hover:bg-accent max-sm:size-11 ${FOCUS}`;

function Tile({ p, color, selected, onOpen, n }: { p: ProjectNode; color?: string; selected: boolean; onOpen: () => void; n: number }) {
  const m = anyOf(familyOf(p).map((x) => x.markers));
  const mark = markOfAll(m);
  return (
    <li>
      {/* A native title: a tooltip would be clipped by the scrolling strip. */}
        <button type="button" onClick={onOpen} title={`${p.root.name}${n <= 9 ? ` (⌥${n})` : ""}`} aria-label={`${p.root.name}${spoken(mark)}${m.unread ? ", unread" : ""}`} aria-current={selected ? "page" : undefined}
          className={cn(TILE, selected ? "bg-accent text-foreground ring-2 ring-primary" : "bg-muted text-muted-foreground")}>
          {color && <span aria-hidden className={cn("absolute -bottom-0.5 left-1/2 h-1 w-4 -translate-x-1/2 rounded-full", color)} />}
          {initials(p.root.name)}
          {mark && <span aria-hidden className="absolute -top-1 -right-1 flex size-3.5 items-center justify-center rounded-full bg-background"><StateMark mark={mark} /></span>}
          {!mark && m.unread && <span aria-hidden className="absolute -top-0.5 -right-0.5 size-2 rounded-full bg-primary ring-2 ring-background" />}
        </button>
    </li>
  );
}

export function ProjectsStrip({ model, projects, selected, onOpen, onExpand, onInbox }: { model: SidebarModel; /** In the order of the tree; ones left alone for long come last. */ projects: readonly ProjectNode[]; selected: string | undefined; onOpen: (root: string) => void; onExpand: () => void; onInbox: () => void }) {
  const colorOf = new Map(model.groups.flatMap((g) => g.projects.map((p) => [p.root.id, g.group ? SWATCH[g.group.color] : undefined] as const)));
  return (
    <nav aria-label="Projects" className="flex h-full w-[52px] flex-none flex-col items-center gap-1 border-r py-2">
      <Tooltip side="right" content={<span className="flex items-center gap-2">Expand projects<kbd className="font-sans text-muted-foreground">⌘⇧\</kbd></span>}>
        <button type="button" onClick={onExpand} aria-label="Expand projects" aria-keyshortcuts="Meta+Shift+\" className={cn(TILE, "text-muted-foreground")}><ChevronsRight aria-hidden className="size-4" /></button>
      </Tooltip>
      <Tooltip side="right" content="Needs your attention">
        <button type="button" onClick={onInbox} aria-label={`Attention: ${model.attention.length}`} className={cn(TILE, "text-muted-foreground")}>
          <Bell aria-hidden className="size-4" />
          {model.attention.length > 0 && <span aria-hidden className="absolute top-0.5 right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-500 px-1 text-[10px] text-black">{model.attention.length}</span>}
        </button>
      </Tooltip>
      <div aria-hidden className="my-1 h-px w-6 bg-border" />
      <ul className="flex min-h-0 flex-1 flex-col items-center gap-1.5 overflow-y-auto overscroll-contain px-1 pt-0.5">
        {projects.map((p, i) => <Tile key={p.root.id} p={p} n={i + 1} color={colorOf.get(p.root.id)} selected={p.root.id === selected} onOpen={() => onOpen(p.root.id)} />)}
      </ul>
    </nav>
  );
}
