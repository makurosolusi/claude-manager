import { useRef, useState, type ComponentType, type DragEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { ChevronRight, CircleCheck, Coins, Ellipsis, FolderGit2, GitBranch, GripVertical, type LucideIcon } from "lucide-react";
import { CURRENT, CURRENT_PARENT } from "@/components/workspace.projects.box.ts";
import { RenameLine, ROW_MORE, type RenameDone } from "@/components/workspace.recents.parts.tsx";
import { isPerson } from "@/components/manager.avatar.tsx";
import { DotLine, ReadyDot, RowMeta, StateMark, StateWords, UnreadCount, UnreadDot, unreadIn, WhoMark } from "@/components/workspace.projects.mark.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { projectState } from "../../board/work.state.ts";
import { cn } from "@/lib/cn.ts";
import { fmtInt, fmtUsd, plural } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";
import type { GroupColor } from "@/lib/workspace.sidebar.ops.ts";
import { familyOf, splitWorktrees, statesOf, type ProjectNode } from "@/lib/workspace.sidebar.model.ts";
import { isCentralRow } from "@/lib/central.ts";
import type { ChatLine } from "@/lib/workspace.sidebar.model.ts";
import { busyManagers, lastManager, managersOf, MANAGERS_SHOWN, whoOf } from "@/lib/workspace.sidebar.managers.ts";
import { chatWords, markOf, MARKS, projectWords } from "@/lib/workspace.sidebar.words.ts";
import { useStill } from "@/lib/workspace.still.ts";

// One project of the sidebar tree: its name with its state badge, then on one line its branch, uncommitted changes, today's cost,
// chat count and how long ago. Under it, on one guide line and one indent step in: who works, waits or stopped there by face and name, its chats and
// its worktrees. While its chats are folded it also names its last manager and what happens there.

const SAY = words(
  {
    branch: (name: string, dirty: boolean) => `Branch ${name}${dirty ? ", uncommitted changes" : ""}`, mergedHint: "Merged: its work is already in the main branch",
    synthetic: "This repo is not in your project list; its worktrees are", spent: (usd: string) => `Spent today ${usd}`, pinned: "Pinned", notOpened: "Not opened", dirty: "Uncommitted changes", merged: "Merged",
    count: (n: number) => plural(n, "worktree"), group: (n: number, project: string, shown: boolean) => `${plural(n, "worktree")} in ${project}, ${shown ? "shown" : "folded"}`,
    old: (n: number) => `+${n} old worktrees`, oldGroup: (n: number, project: string, shown: boolean) => `${n} old worktrees in ${project}, ${shown ? "shown" : "folded"}`, unread: ", unread", more: (name: string) => `More for ${name}`,
    moreBusy: (n: number) => `+${n} more`, moreIn: (n: number, project: string) => `${plural(n, "more manager")} in ${project}`, fewer: "Show fewer", fewerIn: (project: string) => `Show fewer managers in ${project}`,
    dirtyShort: "Uncommitted", chats: (n: number) => plural(n, "chat"), chatsGroup: (n: number, project: string, shown: boolean) => `${plural(n, "chat")} in ${project}, ${shown ? "shown" : "folded"}`,
    moreChats: (n: number, project: string) => `${plural(n, "more chat")} in ${project}`, fewerChats: (project: string) => `Show fewer chats in ${project}`,
  },
  {
    branch: (name, dirty) => `Branch ${name}${dirty ? ", ada perubahan belum di-commit" : ""}`, mergedHint: "Sudah di-merge: hasilnya ada di branch utama",
    synthetic: "Repo ini tidak ada di list proyek Anda; worktree-nya ada", spent: (usd) => `Biaya hari ini ${usd}`, pinned: "Disematkan", notOpened: "Belum dibuka", dirty: "Belum di-commit", merged: "Sudah di-merge",
    count: (n) => `${fmtInt(n)} worktree`, group: (n, project, shown) => `${fmtInt(n)} worktree di ${project}, ${shown ? "ditampilkan" : "dilipat"}`,
    old: (n) => `+${fmtInt(n)} worktree lama`, oldGroup: (n, project, shown) => `${fmtInt(n)} worktree lama di ${project}, ${shown ? "ditampilkan" : "dilipat"}`, unread: ", belum dibaca", more: (name) => `Menu untuk ${name}`,
    moreBusy: (n) => `+${fmtInt(n)} lagi`, moreIn: (n, project) => `${fmtInt(n)} manager lagi di ${project}`, fewer: "Lebih sedikit", fewerIn: (project) => `Lebih sedikit manager di ${project}`,
    dirtyShort: "Belum di-commit", chats: (n) => `${fmtInt(n)} chat`, chatsGroup: (n, project, shown) => `${fmtInt(n)} chat di ${project}, ${shown ? "ditampilkan" : "dilipat"}`,
    moreChats: (n, project) => `${fmtInt(n)} chat lagi di ${project}`, fewerChats: (project) => `Lebih sedikit chat di ${project}`,
  },
);

export const SWATCH: Record<GroupColor, string> = {
  gray: "bg-zinc-400", red: "bg-red-500", orange: "bg-orange-500", amber: "bg-amber-500", green: "bg-green-500",
  teal: "bg-teal-500", blue: "bg-blue-500", violet: "bg-violet-500", pink: "bg-pink-500",
};
/** The same colours for a picture: deeper on light, so it stays readable. */
export const SWATCH_TEXT: Record<GroupColor, string> = {
  gray: "text-zinc-500 dark:text-zinc-400", red: "text-red-600 dark:text-red-400", orange: "text-orange-600 dark:text-orange-400", amber: "text-amber-600 dark:text-amber-400",
  green: "text-green-600 dark:text-green-400", teal: "text-teal-600 dark:text-teal-400", blue: "text-blue-600 dark:text-blue-400", violet: "text-violet-600 dark:text-violet-400", pink: "text-pink-600 dark:text-pink-400",
};
/** Chats listed under a project before "+2 more"; the open one is always among them. */
const CHATS_SHOWN = 5;
/** Row base: 32 px (44 px touch). */
export const TREE_ROW = "group/row relative flex h-8 w-full cursor-default select-none items-center gap-2 rounded-md px-2 text-[13px] hover:bg-surface-hover max-sm:h-11";
/** A treeitem `li` holds focus; its own row (first child) shows the ring, never a nested item's row. */
export const TREE_ITEM = "outline-hidden scroll-mt-9 [&:focus-visible>div:first-child]:ring-2 [&:focus-visible>div:first-child]:ring-ring";
/** The row that folds others under it ("2 worktrees", "Others (6)"). */
export const FOLD_ROW = "h-7 text-xs text-muted-foreground max-sm:h-11";
/** What hangs under a project: one indent step per level, no guide line. */
const CHILDREN = "ml-2 flex flex-col gap-0.5 pb-0.5 pl-2";
/**
 * A project row's ⋮. With a pointer it shows over the end of the row's last line, so the count on the first line stays clear and nothing moves;
 * on touch, where it is always there, it stands at the top and the first line keeps room for it.
 */
const PROJECT_MORE = cn(ROW_MORE, "top-1 translate-y-0 max-sm:top-0 [@media(hover:hover)]:top-auto [@media(hover:hover)]:bottom-0.5 [@media(hover:hover)]:bg-surface-hover");
const MENU_ROOM = "max-sm:pr-9 sm:[@media(hover:none)]:pr-6";
export const FoldArrow = ({ open }: { open: boolean }) => <ChevronRight aria-hidden className={cn("size-3 flex-none motion-safe:transition-transform", open && "rotate-90")} />;

/** Drop line drawn above or below a row while dragging. */
export const DropLine = ({ edge }: { edge: "before" | "after" | null }) =>
  edge && <span aria-hidden className={cn("pointer-events-none absolute inset-x-1 z-10 h-0.5 rounded-full bg-primary", edge === "before" ? "-top-px" : "-bottom-px")} />;

/** The drag handle a draggable row shows on hover (the whole row drags; Alt+↑/↓ or the menu's Move up/down do the same by keyboard). */
export const DragHandle = () => <GripVertical aria-hidden data-drag-handle="" className="pointer-events-none absolute -left-[3px] top-1/2 size-3 -translate-y-1/2 cursor-grab text-muted-foreground opacity-0 group-hover/row:opacity-100" />;

export interface RowHandlers {
  focusId: string | null;
  onFocusItem: (id: string) => void;
  onOpen: (root: string, chat?: string) => void;
  onMenu: (at: { x: number; y: number }, node: ProjectNode) => void;
  /** The chat he is in. */ chatId?: string;
  /** Draws a chat's row with its ⋮ (absent: plain rows). */ ChatRow?: ChatRowType;
  /** Whether the chats under a project show (folded until he opens them), and the toggle, remembered. */
  chatsOpen?: (project: string) => boolean; onChats?: (project: string, open: boolean) => void;
  drag?: { draggable: boolean; onDragStart: (e: DragEvent, id: string) => void; onDragOver: (e: DragEvent, id: string) => void; onDrop: (e: DragEvent, id: string) => void; onDragEnd: () => void; edgeOf: (id: string) => "before" | "after" | null };
}

const menuAt = (e: MouseEvent | KeyboardEvent): { x: number; y: number } => {
  if ("clientX" in e && e.clientX) return { x: e.clientX, y: e.clientY };
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
  return { x: r.left + 24, y: r.bottom };
};

/** One treeitem: the `li` takes focus, ARIA state and keys; the row inside it is what you see and click; `group` nests its children (`role="group"` inside the treeitem). */
export function Item({ id, level, label, current, expanded, h, children, className, itemClass, onActivate, onMenu, extra, itemData, group, describedBy }: {
  id: string; level: number; label: string; current?: boolean; expanded?: boolean; h: Pick<RowHandlers, "focusId" | "onFocusItem">; children: ReactNode; className?: string; itemClass?: string;
  onActivate: () => void; onMenu?: (at: { x: number; y: number }) => void; extra?: Record<string, unknown>; /** Attributes of the treeitem itself. */ itemData?: Record<string, string>; group?: ReactNode; describedBy?: string;
}) {
  return (
    <li role="treeitem" aria-level={level} aria-label={label} aria-current={current ? "page" : undefined} aria-selected={current ?? false} aria-expanded={expanded} aria-describedby={describedBy}
      data-tree-id={id} {...itemData} tabIndex={h.focusId === id ? 0 : -1} onFocus={(e) => { if (e.target === e.currentTarget) h.onFocusItem(id); }}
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

/** A treeitem that stands for a chat; `label` and `children` take the title, which its row may show newer than the list's. */
export type ChatRowProps = Omit<Parameters<typeof Item>[0], "label" | "children"> & { chat: ChatLine; label: (title: string) => string; /** `onRenamed`: given while the chat is renamed, its name line becomes the name box. */ children: (title: string, onRenamed?: RenameDone) => ReactNode };
export type ChatRowType = ComponentType<ChatRowProps>;
const PlainChat: ChatRowType = ({ chat, label, children, ...item }) => <Item {...item} label={label(chat.title)} extra={{ title: chat.title }}>{children(chat.title)}</Item>;

const Marker = ({ icon: Icon }: { icon: LucideIcon }) => <Icon aria-hidden className="size-3 flex-none" />;

/** A project with a line for each busy manager and its worktrees; its own row keeps its height and the room for its text, whatever happens there. */
export function ProjectRow({ node, level, selected, now, h, worktree }: { node: ProjectNode; level: number; selected: string | undefined; now: number; h: RowHandlers; worktree?: boolean }) {
  const { root, git } = node;
  const id = root.id;
  const isSel = selected === id;
  const [showOld, setShowOld] = useState(false); // old agent worktrees stay folded until asked
  const [wtOpen, setWtOpen] = useState(true); // the "N worktrees" row folds all of them (per project, in memory only)
  const [allBusy, setAllBusy] = useState(false); // "+2 more" opened the lines of every busy manager
  const [allChats, setAllChats] = useState(false); // "+2 more" opened every chat
  // The worktree in view is never folded away, however old.
  const inView = node.worktrees.filter((w) => w.root.id === selected);
  const { old } = splitWorktrees(node.worktrees.filter((w) => !inView.includes(w)), now);
  const ChatItem = h.ChatRow ?? PlainChat;
  const worktreeRow = (w: ProjectNode) => <ProjectRow key={w.root.id} node={w} level={level + 1} selected={selected} now={now} h={h} worktree />;
  const d = h.drag;
  const dragProps = d && !worktree && !node.synthetic ? {
    draggable: d.draggable, onDragStart: (e: DragEvent) => d.onDragStart(e, id), onDragOver: (e: DragEvent) => d.onDragOver(e, id),
    onDrop: (e: DragEvent) => d.onDrop(e, id), onDragEnd: d.onDragEnd,
  } : {};
  const name = worktree && git?.branch ? git.branch : root.name;
  const t = SAY();
  const hover = [
    name, root.path_display, !worktree && git?.branch && t.branch(git.branch, !!git.dirty),
    worktree && git?.merged && t.mergedHint, node.synthetic && t.synthetic,
    node.costToday > 0 && t.spent(fmtUsd(node.costToday)),
  ].filter(Boolean).join("\n");
  const facts = [node.pinned && t.pinned, node.synthetic && t.notOpened];
  const unread = node.markers.unread;
  const chats = node.chats.filter((c) => !isCentralRow({ agent: c.agent }));
  const chatsOpen = chats.length > 0 && !!h.chatsOpen?.(id);
  const shownChats = allChats ? chats : chats.filter((c, n) => n < CHATS_SHOWN || c.id === h.chatId);
  const hiddenChats = chats.length - shownChats.length;
  // One highlight: the chat he is in while its row shows, else this project.
  const chatShown = chatsOpen && shownChats.some((c) => c.id === h.chatId);
  const filled = isSel && !chatShown;
  // Its own chats are listed below with their state: only who is busy elsewhere (a folded or hidden worktree) still needs a line.
  const everyone = managersOf(node, !wtOpen);
  const managers = everyone.filter((m) => !chatsOpen || m.root !== id);
  const line = useRef<HTMLSpanElement>(null);
  const still = useStill(busyManagers(managers).map((m) => m.chat.id), () => line.current?.closest("[data-projects-tree]"));
  const busy = still.flatMap((chat) => managers.find((m) => m.chat.id === chat) ?? []);
  // Folded with one manager of its own at work: the row names it, so a line below would show it twice.
  const solo = !chatsOpen && busy.length === 1 && busy[0]!.root === id ? busy[0] : undefined;
  const shown = solo ? [] : allBusy ? busy : busy.slice(0, MANAGERS_SHOWN);
  const more = busy.length - MANAGERS_SHOWN;
  // While its chats show below, the row repeats neither their manager nor their words: only chats not on screen speak through it.
  const onScreen = new Set(chatsOpen ? [...shown.map((m) => m.chat), ...shownChats].map((c) => c.id) : []);
  const states = chatsOpen ? familyOf(node).flatMap((n) => n.chats).filter((c) => !onScreen.has(c.id)).map((c) => c.state) : statesOf(node);
  const said = solo && states.filter((s) => MARKS.some((m) => m === s.state)).length === 1 ? chatWords(solo.chat.state) : projectWords(states);
  const last = chatsOpen ? undefined : solo ?? (busy.length ? undefined : lastManager(everyone));
  const speaks = !!last || !!said;
  // The line about the folder, with the age: a long branch is cut, and what no longer fits beside it wraps (never a branch squeezed to nothing).
  const where = [
    !worktree && git?.branch && <span key="branch" className="flex min-w-0 items-center gap-1"><Marker icon={GitBranch} /><span className="min-w-0 truncate">{git.branch}</span></span>,
    // A branch's picture already stands on the row: beside its name on this line, or before a worktree's title.
    git?.dirty && <span key="dirty" title={t.dirty} className="flex flex-none items-center gap-1 text-tone-warning-fg">{!git.branch && <Marker icon={GitBranch} />}{t.dirtyShort}</span>,
    worktree && git?.merged && <span key="merged" className="flex flex-none items-center gap-1"><Marker icon={CircleCheck} />{t.merged}</span>,
    node.costToday > 0 && <span key="cost" title={t.spent(fmtUsd(node.costToday))} className="flex flex-none items-center gap-1 tabular-nums"><Marker icon={Coins} />{fmtUsd(node.costToday)}</span>,
  ].filter(Boolean);
  const who = last && { animal: last.chat.animal, name: last.name };
  // A pause behind a quiet chat still shows: the words speak of it.
  const paused = (list: typeof states) => list.some((s) => markOf(s) === "paused");
  const mark = said ? markOf(projectState(states)) ?? (paused(states) ? "paused" as const : null) : null;
  const count = chats.length > 0 && <span key="chats" className="flex-none tabular-nums">{t.chats(chats.length)}</span>;
  const age = node.at && <span key="at" className="flex-none"><RelativeTime iso={node.at} /></span>;
  const hasKids = shown.length > 0 || more > 0 || node.worktrees.length > 0 || chatsOpen;
  const kids = hasKids ? (
    <ul role="group" className={CHILDREN}>
      {shown.map(({ root: home, chat, name: who }) => {
        const doing = chatWords(chat.state);
        return (
          <ChatItem key={chat.id} chat={chat} id={`chat:${chat.id}`} level={level + 1} label={() => [who, doing].filter(Boolean).join(", ")} h={h} onActivate={() => h.onOpen(home, chat.id)} className={cn(FOLD_ROW, "h-auto min-h-7 max-sm:h-auto max-sm:min-h-11")}>
            {(title, onRenamed) => <RenameLine title={title} onDone={onRenamed}><DotLine slot="meta" parts={[<WhoMark key="who" who={{ animal: chat.animal, name: who }} mark={markOf(chat.state)} state={chat.state} />, doing && <StateWords key="state" mark={markOf(chat.state)} words={doing} bare={isPerson(chat.animal)} />]} /></RenameLine>}
          </ChatItem>
        );
      })}
      {more > 0 && <Item id={`more:${id}`} level={level + 1} label={allBusy ? t.fewerIn(root.name) : t.moreIn(more, root.name)} expanded={allBusy} h={h} onActivate={() => setAllBusy((s) => !s)} className={FOLD_ROW}>{allBusy ? t.fewer : t.moreBusy(more)}</Item>}
      {chatsOpen && shownChats.map((c) => {
        const who = whoOf(c), doing = chatWords(c.state), here = c.id === h.chatId;
        return (
          <ChatItem key={c.id} chat={c} id={`chat:${c.id}`} level={level + 1} label={(title) => `${[title, who.name, doing].filter(Boolean).join(", ")}${c.unread ? t.unread : ""}`} current={here} h={h} onActivate={() => h.onOpen(id, c.id)}
            className={cn("h-auto min-h-11 px-1.5 py-1 max-sm:h-auto", here && CURRENT)}>
            {(title, onRenamed) => <span className="flex min-w-0 flex-1 flex-col gap-0.5 leading-tight">
              <span className="flex min-w-0 items-center gap-1.5">
                <RenameLine title={title} onDone={onRenamed}><span className={cn("min-w-0 truncate", (here || c.unread) && "font-semibold")}>{title}</span>{c.unread && <UnreadDot />}</RenameLine>
                {c.at && <span className="ml-auto flex-none text-xs text-muted-foreground"><RelativeTime iso={c.at} /></span>}
              </span>
              <DotLine slot="meta" parts={[who && <WhoMark key="who" who={who} mark={markOf(c.state)} state={c.state} />, doing && <StateWords key="state" mark={markOf(c.state)} words={doing} bare={isPerson(who.animal)} />]} />
            </span>}
          </ChatItem>
        );
      })}
      {chatsOpen && (hiddenChats > 0 || allChats) && <Item id={`chats-more:${id}`} level={level + 1} label={allChats ? t.fewerChats(name) : t.moreChats(hiddenChats, name)} expanded={allChats} h={h} onActivate={() => setAllChats((s) => !s)} className={FOLD_ROW}>{allChats ? t.fewer : t.moreBusy(hiddenChats)}</Item>}
      {node.worktrees.length > 0 && <Item id={`wt:${id}`} level={level + 1} label={t.group(node.worktrees.length, root.name, wtOpen)} expanded={wtOpen} h={h} onActivate={() => setWtOpen((s) => !s)}
        className={FOLD_ROW}><FoldArrow open={wtOpen} />{t.count(node.worktrees.length)}</Item>}
      {(wtOpen ? node.worktrees.filter((w) => !old.includes(w)) : inView).map(worktreeRow)}
      {wtOpen && old.length > 0 && (
        <Item id={`old:${id}`} level={level + 1} label={t.oldGroup(old.length, root.name, showOld)} expanded={showOld} h={h} onActivate={() => setShowOld((s) => !s)}
          className={FOLD_ROW}><FoldArrow open={showOld} />{t.old(old.length)}</Item>
      )}
      {wtOpen && showOld && old.map(worktreeRow)}
    </ul>
  ) : undefined;
  return (
    <Item id={id} level={level} label={`${[name, last?.name, said, chats.length > 0 && t.chatsGroup(chats.length, name, chatsOpen)].filter(Boolean).join(", ")}${unread ? t.unread : ""}`} current={filled} expanded={chats.length ? chatsOpen : kids ? true : undefined} h={h}
      itemData={chats.length ? { "data-chats": chatsOpen ? "open" : "folded" } : undefined} itemClass={worktree ? undefined : "p-1"}
      onActivate={() => h.onOpen(node.synthetic ? (node.worktrees[0]?.root.id ?? id) : id)} onMenu={node.synthetic ? undefined : (at) => h.onMenu(at, node)} extra={{ ...dragProps, title: hover }} group={kids}
      className={cn("h-auto min-h-11 py-1.5 max-sm:h-auto", filled ? CURRENT : isSel && CURRENT_PARENT)}>
      <DropLine edge={d && !worktree ? d.edgeOf(id) : null} />
      {d?.draggable && !worktree && !node.synthetic && <DragHandle />}
      <span ref={line} className="flex min-w-0 flex-1 flex-col gap-0.5 leading-tight">
        <span className={cn("flex min-w-0 items-center gap-1.5", !node.synthetic && MENU_ROOM)}>
          {worktree && git?.branch && <Marker icon={GitBranch} />}
          {!worktree && !node.synthetic && <Marker icon={FolderGit2} />}
          <span className={cn("min-w-0 truncate text-foreground", worktree ? "font-medium" : "font-semibold")}>{name}</span>
          {node.live && !mark && !paused(statesOf(node)) && <ReadyDot />}
          {unread && <UnreadCount n={unreadIn([node])} />}
          <span className="flex-1" />
          {mark && <StateMark mark={mark} />}
          {chats.length > 0 && (
            <button type="button" tabIndex={-1} aria-label={t.chatsGroup(chats.length, name, chatsOpen)} aria-expanded={chatsOpen}
              // The row takes the focus: a clicked button would leave the tab stop on a chat row that folds away.
              onClick={(e) => { e.stopPropagation(); h.onFocusItem(id); h.onChats?.(id, !chatsOpen); }}
              className="-my-1 inline-flex size-6 flex-none items-center justify-center rounded text-muted-foreground hover:bg-background hover:text-foreground max-sm:-my-3 max-sm:size-11">
              <FoldArrow open={chatsOpen} />
            </button>
          )}
        </span>
        {said ? (
          <>
            <RowMeta who={who} state={last?.chat.state} mark={mark} bare words={said} facts={where.length ? [] : facts} tail={!where.length && count} at={where.length ? null : node.at} />
            {where.length > 0 && <DotLine slot="folder" parts={[...where, count, age]} />}
          </>
        ) : (
          // Nothing to say about what goes on: who was last stands on the folder's line, which saves one.
          <DotLine slot={where.length ? "folder" : "meta"} parts={[who && <WhoMark key="who" who={who} state={last?.chat.state} />, ...where, ...facts.map((f) => f && <span key={f} className="flex-none">{f}</span>), count, age]} />
        )}
      </span>
      {!node.synthetic && <button type="button" tabIndex={-1} aria-label={t.more(root.name)} onClick={(e) => { e.stopPropagation(); h.onMenu(menuAt(e), node); }} className={PROJECT_MORE}><Ellipsis aria-hidden className="size-3.5" /></button>}
    </Item>
  );
}
