import { createContext, useRef } from "react";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { MentionText } from "@/components/workspace.mention.chips.tsx";
import { cn } from "@/lib/cn.ts";

export const FOCUS = "focus-ring";
/** An icon button of the shared `size-hit` (32 px, larger where a row sets `--spacing-hit`; 44 px on phones) with hover and pressed states. */
export const ICON_BTN = `inline-flex size-hit flex-none items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground aria-expanded:bg-accent aria-expanded:text-foreground aria-pressed:bg-tone-info-bg aria-pressed:text-tone-info-fg max-sm:size-touch ${FOCUS}`;
export const MENU_ITEM = "flex min-h-11 w-full items-center gap-2 px-3 text-left text-sm outline-hidden hover:bg-surface-hover focus-visible:bg-surface-hover sm:min-h-8";
/** What a live chat tells the page header, which is drawn before the chat and its data exist. */
export interface ChatHead {
  /** It works. */
  live: boolean;
  /** A title to show in place of one that says nothing. */
  title: string | null;
  /** The Overview beside the chat (a drawer when not `docked`), and the Work board: entries in More. */
  overview?: { open: boolean; docked: boolean; toggle: () => void };
  openBoard?: () => void;
}
export const NO_CHAT_HEAD: ChatHead = { live: false, title: null };
export const ChatHeadContext = createContext<(head: ChatHead) => void>(() => {});

/** Longest chat name the host accepts. */
export const TITLE_MAX = 60;

/** The shared icon button (ui/icon.button.tsx), kept here for the callers that import it from the header. */
export { IconButton } from "@/components/ui/icon.button.tsx";

/** Closes the popover a menu item sits in, then runs `then`. */
export const closeMenu = (e: { currentTarget: Element }, then: () => void) => {
  (e.currentTarget.closest("[popover]") as HTMLElement | null)?.hidePopover?.();
  then();
};

/** Click-to-rename title: a button that turns into a text box (Enter or leaving saves, Esc cancels). */
export function EditableTitle({ title, onRename, editing, setEditing, className }: { title: string; onRename?: (name: string) => void; editing: boolean; setEditing: (on: boolean) => void; className?: string }) {
  /** Esc out of the box: the title button takes the focus back once it is drawn again. */
  const back = useRef(false);
  if (!onRename) return <h1 className={cn("min-w-0 text-sm font-medium", className)}><Tooltip side="bottom" content={title} className="max-w-full"><span className="block truncate"><MentionText text={title} /></span></Tooltip></h1>;
  if (editing) {
    const done = (el: HTMLInputElement, save: boolean) => {
      setEditing(false);
      const name = el.value.trim();
      // Untouched means untouched, also for a shown title longer than a name may be.
      if (save && name && name !== title.trim()) onRename(name.slice(0, TITLE_MAX));
    };
    return (
      <input
        autoFocus
        aria-label="Chat name"
        defaultValue={title}
        maxLength={TITLE_MAX}
        onFocus={(e) => e.currentTarget.select()}
        onBlur={(e) => done(e.currentTarget, true)}
        onKeyDown={(e) => { if (e.key === "Enter") done(e.currentTarget, true); else if (e.key === "Escape") { e.preventDefault(); back.current = true; done(e.currentTarget, false); } }}
        className={cn("h-8 min-w-0 flex-1 rounded-md border bg-background px-2 text-sm font-medium outline-hidden focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/30", className)}
      />
    );
  }
  return (
    <h1 className={cn("min-w-0", className)}>
      <Tooltip side="bottom" content={title} className="max-w-full"><button type="button" ref={(b) => { if (b && back.current) { back.current = false; b.focus(); } }} aria-label={`Rename chat: ${title}`} onClick={() => setEditing(true)} className={`block h-8 max-w-full truncate rounded-md px-1.5 text-left text-sm font-medium hover:bg-accent max-sm:min-h-11 ${FOCUS}`}><MentionText text={title} /></button></Tooltip>
    </h1>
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
