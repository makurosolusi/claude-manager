import { useEffect, useRef, useState } from "react";
import { LazyChatDetails } from "@/components/workspace.chat.details.lazy.ts";
import { ChatMenuButton, type ChatActions } from "@/components/workspace.chat.menu.tsx";
import type { ChatsView } from "@/components/workspace.chats.list.tsx";
import { Item, type ChatRowProps, type ChatRowType } from "@/components/workspace.projects.row.tsx";
import { pickOf, settle } from "@/components/workspace.rail.tsx";
import { offerLatestMenu } from "@/components/workspace.rail.latest.tsx";
import type { RenameDone } from "@/components/workspace.recents.parts.tsx";
import { UndoToast } from "@/components/workspace.toast.tsx";
import { isCentralRow } from "@/lib/central.ts";
import { cn } from "@/lib/cn.ts";
import { managerHash } from "@/lib/continue.session.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { rename, whyOf } from "@/lib/managers.client.ts";
import { useChatCleanup, type Act } from "@/lib/workspace.chats.use.ts";
import { terminalSessionOf, type ChatLine, type ProjectNode } from "@/lib/workspace.sidebar.model.ts";
import { words } from "../../lang/lang.ts";

// The ⋮ of the chats in the projects tree: the chat list's menu actions, for a chat of any project. Downloaded after first paint.

const SAY = words(
  { couldNot: (what: string, why: string) => `Could not ${what}: ${why}`, rename: "rename the chat" },
  { couldNot: (what, why) => `Tidak bisa ${what}: ${why}`, rename: "mengganti nama chat" },
);

/** A chat row's ⋮ is 44 px on touch: its text keeps that room, so nothing is covered. */
const CHAT_ROOM = "max-sm:pr-10 sm:[@media(hover:none)]:pr-7";
/** With a pointer, over the end of a chat row's second line, as the project row's ⋮ does: the age above stays clear. */
const CHAT_MORE = "[@media(hover:hover)]:[&_[data-row-menu]]:top-auto [@media(hover:hover)]:[&_[data-row-menu]]:bottom-0.5 [@media(hover:hover)]:[&_[data-row-menu]]:size-5 [@media(hover:hover)]:[&_[data-row-menu]]:translate-y-0 [@media(hover:hover)]:[&_[data-row-menu]]:bg-surface-hover";

export interface TreeChatsProps {
  view: ChatsView;
  /** The project a chat is in, whichever is open. */ homeOf: (chat: string) => ProjectNode | undefined;
  /** Every live chat: an archived one keeps its manager's name. */ live: readonly { id: string; name?: string }[];
  /** The project of the chat on screen: removing that chat leaves to it. */ rootId: string | undefined; chatId: string | undefined;
  onChanged?: () => void; onNavigate: () => void;
  /** A menu or a name box is open (+1) or closed (-1): the rows must not move meanwhile. */ onHold: (by: 1 | -1) => void;
  /** The row the tree draws for a chat from now on. */ onRow: (row: () => ChatRowType) => void;
}

interface Menus { of: (c: ChatLine, onRename: () => void) => ChatActions; rename: (c: ChatLine, name: string, undone: () => void) => void; hold: TreeChatsProps["onHold"] }

/** The open chat's ⋮ is always there: its second line ends before it, and it brings no fill of its own. */
const CURRENT_MORE = "[@media(hover:hover)]:[&_[data-slot=meta]]:pr-6 [@media(hover:hover)]:[&_[data-row-menu]]:bg-transparent";

