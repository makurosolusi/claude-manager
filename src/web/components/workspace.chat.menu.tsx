import { useState } from "react";
import { Archive, ArchiveRestore, ArrowDown, ArrowRightLeft, ArrowUp, EllipsisVertical, ExternalLink, Info, ListChecks, Mail, MailOpen, MessageSquareText, Minimize2, Pencil, Pin, PinOff, SquareKanban, Trash2, type LucideIcon } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { closeMenu, MENU_ITEM } from "@/components/workspace.header.tsx";
import { ROW_MORE, ROW_MORE_SHOWN } from "@/components/workspace.recents.parts.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { cn } from "@/lib/cn.ts";
import { forGoodNote } from "@/lib/workspace.chats.clean.ts";
import { useKeyLabel } from "@/lib/shortcuts.keys.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    group: "This chat", mine: "Your messages", minimize: "Minimize chat", rename: "Rename", next: "Go on in a new chat", pin: "Pin", unpin: "Unpin", read: "Mark as read", unread: "Mark as unread", up: "Move up", down: "Move down", select: "Select", restore: "Restore", archive: "Archive",
    del: "Delete for good", board: "Open Work board", details: "Chat details", technical: "Open technical view", delTitle: (title: string) => `Delete “${title}” for good?`, delThis: "Delete this chat for good?", cancel: "Cancel",
    actionsFor: (title: string) => `Actions for ${title}`, moreFor: (title: string) => `More for ${title}`, actions: "Chat actions",
  },
  {
    group: "Chat ini", mine: "Pesan Anda", minimize: "Kecilkan chat", rename: "Ganti nama", next: "Lanjut di chat baru", pin: "Sematkan", unpin: "Lepas sematan", read: "Tandai sudah dibaca", unread: "Tandai belum dibaca", up: "Naikkan", down: "Turunkan", select: "Pilih", restore: "Pulihkan", archive: "Arsipkan",
    del: "Hapus selamanya", board: "Buka board kerja", details: "Rincian chat", technical: "Buka tampilan teknis", delTitle: (title) => `Hapus “${title}” selamanya?`, delThis: "Hapus chat ini selamanya?", cancel: "Tidak jadi",
    actionsFor: (title) => `Aksi untuk ${title}`, moreFor: (title) => `Menu untuk ${title}`, actions: "Menu chat",
  },
);

// The one menu of a chat: in the header's More, on an open chat, an earlier one and an archived one. Two words tidy up: Archive
// (at once, with Undo) and Delete for good (asks first).

/** What can be done with a chat from where its menu is; an action the place does not have is absent, and so is its entry. */
export interface ChatActions {
  onRename?: () => void;
  pinned?: boolean; onPin?: () => void;
  unread?: boolean; onMark?: () => void;
  /** Changes places with the chat above or below. */ onMove?: (delta: -1 | 1) => void;
  /** The keyboard and touch way into picking several. */ onSelect?: () => void;
  /** Goes on in a new chat that takes the open work along. */ onNext?: () => void;
  onArchive?: () => void;
  onRestore?: () => void;
  onDelete?: () => void;
  /** Why it cannot be deleted right now: the entry is off and says so. */ block?: string | null;
  onBoard?: () => void;
  /** Puts the chat away in the row under the message box; it runs on. */ onMinimize?: () => void;
  /** Lists only the owner's messages of the chat on screen. */ onMine?: () => void;
  /** Opens the Chat details dialog; only for a chat with a manager record. */ onDetails?: () => void;
  /** Link to the manager page of the chat (the technical view), offered when there is no dialog. */ details?: string;
}

