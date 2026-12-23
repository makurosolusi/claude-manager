import { FileSearch, History, Link2, ListChecks, MessageSquareText, MoreHorizontal, Pin, RefreshCw, Trash2, VolumeX } from "lucide-react";
import { MenuRows, type MenuAction } from "@/components/people.menu.tsx";
import { IconButton } from "@/components/ui/icon.button.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { cn } from "@/lib/cn.ts";

interface Props {
  pinned: boolean;
  historyOpen: boolean;
  /** An action is running; the others wait. */
  busy: boolean;
  onPin: () => void;
  onHistory: () => void;
  onSummarise: () => void;
  /** Set on a recorded note, instead of Summarise with manager: what people said never goes to a manager that can act on it. */
  rewrite?: { disabled: boolean; onClick: () => void };
  onCopyLink: () => void;
  onPromote: (kind: "research" | "plan") => void;
  /** Set while the note has audio that can be deleted; asks first. */
  deleteAudio?: { disabled: boolean; onClick: () => void };
  onTrash: () => void;
}

/** What the owner can do with the open note beyond writing in it: Pin, and the rest under More with Move to trash set apart. */
export function NoteActions({ pinned, historyOpen, busy, onPin, onHistory, onSummarise, rewrite, onCopyLink, onPromote, deleteAudio, onTrash }: Props) {
  const more: MenuAction[] = [
    { label: historyOpen ? "Hide history" : "History", icon: History, onClick: onHistory },
    rewrite
      ? { label: "Write the summary again", icon: RefreshCw, hint: "From the original text of the recording", disabled: busy || rewrite.disabled, onClick: rewrite.onClick }
      : { label: "Summarise with manager", icon: MessageSquareText, hint: "Sends the note to the manager of your chat", disabled: busy, onClick: onSummarise },
    { label: "Copy link", icon: Link2, onClick: onCopyLink },
    { label: "Make a research file", icon: FileSearch, disabled: busy, onClick: () => onPromote("research") },
    { label: "Make a plan", icon: ListChecks, disabled: busy, onClick: () => onPromote("plan") },
    ...(deleteAudio ? [{ label: "Delete audio", icon: VolumeX, hint: "Text and summary stay", disabled: busy || deleteAudio.disabled, onClick: deleteAudio.onClick }] : []),
  ];
  return (
    <div className="flex flex-none items-center gap-1" role="group" aria-label="Note actions">
      <IconButton label={pinned ? "Unpin" : "Pin"} pressed={pinned} disabled={busy} onClick={onPin}><Pin aria-hidden className={cn("size-4", pinned && "fill-current")} /></IconButton>
      <Popover align="end" label="More actions" trigger={(t) => <IconButton label="More" {...t}><MoreHorizontal aria-hidden className="size-5" /></IconButton>}>
        <MenuRows label="More actions" items={more} />
        <div className="border-t"><MenuRows label="Remove" items={[{ label: "Move to trash", icon: Trash2, danger: true, disabled: busy, onClick: onTrash }]} /></div>
      </Popover>
    </div>
  );
}
