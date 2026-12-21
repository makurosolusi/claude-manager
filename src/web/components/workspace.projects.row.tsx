import type { DivisionView } from "../../server/divisions.types.ts";
import { useState, type DragEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { ChevronRight, CircleCheck, CircleDashed, Ellipsis, Folder, GitBranch, GripVertical, House, Loader2, Pin, Plug, Sparkles, SquarePen, SquareTerminal } from "lucide-react";
import { ManagerAvatar } from "@/components/manager.avatar.tsx";
import { ManagerMarkFace } from "@/components/workspace.manager.mark.tsx";
import { cn } from "@/lib/cn.ts";
import { fmtUsd, plural } from "@/lib/format.ts";
import { managerMarkOf } from "@/lib/workspace.manager.mark.ts";
import { modelShort } from "@/lib/workspace.model.ts";
import type { GroupColor } from "@/lib/workspace.sidebar.ops.ts";
import { shortAgo, splitWorktrees, visibleChats, type ChatLine, type Markers, type ProjectNode } from "@/lib/workspace.sidebar.model.ts";

// One project of the sidebar tree, Orca-style: a status glyph, the name in bold, the git chip, a plug when a manager is
// connected and the relative time; its live chats as sub-rows ("+N" for the rest) and its worktrees below.

export const SWATCH: Record<GroupColor, string> = {
  gray: "bg-zinc-400", red: "bg-red-500", orange: "bg-orange-500", amber: "bg-amber-500", green: "bg-green-500",
  teal: "bg-teal-500", blue: "bg-blue-500", violet: "bg-violet-500", pink: "bg-pink-500",
};
/** Row base: 32 px (44 px touch), a left accent bar when selected. */
export const TREE_ROW = "group/row relative flex h-8 w-full cursor-default select-none items-center gap-2 rounded-md px-2 text-[13px] hover:bg-surface-hover max-sm:h-11";
/** A treeitem `li` holds focus; its own row (first child) shows the ring, never a nested item's row. */
export const TREE_ITEM = "outline-hidden [&:focus-visible>div:first-child]:ring-2 [&:focus-visible>div:first-child]:ring-ring";
const SPIN = "size-3.5 flex-none text-amber-500 motion-safe:animate-spin";

/** The marker glyph of a project, group or strip icon: spinner = working, amber dot = needs you, green dot = live, branch = idle repo. */
export function StatusGlyph({ m, live, repo }: { m: Markers; live?: boolean; repo?: boolean }) {
  if (m.working) return <Loader2 role="img" aria-label="Working" className={SPIN} />;
  if (m.needs) return <span role="img" aria-label="Needs you" className="size-2 flex-none rounded-full bg-amber-500 ring-2 ring-amber-500/30 motion-safe:animate-pulse" />;
  if (live) return <span role="img" aria-label="Connected" className="size-2 flex-none rounded-full bg-green-500" />;
  return repo ? <GitBranch aria-hidden className="size-3.5 flex-none text-muted-foreground" /> : <Folder aria-hidden className="size-3.5 flex-none text-muted-foreground" />;
}

export const UnreadDot = () => <span role="img" aria-label="Unread" className="size-1.5 flex-none rounded-full bg-primary" />;

/** Drop line drawn above or below a row while dragging. */
export const DropLine = ({ edge }: { edge: "before" | "after" | null }) =>
  edge && <span aria-hidden className={cn("pointer-events-none absolute inset-x-1 z-10 h-0.5 rounded-full bg-primary", edge === "before" ? "-top-px" : "-bottom-px")} />;

/** The drag handle a draggable row shows on hover (the whole row drags; Alt+↑/↓ or the menu's Move up/down do the same by keyboard). */
export const DragHandle = () => <GripVertical aria-hidden data-drag-handle="" className="pointer-events-none absolute -left-1 top-1/2 size-3 -translate-y-1/2 cursor-grab text-muted-foreground opacity-0 group-hover/row:opacity-100" />;

/** A subtle fill for a chat row with activity: rows never move for it, so the row lights up instead. */
const activityFill = (c: ChatLine) => (c.status === "needs_you" ? "bg-amber-500/[0.07]" : c.status === "working" ? "bg-primary/[0.05]" : undefined);

/** "coder, tester working" when the bots are known, else "Working". */
export const workingLabel = (who: readonly string[] = []): string => (who.length ? `${who.join(", ")} working` : "Working");

/** The status glyph of a chat row. `line` is the Work board's one-line summary: it becomes the glyph's hover title and accessible name. */
export const chatGlyph = (c: ChatLine, who?: readonly string[], line?: string) => {
  // `who` only names a chat that is already working: needs_you and the rest keep their own glyph.
  const name = (fallback: string) => line ?? fallback;
  return c.status === "working" ? <Loader2 role="img" aria-label={name(workingLabel(who))} className={SPIN}><title>{name(workingLabel(who))}</title></Loader2>
    : c.status === "needs_you" ? <span role="img" aria-label={name("Needs you")} title={line} className="mx-0.5 size-2 flex-none rounded-full bg-amber-500" />
    : c.status === "starting" ? <CircleDashed role="img" aria-label={name("Starting")} className="size-3.5 flex-none text-amber-500">{line && <title>{line}</title>}</CircleDashed>
    : c.unread ? <CircleCheck role="img" aria-label={name("Finished")} className="size-3.5 flex-none text-green-600 dark:text-green-500">{line && <title>{line}</title>}</CircleCheck>
    : line ? <span role="img" aria-label={line} title={line} className="mx-1 size-1.5 flex-none rounded-full bg-muted-foreground/50" />
    : <span aria-hidden className="mx-1 size-1.5 flex-none rounded-full bg-muted-foreground/50" />;
};

/** The leading mark of a chat sub-row: its manager's face in the division colour, a neutral spark for plain Claude, nothing for a plain terminal session (its terminal icon says it). */
function ChatMark({ c, teams }: { c: ChatLine; teams?: readonly DivisionView[] }) {
  const mark = managerMarkOf(c.agent, teams);
  if (mark) return mark.implicit ? null : <ManagerMarkFace mark={mark} />; // Default is the norm: no mark, its label rides the avatar tooltip
  return c.terminal ? null : <Sparkles role="img" aria-label="Claude chat" className="size-3 flex-none text-muted-foreground"><title>Claude chat</title></Sparkles>;
}

/** The animal avatar's tooltip: its call name, then who runs it and in which division ("kambing · Run by Max · Default"). */
const avatarHint = (c: ChatLine, teams?: readonly DivisionView[]) => [c.call ?? c.animal, managerMarkOf(c.agent, teams)?.label].filter(Boolean).join(" · ");

export interface RowHandlers {
  focusId: string | null;
  onFocusItem: (id: string) => void;
  onOpen: (root: string, chat?: string) => void;
  onMenu: (at: { x: number; y: number }, node: ProjectNode) => void;
  onChatMenu: (at: { x: number; y: number }, chat: ChatLine) => void;
  /** The bots working in a chat right now, by chat id (the spinner names them). */
  workingOf?: (chatId: string) => string[];
  /** The Work board's one-line summary of a chat (`coder: running "bun test" 12/45m · 3/8 · 2 debt`), by chat id; undefined when the host sent none. */
  lineOf?: (chatId: string) => string | undefined;
  /** The divisions, to tell which manager runs a chat (its face and colour); empty until loaded. */
  teams?: readonly DivisionView[];
  onNewChat: (root: string) => void;
  drag?: { draggable: boolean; onDragStart: (e: DragEvent, id: string) => void; onDragOver: (e: DragEvent, id: string) => void; onDrop: (e: DragEvent, id: string) => void; onDragEnd: () => void; edgeOf: (id: string) => "before" | "after" | null };
  /** Chat rows drag within their project (same calls, keyed by project and chat). */
  chatDrag?: {
    onDragStart: (e: DragEvent, project: string, chat: string) => void; onDragOver: (e: DragEvent, project: string, chat: string) => void;
    onDrop: (e: DragEvent, project: string, chat: string) => void; onDragEnd: () => void; edgeOf: (chat: string) => "before" | "after" | null;
  };
  /** Whether "+N more" is open for a project, and the toggle (kept in the prefs); absent: in memory. */
  isExpanded?: (project: string) => boolean; onExpand?: (project: string, open: boolean) => void;
}

const menuAt = (e: MouseEvent | KeyboardEvent): { x: number; y: number } => {
  if ("clientX" in e && e.clientX) return { x: e.clientX, y: e.clientY };
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
  return { x: r.left + 24, y: r.bottom };
};

/** One treeitem: the `li` takes focus, ARIA state and keys; the row inside it is what you see and click; `group` nests its children (`role="group"` inside the treeitem). */
export function Item({ id, level, label, current, expanded, h, children, className, itemClass, onActivate, onMenu, extra, group, describedBy }: {
  id: string; level: number; label: string; current?: boolean; expanded?: boolean; h: Pick<RowHandlers, "focusId" | "onFocusItem">; children: ReactNode; className?: string; itemClass?: string;
  onActivate: () => void; onMenu?: (at: { x: number; y: number }) => void; extra?: Record<string, unknown>; group?: ReactNode; describedBy?: string;
}) {
  return (
    <li role="treeitem" aria-level={level} aria-label={label} aria-current={current ? "page" : undefined} aria-selected={current ?? false} aria-expanded={expanded} aria-describedby={describedBy}
      data-tree-id={id} tabIndex={h.focusId === id ? 0 : -1} onFocus={(e) => { if (e.target === e.currentTarget) h.onFocusItem(id); }}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onActivate(); }
        else if (onMenu && (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey))) { e.preventDefault(); onMenu(menuAt(e)); }
      }}
      className={cn(TREE_ITEM, itemClass)}>
      <div onClick={onActivate} onContextMenu={onMenu && ((e) => { e.preventDefault(); onMenu(menuAt(e)); })} className={cn(TREE_ROW, className)} {...extra}>{children}</div>
      {group}
    </li>
  );
}

