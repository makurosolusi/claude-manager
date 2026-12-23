import { FileDiff } from "lucide-react";
import { PARTLY_TRACKED_NOTE, pillText, UNTRACKED_REPLY_NOTE, type ReplyEntry } from "@/lib/workspace.changes.ts";

const MINUS = "−";

/** Under a reply: "3 files changed +12 −4" opening the Changes tab; hidden at 0 files or while the reply is still open. */
export function ChangesPill({ entry, onOpen }: { entry: ReplyEntry | undefined; onOpen: (entryId: string) => void }) {
  if (!entry || entry.state === "open") return null;
  if (entry.state === "untracked") return <p className="text-xs text-muted-foreground">{UNTRACKED_REPLY_NOTE}</p>;
  const text = pillText(entry);
  if (!text) return null;
  const n = entry.files.length;
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <button
        type="button"
        aria-label={`${text}. View changes`}
        onClick={() => onOpen(entry.id)}
        className="inline-flex min-h-8 items-center gap-1.5 rounded-full border bg-card px-3 text-xs outline-hidden hover:bg-accent focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:min-h-11"
      >
        <FileDiff aria-hidden className="size-3.5 text-muted-foreground" />
        <span>{n === 1 ? "1 file" : `${n} files`} changed</span>
        <span className="text-tone-success-fg">+{entry.added}</span>
        <span className="text-tone-danger-fg">{MINUS}{entry.removed}</span>
      </button>
      {entry.partial && <span className="text-xs text-muted-foreground">{PARTLY_TRACKED_NOTE}</span>}
    </div>
  );
}
