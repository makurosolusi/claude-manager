import { useState } from "react";
import { ArrowDownToLine, Pin, PinOff, X } from "lucide-react";
import type { MemoryItem } from "../../brain/brain.memory.types.ts";
import { ItemEditor } from "@/components/brain.item.tsx";
import { useManagerLabel } from "@/components/notes.author.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { Button } from "@/components/ui/button.tsx";
import { sourceText } from "@/lib/brain.global.model.ts";
import { cn } from "@/lib/cn.ts";

const TAP = "max-sm:size-11";

export interface NoteRowProps {
  item: MemoryItem;
  readOnly: boolean;
  /** The controls stay in place but do nothing yet: the note was not read on this visit. */
  disabled?: boolean;
  onSave: (text: string) => Promise<string | null>;
  onRemove: () => void;
  onPin: (pinned: boolean) => void;
  /** Absent when there is no project to move to. */
  onMove?: () => void;
}

/** One global note: pin, text (tap to edit), who wrote it and when, move to this project, remove. */
export function NoteRow({ item, readOnly, disabled, onSave, onRemove, onPin, onMove }: NoteRowProps) {
  const [editing, setEditing] = useState(false);
  const manager = useManagerLabel();
  return (
    <li className="flex min-w-0 items-start gap-2 py-1.5">
      {readOnly ? (
        item.pinned && <Pin aria-label="Pinned" className="mt-1 size-3.5 shrink-0 text-muted-foreground" />
      ) : (
        <Button size="icon-sm" variant="ghost" aria-label={item.pinned ? "Unpin note" : "Pin note"} aria-pressed={item.pinned} className={TAP} disabled={disabled} onClick={() => onPin(!item.pinned)}>
          {item.pinned ? <PinOff aria-hidden /> : <Pin aria-hidden />}
        </Button>
      )}
      {editing ? (
        <ItemEditor initial={item.text} label="Note text" onSave={async (t) => { const err = await onSave(t); if (!err) setEditing(false); return err; }} onCancel={() => setEditing(false)} />
      ) : (
        <>
          {readOnly ? (
            <span className="min-w-0 flex-1 py-1 text-sm break-words">{item.text}</span>
          ) : (
            <button type="button" title="Edit" disabled={disabled} className={cn("min-h-11 min-w-0 flex-1 rounded-sm py-1 text-left text-sm break-words hover:bg-surface-hover sm:min-h-8", "outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring")} onClick={() => setEditing(true)}>
              {item.text}
            </button>
          )}
          <span className="mt-1.5 flex shrink-0 flex-col items-end gap-0.5 text-xs text-muted-foreground sm:flex-row sm:items-center sm:gap-2">
            <span className="rounded-sm bg-foreground/[0.06] px-1.5">{sourceText(item, manager)}</span>
            <RelativeTime iso={item.createdAt} clock />
          </span>
          {!readOnly && onMove && (
            <Button size="icon-sm" variant="ghost" aria-label="Move to this project only" title="Move to this project only" className={TAP} disabled={disabled} onClick={onMove}><ArrowDownToLine aria-hidden /></Button>
          )}
          {!readOnly && <Button size="icon-sm" variant="ghost" aria-label="Remove note" className={TAP} disabled={disabled} onClick={onRemove}><X aria-hidden /></Button>}
        </>
      )}
    </li>
  );
}
