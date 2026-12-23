import { useState, type HTMLAttributes, type MouseEvent, type ReactNode } from "react";
import { LoaderCircle } from "lucide-react";
import { ChatPeek } from "@/components/chat.peek.tsx";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { RowMeta, UnreadDot } from "@/components/workspace.projects.mark.tsx";
import { isSelectClick, RenameField, ROW_ROOM, RowMenu, SelectMark, type OpenActions, type Select } from "@/components/workspace.recents.parts.tsx";
import { KEPT_NOTE } from "@/lib/workspace.chats.clean.ts";
import { cn } from "@/lib/cn.ts";
import { chatWords, markOf } from "@/lib/workspace.sidebar.words.ts";
import type { ChatLine } from "@/lib/workspace.sidebar.model.ts";

/** One plain row of the column: 32 px (44 px on phones), hover and current states. */
export const ROW = `flex h-8 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-sm hover:bg-accent max-sm:h-11 ${FOCUS}`;
/** One chat: the title, and a small line under it. Every chat row is this high, whatever the chat does. */
const CHAT_ROW = `flex h-11 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-sm hover:bg-accent disabled:opacity-60 ${ROW_ROOM} ${FOCUS}`;
/** Marks a chat row; its value is the chat's id. The list's arrow keys walk them. */
export const CHAT_ROW_ATTR = "data-chat-row";

/** Right-click opens the row's ⋮ menu (the same menu, anchored to its button). */
const openMenu = (e: MouseEvent<HTMLLIElement>) => { const b = e.currentTarget.querySelector<HTMLButtonElement>("button[aria-haspopup=menu]"); if (b) { e.preventDefault(); b.click(); } };

/** The confirm of a row's Delete: the transcript goes to the trash, never erased, and Undo follows. */
const DeleteDialog = ({ open, onCancel, onConfirm }: { open: boolean; onCancel: () => void; onConfirm: () => void }) => (
  <ConfirmDialog open={open} destructive title="Delete this chat?" confirmLabel="Delete chat" onCancel={onCancel} onConfirm={onConfirm}
    body={`Claude stops working on it if it is open, and the chat is removed from the list. ${KEPT_NOTE}`} />
);

/** The two lines of a chat row. */
const Lines = ({ title, strong, unread, children }: { title: string; strong?: boolean; unread?: boolean; children: ReactNode }) => (
  <span className="flex min-w-0 flex-1 flex-col gap-0.5 leading-tight">
    <span className="flex min-w-0 items-center gap-1.5"><span className={cn("min-w-0 truncate", unread ? "font-semibold" : strong && "font-medium")}>{title}</span>{unread && <UnreadDot />}</span>
    {children}
  </span>
);

interface RowActions { onRename: (name: string) => void; onArchive: () => void; onDelete: () => void; select: Select }
interface LiveProps extends RowActions {
  c: ChatLine; /** What hovering tells: who runs it, the model, what it is on. */ hint: string; href: string; current: boolean; onNavigate: () => void; open?: OpenActions;
  /** Drag and drop of the row, and its drop line. */ drag?: HTMLAttributes<HTMLLIElement>; edge?: ReactNode;
}

/** An open chat: its title, what it does now, its robot's name small, and the ⋮ menu. A session in his own terminal has no menu: it is only shown here. */
export function LiveRow({ c, hint, href, current, onNavigate, open, drag, edge, onRename, onArchive, onDelete, select }: LiveProps) {
  const [editing, setEditing] = useState(false);
  const [asking, setAsking] = useState(false);
  if (editing) return <RenameField title={c.title} onDone={(name) => { setEditing(false); if (name) onRename(name); }} />;
  const words = chatWords(c.state);
  const picks = !c.terminal;
  return (
    <li className="group/row relative" {...{ [CHAT_ROW_ATTR]: c.id }} onContextMenu={openMenu} {...drag}>
      {edge}
      <a href={href} draggable={false} role={select.mode && picks ? "button" : undefined} aria-current={current ? "page" : undefined} aria-pressed={select.mode && picks ? select.on : undefined} className={cn(CHAT_ROW, (current || select.on) && "bg-tone-info-bg")}
        onClick={(e) => { if (picks && (select.mode || isSelectClick(e))) { e.preventDefault(); select.pick(e.shiftKey); } else onNavigate(); }}>
        {select.mode && picks && <SelectMark on={select.on} />}
        <Lines title={c.title} strong={current} unread={c.unread}><RowMeta mark={markOf(c.state)} words={words} facts={[c.pinned && "Pinned", c.terminal && "In terminal", c.call ?? c.animal]} at={c.at} /></Lines>
      </a>
      <ChatPeek session={c.sessionId} words={words} hint={hint} />
      {picks && <RowMenu title={c.title} open={open} block={c.deleteBlock} onRename={() => setEditing(true)} onSelect={() => select.pick(false)} onArchive={onArchive} onDelete={() => setAsking(true)} />}
      {picks && <DeleteDialog open={asking} onCancel={() => setAsking(false)} onConfirm={() => { setAsking(false); onDelete(); }} />}
    </li>
  );
}

interface PastProps extends RowActions { id: string; title: string; /** Who ran it, for the hover. */ by?: string; lastTs: string | null; busy: boolean; disabled: boolean; onOpen: () => void }

/** A past chat: no process behind it. A click reopens it; the ⋮ menu renames it (kept on this device), archives it out of the list or deletes it to the trash. */
export function PastRow({ id, title, by, lastTs, busy, disabled, onOpen, onRename, onArchive, onDelete, select }: PastProps) {
  const [editing, setEditing] = useState(false);
  const [asking, setAsking] = useState(false);
  if (editing) return <RenameField title={title} onDone={(name) => { setEditing(false); if (name) onRename(name); }} />;
  return (
    <li className="group/row relative" {...{ [CHAT_ROW_ATTR]: id }} onContextMenu={openMenu}>
      <button type="button" disabled={disabled} aria-pressed={select.mode ? select.on : undefined} className={cn(CHAT_ROW, select.on && "bg-tone-info-bg")}
        onClick={(e) => { if (select.mode || isSelectClick(e)) select.pick(e.shiftKey); else onOpen(); }}>
        {select.mode && <SelectMark on={select.on} />}
        <Lines title={title}><RowMeta mark={null} words="" facts={[]} at={lastTs} /></Lines>
        {busy && <LoaderCircle aria-label="Opening" className="size-3.5 flex-none motion-safe:animate-spin" />}
      </button>
      <ChatPeek session={id} words="" hint={by ? `${title}\n${by}` : title} />
      <RowMenu title={title} onRename={() => setEditing(true)} onSelect={() => select.pick(false)} onArchive={onArchive} onDelete={() => setAsking(true)} />
      <DeleteDialog open={asking} onCancel={() => setAsking(false)} onConfirm={() => { setAsking(false); onDelete(); }} />
    </li>
  );
}