/** A project with its chat sub-rows and worktrees; `selected` draws the Orca card around them. */
export function ProjectRow({ node, level, selected, chatId, now, h, worktree }: { node: ProjectNode; level: number; selected: string | undefined; chatId: string | undefined; now: number; h: RowHandlers; worktree?: boolean }) {
  const { root, markers, git } = node;
  const id = root.id;
  const isSel = selected === id;
  const [localAll, setLocalAll] = useState(false);
  const allChats = h.isExpanded?.(id) ?? localAll; // "+N more" shows every chat inline, per project
  const setAllChats = (on: boolean) => (h.onExpand ? h.onExpand(id, on) : setLocalAll(on));
  const shownChats = visibleChats(node.chats, allChats, chatId); // the open chat always shows, even past the cut
  const extraChats = node.chats.length - shownChats.length;
  const cd = h.chatDrag;
  const chatDragProps = (c: ChatLine) => cd ? {
    draggable: true, onDragStart: (e: DragEvent) => cd.onDragStart(e, id, c.id), onDragOver: (e: DragEvent) => cd.onDragOver(e, id, c.id),
    onDrop: (e: DragEvent) => cd.onDrop(e, id, c.id), onDragEnd: cd.onDragEnd,
  } : undefined;
  const [showOld, setShowOld] = useState(false); // old agent worktrees stay folded until asked
  const [wtOpen, setWtOpen] = useState(true); // the "N worktrees" row folds all of them (per project, in memory only)
  const { fresh, old } = splitWorktrees(node.worktrees, now);
  const worktreeRow = (w: ProjectNode) => <ProjectRow key={w.root.id} node={w} level={level + 1} selected={selected} chatId={chatId} now={now} h={h} worktree />;
  const d = h.drag;
  const dragProps = d && !worktree && !node.synthetic ? {
    draggable: d.draggable, onDragStart: (e: DragEvent) => d.onDragStart(e, id), onDragOver: (e: DragEvent) => d.onDragOver(e, id),
    onDrop: (e: DragEvent) => d.onDrop(e, id), onDragEnd: d.onDragEnd,
  } : {};
  const name = worktree && git?.branch ? git.branch : root.name;
  const spentToday = node.costToday > 0 ? `Spent today ${fmtUsd(node.costToday)}` : ""; // in the name's tooltip: the row has no room for it
  const twoLines = !worktree && !!git?.branch; // the branch sits under the name
  // The open chat's sub-row carries the selection when it is shown; the project row then steps back to a lighter fill.
  const chatShown = isSel && shownChats.some((c) => c.id === chatId);
  const hasKids = node.chats.length > 0 || node.worktrees.length > 0;
  const kids = hasKids ? (
      <ul role="group" className="flex flex-col pb-0.5">
        {shownChats.map((c) => {
          const callText = c.call || managerMarkOf(c.agent, h.teams)?.label; // the manager's name beside its face, readable without hovering
          return (
            <Item key={c.id} id={`chat:${c.id}`} level={level + 1} label={`${c.title}${c.call ? `, ${c.call}` : ""}${managerMarkOf(c.agent, h.teams) ? `, ${managerMarkOf(c.agent, h.teams)!.label}` : ""}${c.terminal ? ", in terminal" : ""}${c.unread ? ", unread" : ""}`} current={c.id === chatId} h={h} onActivate={() => h.onOpen(id, c.id)} onMenu={c.terminal ? undefined : (at) => h.onChatMenu(at, c)} extra={chatDragProps(c)} className={cn("h-auto min-h-7 flex-col items-stretch justify-center gap-0.5 py-1 pl-6 max-sm:h-auto max-sm:min-h-11", c.id === chatId ? "bg-tone-info-bg" : activityFill(c))}>
              {cd && <><DropLine edge={cd.edgeOf(c.id)} /><DragHandle /></>}
              {/* Row 1: the icons and the age; row 2: the title at full width, two lines at most. */}
              <div className="flex min-w-0 items-center gap-2">
                {chatGlyph(c, c.terminal ? c.bots : h.workingOf?.(c.id), c.terminal ? undefined : h.lineOf?.(c.id))}
                <ChatMark c={c} teams={h.teams} />
                {c.animal && <ManagerAvatar animal={c.animal} call={c.call} size={16} hint={avatarHint(c, h.teams)} />}
                {c.terminal && <SquareTerminal role="img" aria-label="In terminal" className="size-3 flex-none text-muted-foreground"><title>Runs in a terminal</title></SquareTerminal>}
                {c.pinned && <Pin role="img" aria-label="Pinned" className="size-3 flex-none text-muted-foreground" />}
                {c.model && <span title={c.model} className="flex-none text-[11px] text-fg-subtle">{modelShort(c.model)}</span>}
                {callText ? <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{callText}</span> : <span className="flex-1" />}
                <span className="flex-none text-[11px] text-muted-foreground tabular-nums group-hover/row:hidden">{shortAgo(c.at, now)}</span>
                {!c.terminal && <button type="button" tabIndex={-1} aria-label={`More for ${c.title}`} onClick={(e) => { e.stopPropagation(); h.onChatMenu(menuAt(e), c); }} className="hidden size-6 flex-none items-center justify-center rounded hover:bg-accent group-hover/row:inline-flex"><Ellipsis aria-hidden className="size-3.5" /></button>}
              </div>
              <span title={c.title} className={cn("line-clamp-2 min-w-0 break-words text-[13px] leading-snug", c.unread ? "font-semibold text-foreground" : c.id === chatId ? "font-medium text-foreground" : "text-muted-foreground")}>{c.title}</span>
            </Item>
          );
        })}
        {extraChats > 0 && (
          <Item id={`more:${id}`} level={level + 1} label={allChats ? `Show fewer chats in ${root.name}` : `${extraChats} more chats in ${root.name}`} expanded={allChats} h={h} onActivate={() => setAllChats(!allChats)} className="h-6 pl-6 text-[11px] text-muted-foreground max-sm:h-11">{allChats ? "Show less" : `+${extraChats} more`}</Item>
        )}
        {node.worktrees.length > 0 && (
          <Item id={`wt:${id}`} level={level + 1} label={`${plural(node.worktrees.length, "worktree")} in ${root.name}, ${wtOpen ? "shown" : "folded"}`} expanded={wtOpen} h={h} onActivate={() => setWtOpen((s) => !s)}
            className="h-6 pl-6 text-[11px] text-muted-foreground max-sm:h-11"><ChevronRight aria-hidden className={cn("size-3 flex-none motion-safe:transition-transform", wtOpen && "rotate-90")} />{plural(node.worktrees.length, "worktree")}</Item>
        )}
        {wtOpen && fresh.map(worktreeRow)}
        {wtOpen && old.length > 0 && (
          <Item id={`old:${id}`} level={level + 1} label={`${old.length} old worktrees in ${root.name}, ${showOld ? "shown" : "folded"}`} expanded={showOld} h={h} onActivate={() => setShowOld((s) => !s)}
            className="h-6 pl-6 text-[11px] text-muted-foreground max-sm:h-11"><ChevronRight aria-hidden className={cn("size-3 flex-none motion-safe:transition-transform", showOld && "rotate-90")} />+{old.length} old worktrees</Item>
        )}
        {wtOpen && showOld && old.map(worktreeRow)}
      </ul>
  ) : undefined;
  return (
    <Item itemClass={cn("relative", !worktree && "my-0.5", isSel && "rounded-lg border bg-card shadow-xs", !isSel && !worktree && "rounded-lg border border-border/60 bg-muted/30 dark:bg-white/[0.03]")} id={id} level={level} label={`${name}${markers.needs ? ", needs you" : markers.working ? ", working" : ""}${markers.unread ? ", unread" : ""}`} current={isSel && !chatShown}
        expanded={hasKids ? true : undefined} h={h} onActivate={() => h.onOpen(node.synthetic ? (node.worktrees[0]?.root.id ?? id) : id)} onMenu={node.synthetic ? undefined : (at) => h.onMenu(at, node)} extra={dragProps} group={kids}
        className={cn(worktree && "pl-6", twoLines && "h-auto min-h-8 py-1", isSel && (chatShown ? "bg-tone-info-bg/40" : "bg-tone-info-bg"))}>
        <DropLine edge={d && !worktree ? d.edgeOf(id) : null} />
        {d?.draggable && !worktree && !node.synthetic && <DragHandle />}
        <StatusGlyph m={markers} live={node.live} repo={!!git} />
        <span className="flex min-w-0 flex-1 flex-col leading-tight">
          <span className="flex min-w-0 items-center gap-1.5">
            <span title={spentToday ? `${root.path_display}\n${spentToday}` : root.path_display} className={cn("min-w-0 truncate", worktree && !isSel ? "font-medium" : "font-semibold text-foreground")}>{name}</span>
            {worktree && git?.dirty && <span role="img" aria-label="Uncommitted changes" className="size-1.5 flex-none rounded-full bg-amber-500" />}
            {worktree && git?.merged && <span role="img" aria-label="Merged" title="Merged: its work is already in the main branch" className="flex-none rounded border px-1 text-[10px] text-muted-foreground">merged</span>}
            {git?.main && node.worktrees.length > 0 && <House role="img" aria-label="Main checkout" className="size-3 flex-none text-muted-foreground" />}
            {node.pinned && <Pin role="img" aria-label="Pinned" className="size-3 flex-none text-muted-foreground" />}
            {node.synthetic && <span title="This repo is not in your project list; its worktrees are" className="flex-none rounded border border-dashed px-1 text-[10px] text-muted-foreground">not opened</span>}
          </span>
          {!worktree && git?.branch && (
            <span data-slot="branch" className="flex min-w-0 items-center gap-1 text-[11px] text-muted-foreground" title={`Branch ${git.branch}${git.dirty ? ", uncommitted changes" : ""}`}>
              <span className="truncate">{git.branch}</span>{git.dirty && <span role="img" aria-label="Uncommitted changes" className="size-1.5 flex-none rounded-full bg-amber-500" />}
            </span>
          )}
        </span>
        {node.live && <Plug role="img" aria-label="Manager connected" className="size-3 flex-none text-muted-foreground group-hover/row:hidden" />}
        {markers.unread && <UnreadDot />}
        <span className="w-8 flex-none text-right text-[11px] text-muted-foreground tabular-nums group-hover/row:hidden">{shortAgo(node.at, now)}</span>
        {!node.synthetic && <span className="hidden flex-none items-center gap-0.5 group-hover/row:flex">
          <button type="button" tabIndex={-1} aria-label={`New chat in ${root.name}`} onClick={(e) => { e.stopPropagation(); h.onNewChat(id); }} className="inline-flex size-6 items-center justify-center rounded hover:bg-accent"><SquarePen aria-hidden className="size-3.5" /></button>
          <button type="button" tabIndex={-1} aria-label={`More for ${root.name}`} onClick={(e) => { e.stopPropagation(); h.onMenu(menuAt(e), node); }} className="inline-flex size-6 items-center justify-center rounded hover:bg-accent"><Ellipsis aria-hidden className="size-3.5" /></button>
        </span>}
    </Item>
  );
}