/** A treeitem that stands for a chat: the row with its ⋮ (none for a chat in his own terminal), with the name box on its name line while he renames it. */
function ChatRow({ chat: c, label, children, className, menus, ...item }: ChatRowProps & { menus: Menus }) {
  const [editing, setEditing] = useState(false);
  const [open, setOpen] = useState(false);
  const [named, setNamed] = useState<{ was: string; name: string }>(); // the new name shows at once, until the list brings it
  const title = named?.was === c.title ? named.name : c.title;
  const box = useRef<HTMLSpanElement>(null);
  const button = () => box.current?.querySelector<HTMLButtonElement>("[data-row-menu]");
  const busy = editing || open;
  useEffect(() => { if (!busy) return; menus.hold(1); return () => menus.hold(-1); }, [busy]);
  const renamed: RenameDone = (name) => {
    setEditing(false);
    if (name) { setNamed({ was: c.title, name }); menus.rename(c, name, () => setNamed(undefined)); }
    // Back to the ⋮ after Enter too, unless he went elsewhere.
    requestAnimationFrame(() => { if (document.activeElement === document.body) button()?.focus(); });
  };
  const shows = !c.terminal;
  return (
    <Item {...item} label={label(title)} extra={{ title }} onMenu={shows ? () => button()?.click() : undefined}
      itemClass="[&:focus-visible_[data-row-menu]]:opacity-100" className={cn(className, shows && [CHAT_ROOM, CHAT_MORE, item.current && CURRENT_MORE])}>
      {children(title, editing ? renamed : undefined)}
      {shows && (
        // Nothing done on the ⋮, its menu or its question reaches the row or the tree.
        <span ref={box} className="contents" onClick={(e) => e.stopPropagation()} onToggle={(e) => setOpen((e as unknown as { newState: string }).newState === "open")}
          onContextMenu={(e) => { if ((e.target as Element).closest("[popover],dialog")) e.stopPropagation(); }}
          onKeyDown={(e) => { if (/^(Arrow|Home|End)/.test(e.key)) e.stopPropagation(); }}>
          <ChatMenuButton title={title} current={item.current} chat={menus.of(c, () => setEditing(true))} />
        </span>
      )}
    </Item>
  );
}

/** What the menus leave on screen (a failure, the Undo toast, the details), and the rows that carry them. */
export function TreeChats(props: TreeChatsProps) {
  const { rootId, chatId, onChanged, onRow } = props;
  const [failure, setFailure] = useState<string | null>(null);
  const [detailsOf, setDetailsOf] = useState<string | null>(null);
  const act: Act = (what, run, then) => {
    setFailure(null);
    void settle(run, { onChanged, then, onFail: (e) => setFailure(SAY().couldNot(what, whyOf(e))) });
  };
  const clean = useChatCleanup(act, { root: rootId, chatId, onChanged, fail: setFailure, leave: () => { location.hash = hashHref("/workspace", { root: rootId }); } });
  const of = (c: ChatLine, onRename: () => void): ChatActions => {
    const { view, homeOf, live, onNavigate } = latest.current;
    const pick = () => pickOf({ kind: "live", c, title: c.title, at: c.at });
    const alone = (homeOf(c.id)?.chats.filter((x) => !isCentralRow({ agent: x.agent })).length ?? 0) < 2;
    return {
      onBoard: () => { location.hash = hashHref("/workspace", { chat: c.id, board: "1" }); onNavigate(); },
      details: managerHash(c.id), onDetails: terminalSessionOf(c.id) ? undefined : () => setDetailsOf(c.id),
      pinned: c.pinned, unread: c.unread, block: c.deleteBlock,
      ...(view.editable && {
        onRename, onPin: () => latest.current.view.onPin(c.id), onMark: () => latest.current.view.onMark(c), ...(!alone && { onMove: (d: -1 | 1) => latest.current.view.onMove(c.id, d) }),
        onArchive: () => clean.archive([{ ...pick(), name: live.find((m) => m.id === c.id)?.name }]), onDelete: () => clean.del([pick()]),
      }),
    };
  };
  const menus: Menus = {
    of,
    rename: (c, name, undone) => act(SAY().rename, () => rename(c.id, name).catch((e: unknown) => { undone(); throw e; })),
    hold: (by) => latest.current.onHold(by),
  };
  // One row type for the tree's life (a new one would remount every row), reading what is current.
  const latest = useRef({ ...props, menus });
  latest.current = { ...props, menus };
  useEffect(() => { const Row: ChatRowType = (p) => <ChatRow {...p} menus={latest.current.menus} />; onRow(() => Row); }, []);
  // The "Latest chats" rows above the tree carry the same menu; offered anew after each draw, so a pin or a mark shows there too.
  useEffect(() => offerLatestMenu((id) => {
    const c = latest.current.homeOf(id)?.chats.find((x) => x.id === id);
    return c && { of: (onRename) => latest.current.menus.of(c, onRename), rename: (name, undone) => latest.current.menus.rename(c, name, undone) };
  }));
  return (
    <>
      {failure && <p role="alert" className="px-2 pt-2 text-xs text-tone-danger-fg">{failure}</p>}
      {clean.toast && <UndoToast toast={clean.toast} onUndo={clean.toast.undo && clean.undo} onClose={clean.dismiss} />}
      {detailsOf && <LazyChatDetails id={detailsOf} onClose={() => setDetailsOf(null)} onForgot={onChanged} />}
    </>
  );
}