/** The entries, for inside a `role="menu"`; `onDelete` only asks, so the caller draws DeleteChatDialog outside the popover. */
export function ChatMenuItems({ chat: c }: { chat: ChatActions }) {
  const t = SAY();
  const minimizeKey = useKeyLabel("minimize");
  const item = (id: string, label: string, Icon: LucideIcon, run: () => void, hint?: string) => (
    <button type="button" role="menuitem" data-more={id} className={MENU_ITEM} onClick={(e) => closeMenu(e, run)}>
      <Icon aria-hidden className="size-4 flex-none text-muted-foreground" /><span className="flex-1">{label}</span>
      {hint && <kbd className="font-sans text-xs text-muted-foreground max-sm:hidden [@media(pointer:coarse)]:hidden">{hint}</kbd>}
    </button>
  );
  return (
    <div role="group" aria-label={t.group} data-chat-menu="" className="py-1 empty:hidden">
      {c.onMine && item("mine", t.mine, MessageSquareText, c.onMine)}
      {c.onMinimize && item("minimize", t.minimize, Minimize2, c.onMinimize, minimizeKey)}
      {c.onRename && item("rename", t.rename, Pencil, c.onRename)}
      {c.onPin && item("pin", c.pinned ? t.unpin : t.pin, c.pinned ? PinOff : Pin, c.onPin)}
      {c.onMark && item("mark", c.unread ? t.read : t.unread, c.unread ? MailOpen : Mail, c.onMark)}
      {c.onMove && item("up", t.up, ArrowUp, () => c.onMove!(-1), "⌥↑")}
      {c.onMove && item("down", t.down, ArrowDown, () => c.onMove!(1), "⌥↓")}
      {c.onSelect && item("select", t.select, ListChecks, c.onSelect)}
      {c.onRestore && item("restore", t.restore, ArchiveRestore, c.onRestore)}
      {c.onNext && item("next", t.next, ArrowRightLeft, c.onNext)}
      {c.onArchive && item("archive", t.archive, Archive, c.onArchive)}
      {c.onBoard && item("board", t.board, SquareKanban, c.onBoard)}
      {c.onDetails ? item("details", t.details, Info, c.onDetails)
        : c.details && <a role="menuitem" data-more="details" href={c.details} onClick={(e) => closeMenu(e, () => {})} className={MENU_ITEM}><ExternalLink aria-hidden className="size-4 flex-none text-muted-foreground" />{t.technical}</a>}
      {c.onDelete && <>
        <div role="separator" className="my-1 h-px bg-border" />
        <button type="button" role="menuitem" data-more="delete" disabled={!!c.block} title={c.block ?? undefined} className={`${MENU_ITEM} text-tone-danger-fg disabled:opacity-60`} onClick={(e) => closeMenu(e, c.onDelete!)}>
          <Trash2 aria-hidden className="size-4 flex-none" /><span className="min-w-0"><span className="block">{t.del}</span>{c.block && <span className="block text-xs whitespace-normal text-muted-foreground">{c.block}</span>}</span>
        </button>
      </>}
    </div>
  );
}

/** Asks before a chat is deleted for good, wherever that was picked. */
export const DeleteChatDialog = ({ title, open, onCancel, onConfirm }: { title?: string; open: boolean; onCancel: () => void; onConfirm: () => void }) => (
  <ConfirmDialog open={open} destructive title={title ? SAY().delTitle(title) : SAY().delThis} confirmLabel={SAY().del} cancelLabel={SAY().cancel} onCancel={onCancel} onConfirm={onConfirm} body={forGoodNote()} />
);

/** The ⋮ of a chat's row, with its menu and the question before a delete. `current`: the open chat's ⋮ shows without hover. */
export function ChatMenuButton({ title, chat, current }: { title: string; chat: ChatActions; current?: boolean }) {
  const [asking, setAsking] = useState(false);
  return (
    <>
      <Popover align="end" label={SAY().actionsFor(title)} trigger={(p) => (
        <button type="button" data-row-menu={title} aria-haspopup="menu" aria-label={SAY().moreFor(title)} {...p} className={cn(ROW_MORE, current && ROW_MORE_SHOWN)}><EllipsisVertical aria-hidden className="size-3.5" /></button>
      )}>
        <div role="menu" aria-label={SAY().actions} className="min-w-52"><ChatMenuItems chat={{ ...chat, onDelete: chat.onDelete && (() => setAsking(true)) }} /></div>
      </Popover>
      {chat.onDelete && <DeleteChatDialog title={title} open={asking} onCancel={() => setAsking(false)} onConfirm={() => { setAsking(false); chat.onDelete!(); }} />}
    </>
  );
}
