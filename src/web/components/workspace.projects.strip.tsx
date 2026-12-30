import { ChevronsRight } from "lucide-react";
import { NeedsBadge } from "@/components/needs.badge.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { markOfAll, spoken, StateMark } from "@/components/workspace.projects.mark.tsx";
import { SWATCH } from "@/components/workspace.projects.row.tsx";
import { cn } from "@/lib/cn.ts";
import { NEEDS_ICON } from "@/lib/icon.map.ts";
import { useNeeds } from "@/lib/needs.store.ts";
import { anyOf, familyOf, initials, type ProjectNode, type SidebarModel } from "@/lib/workspace.sidebar.model.ts";
import { words } from "../../lang/lang.ts";
import { KeyHint } from "@/components/ui/key.hint.tsx";
import { ariaKeys, useKeyLabel } from "@/lib/shortcuts.keys.ts";

const SAY = words(
  { unread: ", unread", projects: "Projects", expand: "Expand projects", attention: "Needs your attention", needs: (count: number) => `Needs you: ${count || "nothing"}` },
  { unread: ", belum dibaca", projects: "Proyek", expand: "Bentangkan proyek", attention: "Menunggu Anda", needs: (count) => `Menunggu Anda: ${count || "tidak ada"}` },
);

// The collapsed projects pane: an icon strip of project initials with the same marks (working, waiting, failed, unread)
// and the group colour as a ring, plus the attention count and the expand control.

const TILE = `relative inline-flex size-9 flex-none items-center justify-center rounded-lg text-[11px] font-semibold hover:bg-accent max-sm:size-11 ${FOCUS}`;

function Tile({ p, color, selected, onOpen, n }: { p: ProjectNode; color?: string; selected: boolean; onOpen: () => void; n: number }) {
  const m = anyOf(familyOf(p).map((x) => x.markers));
  const mark = markOfAll(m);
  return (
    <li>
      {/* A native title: a tooltip would be clipped by the scrolling strip. */}
        <button type="button" onClick={onOpen} title={`${p.root.name}${n <= 9 ? ` (⌥${n})` : ""}`} aria-label={`${p.root.name}${spoken(mark)}${m.unread ? SAY().unread : ""}`} aria-current={selected ? "page" : undefined}
          className={cn(TILE, selected ? "bg-accent text-foreground ring-2 ring-primary" : "bg-muted text-muted-foreground")}>
          {color && <span aria-hidden className={cn("absolute -bottom-0.5 left-1/2 h-1 w-4 -translate-x-1/2 rounded-full", color)} />}
          {initials(p.root.name)}
          {mark && <span aria-hidden className="absolute -top-1.5 -right-1.5 flex size-5 items-center justify-center rounded-full bg-background"><StateMark mark={mark} /></span>}
          {!mark && m.unread && <span aria-hidden className="absolute -top-0.5 -right-0.5 size-2 rounded-full bg-primary ring-2 ring-background" />}
        </button>
    </li>
  );
}

export function ProjectsStrip({ model, projects, selected, onOpen, onExpand, onInbox }: { model: SidebarModel; /** In the order of the tree; ones left alone for long come last. */ projects: readonly ProjectNode[]; selected: string | undefined; onOpen: (root: string) => void; onExpand: () => void; onInbox: () => void }) {
  const { count } = useNeeds();
  useKeyLabel("collapse"); // draws the button again when the key changes
  const colorOf = new Map(model.groups.flatMap((g) => g.projects.map((p) => [p.root.id, g.group ? SWATCH[g.group.color] : undefined] as const)));
  return (
    <nav aria-label={SAY().projects} className="flex h-full w-[52px] flex-none flex-col items-center gap-1 border-r py-2">
      <Tooltip side="right" content={<span className="flex items-center gap-2">{SAY().expand}<KeyHint id="collapse" /></span>}>
        <button type="button" onClick={onExpand} aria-label={SAY().expand} aria-keyshortcuts={ariaKeys("collapse")} className={cn(TILE, "text-muted-foreground")}><ChevronsRight aria-hidden className="size-4" /></button>
      </Tooltip>
      <Tooltip side="right" content={SAY().attention}>
        <button type="button" onClick={onInbox} aria-label={SAY().needs(count)} className={cn(TILE, "text-muted-foreground")}>
          <NEEDS_ICON aria-hidden className="size-4" />
          <NeedsBadge className="absolute top-0.5 right-0.5" />
        </button>
      </Tooltip>
      <div aria-hidden className="my-1 h-px w-6 bg-border" />
      <ul className="flex min-h-0 flex-1 flex-col items-center gap-1.5 overflow-y-auto overscroll-contain px-1 pt-0.5">
        {projects.map((p, i) => <Tile key={p.root.id} p={p} n={i + 1} color={colorOf.get(p.root.id)} selected={p.root.id === selected} onOpen={() => onOpen(p.root.id)} />)}
      </ul>
    </nav>
  );
}
