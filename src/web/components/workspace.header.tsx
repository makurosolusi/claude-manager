import { useEffect, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Ellipsis, ExternalLink, PanelRight, Pencil, Trash2 } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { MentionText } from "@/components/workspace.mention.chips.tsx";
import { cn } from "@/lib/cn.ts";

export const FOCUS = "outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
/** A 32 px icon button (44 px on phones) with hover and pressed states. */
export const ICON_BTN = `inline-flex size-8 flex-none items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground aria-expanded:bg-accent aria-expanded:text-foreground aria-pressed:bg-accent aria-pressed:text-foreground max-sm:size-11 ${FOCUS}`;
export const MENU_ITEM = "flex min-h-11 w-full items-center gap-2 px-3 text-left text-sm outline-hidden hover:bg-surface-hover focus-visible:bg-surface-hover sm:min-h-8";
/** DOM id of the header's action group (before Files and More): the live chat puts its Activity button there. */
export const HEADER_ACTIONS_SLOT_ID = "workspace-header-actions";
/** DOM id of the More menu's extra-items spot: the live chat adds its Work board item. */
export const HEADER_MENU_SLOT_ID = "workspace-header-menu";

/** Renders a chat's header items into the frame header's `target`: the page draws the header before the chat (and its data) exists. */
export function HeaderSlot({ children, target = HEADER_ACTIONS_SLOT_ID }: { children: ReactNode; target?: string }) {
  const [el, setEl] = useState<HTMLElement | null>(null);
  useEffect(() => setEl(document.getElementById(target)), [target]);
  return el ? createPortal(children, el) : null;
}

/** Longest chat name the host accepts. */
export const TITLE_MAX = 60;

/** An icon button with its name in a tooltip (hover and keyboard focus); `kbd` is the shortcut shown next to it. */
export function IconButton({ label, kbd, side = "bottom", children, className, ...rest }: { label: string; kbd?: string; side?: "top" | "bottom" | "right"; children: ReactNode; className?: string } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <Tooltip side={side} content={kbd ? <span className="flex items-center gap-2">{label}<kbd className="font-sans text-muted-foreground">{kbd}</kbd></span> : label}>
      <button type="button" aria-label={label} aria-keyshortcuts={kbd ? kbdAria(kbd) : undefined} className={cn(ICON_BTN, className)} {...rest}>{children}</button>
    </Tooltip>
  );
}
const kbdAria = (kbd: string) => kbd.replace("⌘", "Meta+").replace("⇧", "Shift+");

/** Closes the popover a menu item sits in, then runs `then`. */
export const closeMenu = (e: { currentTarget: Element }, then: () => void) => {
  (e.currentTarget.closest("[popover]") as HTMLElement | null)?.hidePopover?.();
  then();
};

/** Click-to-rename title: a button that turns into a text box (Enter or leaving saves, Esc cancels). */
export function EditableTitle({ title, onRename, editing, setEditing, className }: { title: string; onRename?: (name: string) => void; editing: boolean; setEditing: (on: boolean) => void; className?: string }) {
  if (!onRename) return <h1 className={cn("min-w-0 text-sm font-medium", className)}><Tooltip side="bottom" content={title} className="max-w-full"><span className="block truncate"><MentionText text={title} /></span></Tooltip></h1>;
  if (editing) {
    const done = (el: HTMLInputElement, save: boolean) => {
      setEditing(false);
      const name = el.value.trim().slice(0, TITLE_MAX);
      if (save && name && name !== title) onRename(name);
    };
    return (
      <input
        autoFocus
        aria-label="Chat name"
        defaultValue={title}
        maxLength={TITLE_MAX}
        onFocus={(e) => e.currentTarget.select()}
        onBlur={(e) => done(e.currentTarget, true)}
        onKeyDown={(e) => { if (e.key === "Enter") done(e.currentTarget, true); else if (e.key === "Escape") { e.preventDefault(); done(e.currentTarget, false); } }}
        className={cn("h-8 min-w-0 flex-1 rounded-md border bg-background px-2 text-sm font-medium outline-hidden focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/30", className)}
      />
    );
  }
  return (
    <h1 className={cn("min-w-0", className)}>
      <Tooltip side="bottom" content={title} className="max-w-full"><button type="button" aria-label={`Rename chat: ${title}`} onClick={() => setEditing(true)} className={`block h-8 max-w-full truncate rounded-md px-1.5 text-left text-sm font-medium hover:bg-accent max-sm:min-h-11 ${FOCUS}`}><MentionText text={title} /></button></Tooltip>
    </h1>
  );
}

/** Header "More" menu: Rename, the technical view, Delete (asks first), and what a narrow header folds in (the Files panel) and the live chat's Work board item. */
export function ChatMenu({ details, onRename, onDelete, files }: { details?: string; onRename?: () => void; onDelete?: () => void; /** The Files panel: its button leaves the header below `md` and appears here. */ files?: { open: boolean; toggle: () => void } }) {
  const [asking, setAsking] = useState(false);
  // Files is the only item that shows below `md` only: with nothing else the menu would open empty from there, so its button goes too.
  const wideItems = !!(details || onRename || onDelete);
  return (
    <>
      <Popover align="end" label="Chat actions" trigger={(p) => (
        <Tooltip side="bottom" content="More" className={wideItems ? undefined : "md:hidden"}>
          <button type="button" aria-haspopup="menu" aria-label="More" {...p} className={ICON_BTN}><Ellipsis aria-hidden className="size-4" /></button>
        </Tooltip>
      )}>
        <div role="menu" aria-label="Chat actions" className="py-1">
          <div id={HEADER_MENU_SLOT_ID} className="empty:hidden" />
          {files && <button type="button" role="menuitem" className={`${MENU_ITEM} md:hidden`} onClick={(e) => closeMenu(e, files.toggle)}><PanelRight aria-hidden className="size-4 text-muted-foreground" />{files.open ? "Hide files" : "Show files"}</button>}
          {onRename && <button type="button" role="menuitem" className={MENU_ITEM} onClick={(e) => closeMenu(e, onRename)}><Pencil aria-hidden className="size-4 text-muted-foreground" />Rename</button>}
          {details && <a role="menuitem" href={details} className={MENU_ITEM}><ExternalLink aria-hidden className="size-4 text-muted-foreground" />Open technical view</a>}
          {onDelete && <button type="button" role="menuitem" className={`${MENU_ITEM} text-tone-danger-fg`} onClick={(e) => closeMenu(e, () => setAsking(true))}><Trash2 aria-hidden className="size-4" />Delete</button>}
        </div>
      </Popover>
      {onDelete && <DeleteChatDialog open={asking} onCancel={() => setAsking(false)} onConfirm={() => { setAsking(false); onDelete(); }} />}
    </>
  );
}

/** Delete stops Claude and removes the chat from the open chats; the conversation file stays, so it can come back under Recents. */
export const DeleteChatDialog = ({ open, onConfirm, onCancel }: { open: boolean; onConfirm: () => void; onCancel: () => void }) => (
  <ConfirmDialog
    open={open}
    destructive
    title="Delete this chat?"
    body="Claude stops working on it and it leaves your open chats. The conversation itself stays saved on this computer and shows up again under Recents."
    confirmLabel="Delete chat"
    onConfirm={onConfirm}
    onCancel={onCancel}
  />
);
