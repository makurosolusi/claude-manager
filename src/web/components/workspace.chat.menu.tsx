import { useState } from "react";
import { Archive, ArchiveRestore, ArrowDown, ArrowUp, EllipsisVertical, ExternalLink, ListChecks, Mail, MailOpen, Pencil, Pin, PinOff, SquareKanban, Trash2, type LucideIcon } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { closeMenu, MENU_ITEM } from "@/components/workspace.header.tsx";
import { ROW_MORE } from "@/components/workspace.recents.parts.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { FOR_GOOD_NOTE } from "@/lib/workspace.chats.clean.ts";

// The one menu of a chat: in the header's More, on an open chat, an earlier one and an archived one. Two words tidy up: Archive
// (at once, with Undo) and Delete for good (asks first).

/** What can be done with a chat from where its menu is; an action the place does not have is absent, and so is its entry. */
export interface ChatActions {
  onRename?: () => void;
  pinned?: boolean; onPin?: () => void;
  unread?: boolean; onMark?: () => void;
  /** Changes places with the chat above or below. */ onMove?: (delta: -1 | 1) => void;
  /** The keyboard and touch way into picking several. */ onSelect?: () => void;
  onArchive?: () => void;
  onRestore?: () => void;
  onDelete?: () => void;
  /** Why it cannot be deleted right now: the entry is off and says so. */ block?: string | null;
  onBoard?: () => void;
  /** Link to the manager page of the chat (the technical view). */ details?: string;
}

/** The entries, for inside a `role="menu"`; `onDelete` only asks, so the caller draws DeleteChatDialog outside the popover. */
export function ChatMenuItems({ chat: c }: { chat: ChatActions }) {
  const item = (id: string, label: string, Icon: LucideIcon, run: () => void, hint?: string) => (
    <button type="button" role="menuitem" data-more={id} className={MENU_ITEM} onClick={(e) => closeMenu(e, run)}>
      <Icon aria-hidden className="size-4 flex-none text-muted-foreground" /><span className="flex-1">{label}</span>
      {hint && <kbd className="font-sans text-xs text-muted-foreground max-sm:hidden">{hint}</kbd>}
    </button>
  );
  return (
    <div role="group" aria-label="This chat" data-chat-menu="" className="py-1 empty:hidden">
      {c.onRename && item("rename", "Rename", Pencil, c.onRename)}
      {c.onPin && item("pin", c.pinned ? "Unpin" : "Pin", c.pinned ? PinOff : Pin, c.onPin)}
      {c.onMark && item("mark", c.unread ? "Mark as read" : "Mark as unread", c.unread ? MailOpen : Mail, c.onMark)}
      {c.onMove && item("up", "Move up", ArrowUp, () => c.onMove!(-1), "⌥↑")}
      {c.onMove && item("down", "Move down", ArrowDown, () => c.onMove!(1), "⌥↓")}
      {c.onSelect && item("select", "Select", ListChecks, c.onSelect)}
      {c.onRestore && item("restore", "Restore", ArchiveRestore, c.onRestore)}
      {c.onArchive && item("archive", "Archive", Archive, c.onArchive)}
      {c.onDelete && (
        <button type="button" role="menuitem" data-more="delete" disabled={!!c.block} title={c.block ?? undefined} className={`${MENU_ITEM} text-tone-danger-fg disabled:opacity-60`} onClick={(e) => closeMenu(e, c.onDelete!)}>
          <Trash2 aria-hidden className="size-4 flex-none" /><span className="min-w-0"><span className="block">Delete for good</span>{c.block && <span className="block text-xs whitespace-normal text-muted-foreground">{c.block}</span>}</span>
        </button>
      )}
      {c.onBoard && item("board", "Open Work board", SquareKanban, c.onBoard)}
      {c.details && <a role="menuitem" data-more="details" href={c.details} onClick={(e) => closeMenu(e, () => {})} className={MENU_ITEM}><ExternalLink aria-hidden className="size-4 flex-none text-muted-foreground" />Open technical view</a>}
    </div>
  );
}

/** Asks before a chat is deleted for good, wherever that was picked. */
export const DeleteChatDialog = ({ title, open, onCancel, onConfirm }: { title?: string; open: boolean; onCancel: () => void; onConfirm: () => void }) => (
  <ConfirmDialog open={open} destructive title={title ? `Delete “${title}” for good?` : "Delete this chat for good?"} confirmLabel="Delete for good" onCancel={onCancel} onConfirm={onConfirm} body={FOR_GOOD_NOTE} />
);

/** The ⋮ of a chat's row, with its menu and the question before a delete. */
export function ChatMenuButton({ title, chat }: { title: string; chat: ChatActions }) {
  const [asking, setAsking] = useState(false);
  return (
    <>
      <Popover align="end" label={`Actions for ${title}`} trigger={(p) => (
        <button type="button" data-row-menu={title} aria-haspopup="menu" aria-label={`More for ${title}`} {...p} className={ROW_MORE}><EllipsisVertical aria-hidden className="size-3.5" /></button>
      )}>
        <div role="menu" aria-label="Chat actions" className="min-w-52"><ChatMenuItems chat={{ ...chat, onDelete: chat.onDelete && (() => setAsking(true)) }} /></div>
      </Popover>
      {chat.onDelete && <DeleteChatDialog title={title} open={asking} onCancel={() => setAsking(false)} onConfirm={() => { setAsking(false); chat.onDelete!(); }} />}
    </>
  );
}
