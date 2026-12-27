import { useState, type HTMLAttributes, type MouseEvent, type ReactNode } from "react";
import { Pin } from "lucide-react";
import { ActMark } from "@/components/act.mark.tsx";
import { ChatPeek } from "@/components/chat.peek.tsx";
import { ChatMenuButton, type ChatActions } from "@/components/workspace.chat.menu.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { RowMeta, UnreadDot } from "@/components/workspace.projects.mark.tsx";
import { isSelectClick, RenameLine, ROW_ROOM, SelectMark, type RenameDone, type Select } from "@/components/workspace.recents.parts.tsx";
import { cn } from "@/lib/cn.ts";
import { whoOf } from "@/lib/workspace.sidebar.managers.ts";
import { chatWords, markOf } from "@/lib/workspace.sidebar.words.ts";
import type { ChatLine } from "@/lib/workspace.sidebar.model.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { pinned: "Pinned", inTerminal: "In terminal", opening: "Opening" },
  { pinned: "Disematkan", inTerminal: "Di terminal", opening: "Membuka" },
);

/** One plain row of the column: 32 px (44 px on phones), hover and current states. */
export const ROW = `flex h-8 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-sm hover:bg-accent max-sm:h-11 ${FOCUS}`;
/** One chat: the title on two lines at most, and a small line under it. */
const CHAT_ROW = `flex min-h-11 w-full py-1.5 min-w-0 items-center gap-2 rounded-md px-2 text-left text-sm hover:bg-accent disabled:opacity-60 ${ROW_ROOM} ${FOCUS}`;
/** Marks a chat row; its value is the chat's id. The list's arrow keys walk them. */
export const CHAT_ROW_ATTR = "data-chat-row";

/** Right-click opens the row's ⋮ menu (the same menu, anchored to its button). */
export const openMenu = (e: MouseEvent<HTMLLIElement>) => { const b = e.currentTarget.querySelector<HTMLButtonElement>("button[aria-haspopup=menu]"); if (b) { e.preventDefault(); b.click(); } };

/** The two lines of a chat row. */
const Lines = ({ title, strong, unread, pinned, onRenamed, children }: { title: string; strong?: boolean; unread?: boolean; pinned?: boolean; onRenamed?: RenameDone; children: ReactNode }) => (
  <span className="flex min-w-0 flex-1 flex-col gap-0.5 leading-tight">
    <span className="flex min-w-0 items-center gap-1.5">{pinned && <Pin role="img" aria-label={SAY().pinned} className="size-3 flex-none fill-current text-muted-foreground" />}<RenameLine title={title} onDone={onRenamed}><span className={cn("line-clamp-2 min-w-0 [overflow-wrap:anywhere]", unread ? "font-semibold" : strong && "font-medium")}>{title}</span>{unread && <UnreadDot />}</RenameLine></span>
    {children}
  </span>
);

/** What the list does with a chat; an action it cannot do (a read-only dashboard) is absent. */
interface RowActions { onRename?: (name: string) => void; onArchive?: () => void; onDelete?: () => void; select: Select }
/** What only an open chat's menu has besides the actions every chat has. */
type OpenActions = Pick<ChatActions, "onBoard" | "details" | "onDetails" | "pinned" | "onPin" | "unread" | "onMark" | "onMove">;
interface LiveProps extends RowActions {
  c: ChatLine; /** What hovering tells: who runs it, the model, what it is on. */ hint: string; href: string; current: boolean; onNavigate: () => void; open?: OpenActions;
  /** Drag and drop of the row, and its drop line. */ drag?: HTMLAttributes<HTMLLIElement>; edge?: ReactNode;
}

/** An open chat: its title, its manager's animal and whole name, what it does now, and the ⋮ menu. A session in his own terminal has no menu: it is only shown here. */
export function LiveRow({ c, hint, href, current, onNavigate, open, drag, edge, onRename, onArchive, onDelete, select }: LiveProps) {
  const [editing, setEditing] = useState(false);
  const said = chatWords(c.state);
  const picks = !c.terminal;
  const look = cn(CHAT_ROW, (current || select.on) && "bg-tone-info-bg");
  const body = (
    <>
      {select.mode && picks && <SelectMark on={select.on} />}
      <Lines title={c.title} strong={current} unread={c.unread} pinned={c.pinned} onRenamed={editing ? (name) => { setEditing(false); if (name) onRename?.(name); } : undefined}><RowMeta who={whoOf(c)} state={c.state} mark={markOf(c.state)} words={said} facts={[c.terminal && SAY().inTerminal]} at={c.at} /></Lines>
    </>
  );
  return (
    <li className="group/row relative" {...{ [CHAT_ROW_ATTR]: c.id }} onContextMenu={openMenu} {...(!editing && drag)}>
      {edge}
      {editing ? <div className={look}>{body}</div> : (
        <a href={href} draggable={false} role={select.mode && picks ? "button" : undefined} aria-current={current ? "page" : undefined} aria-pressed={select.mode && picks ? select.on : undefined} className={look}
          onClick={(e) => { if (picks && (select.mode || isSelectClick(e))) { e.preventDefault(); select.pick(e.shiftKey); } else onNavigate(); }}>
          {body}
        </a>
      )}
      {!editing && <ChatPeek session={c.sessionId} words={said} hint={hint} />}
      {picks && <ChatMenuButton title={c.title} current={current} chat={{ ...open, block: c.deleteBlock, onRename: onRename && (() => setEditing(true)), onSelect: onArchive && (() => select.pick(false)), onArchive, onDelete }} />}
    </li>
  );
}

interface PastProps extends RowActions { id: string; title: string; /** The Claude Code agent it ran as. */ agent?: string; /** Who ran it, for the hover. */ by?: string; lastTs: string | null; busy: boolean; disabled: boolean; onOpen: () => void }

/** A past chat: no process behind it. A click reopens it; the ⋮ menu is the open chat's, without what needs one (pin, unread, Work board); its name is kept in this browser. */
export function PastRow({ id, title, agent, by, lastTs, busy, disabled, onOpen, onRename, onArchive, onDelete, select }: PastProps) {
  const [editing, setEditing] = useState(false);
  const look = cn(CHAT_ROW, select.on && "bg-tone-info-bg");
  const body = (
    <>
      {select.mode && <SelectMark on={select.on} />}
      <Lines title={title} onRenamed={editing ? (name) => { setEditing(false); if (name) onRename?.(name); } : undefined}><RowMeta who={whoOf({ agent })} mark={null} words="" at={lastTs} /></Lines>
      {busy && <span role="img" aria-label={SAY().opening} className="inline-flex flex-none"><ActMark act="look" className="text-current" /></span>}
    </>
  );
  return (
    <li className="group/row relative" {...{ [CHAT_ROW_ATTR]: id }} onContextMenu={openMenu}>
      {editing ? <div className={look}>{body}</div> : (
        <button type="button" disabled={disabled} aria-pressed={select.mode ? select.on : undefined} className={look}
          onClick={(e) => { if (select.mode || isSelectClick(e)) select.pick(e.shiftKey); else onOpen(); }}>
          {body}
        </button>
      )}
      {!editing && <ChatPeek session={id} words="" hint={by ? `${title}\n${by}` : title} />}
      {onArchive && <ChatMenuButton title={title} chat={{ onRename: onRename && (() => setEditing(true)), onSelect: () => select.pick(false), onArchive, onDelete }} />}
    </li>
  );
}
