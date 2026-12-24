import { FileSearch, History, Link2, ListChecks, MessageSquareText, MoreHorizontal, Pin, RefreshCw, Trash2, VolumeX } from "lucide-react";
import { MenuRows, type MenuAction } from "@/components/people.menu.tsx";
import { IconButton } from "@/components/ui/icon.button.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { cn } from "@/lib/cn.ts";
import { words } from "../../lang/lang.ts";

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

const SAY = words(
  {
    hideHistory: "Hide history", history: "History", rewrite: "Write the summary again", rewriteHint: "From the original text of the recording",
    summarise: "Summarise with manager", summariseHint: "Sends the note to the manager of your chat", copyLink: "Copy link", research: "Make a research file", plan: "Make a plan",
    deleteAudio: "Delete audio", deleteAudioHint: "Text and summary stay", group: "Note actions", unpin: "Unpin", pin: "Pin", moreActions: "More actions", more: "More", remove: "Remove", toTrash: "Move to trash",
  },
  {
    hideHistory: "Sembunyikan riwayat", history: "Riwayat", rewrite: "Tulis ulang ringkasan", rewriteHint: "Dari teks asli rekaman",
    summarise: "Ringkas dengan manager", summariseHint: "Mengirim catatan ke manager di chat Anda", copyLink: "Salin tautan", research: "Buat berkas riset", plan: "Buat rencana",
    deleteAudio: "Hapus audio", deleteAudioHint: "Teks dan ringkasan tetap ada", group: "Tindakan catatan", unpin: "Lepas sematan", pin: "Sematkan", moreActions: "Tindakan lainnya", more: "Lainnya", remove: "Buang", toTrash: "Pindahkan ke sampah",
  },
);

/** What the owner can do with the open note beyond writing in it: Pin, and the rest under More with Move to trash set apart. */
export function NoteActions({ pinned, historyOpen, busy, onPin, onHistory, onSummarise, rewrite, onCopyLink, onPromote, deleteAudio, onTrash }: Props) {
  const t = SAY();
  const more: MenuAction[] = [
    { label: historyOpen ? t.hideHistory : t.history, icon: History, onClick: onHistory },
    rewrite
      ? { label: t.rewrite, icon: RefreshCw, hint: t.rewriteHint, disabled: busy || rewrite.disabled, onClick: rewrite.onClick }
      : { label: t.summarise, icon: MessageSquareText, hint: t.summariseHint, disabled: busy, onClick: onSummarise },
    { label: t.copyLink, icon: Link2, onClick: onCopyLink },
    { label: t.research, icon: FileSearch, disabled: busy, onClick: () => onPromote("research") },
    { label: t.plan, icon: ListChecks, disabled: busy, onClick: () => onPromote("plan") },
    ...(deleteAudio ? [{ label: t.deleteAudio, icon: VolumeX, hint: t.deleteAudioHint, disabled: busy || deleteAudio.disabled, onClick: deleteAudio.onClick }] : []),
  ];
  return (
    <div className="flex flex-none items-center gap-1" role="group" aria-label={t.group}>
      <IconButton label={pinned ? t.unpin : t.pin} pressed={pinned} disabled={busy} onClick={onPin}><Pin aria-hidden className={cn("size-4", pinned && "fill-current")} /></IconButton>
      <Popover align="end" label={t.moreActions} trigger={(p) => <IconButton label={t.more} {...p}><MoreHorizontal aria-hidden className="size-5" /></IconButton>}>
        <MenuRows label={t.moreActions} items={more} />
        <div className="border-t"><MenuRows label={t.remove} items={[{ label: t.toTrash, icon: Trash2, danger: true, disabled: busy, onClick: onTrash }]} /></div>
      </Popover>
    </div>
  );
}
