import { useState } from "react";
import { Pencil, Pin, PinOff, Trash2 } from "lucide-react";
import type { BrainItem, BrainSectionId } from "../../brain/brain.types.ts";
import { ItemEditor } from "@/components/brain.item.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { AUTHOR_LABEL, highlight, splitWhy } from "@/lib/memory.model.ts";

const TAP = "max-sm:size-11";

/** `text` with the words of `q` wrapped in `<mark>`; a text node, never HTML. */
export function Marked({ text, q }: { text: string; q?: string | undefined }) {
  if (!q) return <>{text}</>;
  return <>{highlight(text, q).map((p, i) => (p.hit ? <mark key={i} className="rounded-[2px] bg-tone-warning-bg px-0.5 text-foreground">{p.text}</mark> : <span key={i}>{p.text}</span>))}</>;
}

export interface NoteActions {
  save: (text: string) => Promise<string | null>;
  remove: () => void;
  pin: (pinned: boolean) => void;
  /** Tasks only. */
  done?: () => void;
}

interface Props {
  item: BrainItem;
  section: BrainSectionId;
  readOnly: boolean;
  /** The note a deep link or a search hit points at. */
  focused: boolean;
  q?: string | undefined;
  act: NoteActions;
}

/** One note as a card row: task checkbox, text (decisions with their why), author and time, then edit / pin / delete. */
export function NoteCard({ item, section, readOnly, focused, q, act }: Props) {
  const [editing, setEditing] = useState(false);
  const { text, why } = section === "decisions" ? splitWhy(item.text) : { text: item.text, why: undefined };
  const pinned = item.pinned === true;
  return (
    <li id={`note-${item.id}`} tabIndex={-1}
      className={cn("group flex min-w-0 items-start gap-2.5 rounded-md px-2 py-2 outline-hidden transition-colors hover:bg-surface-hover/60 focus-visible:ring-2 focus-visible:ring-ring",
        focused && "bg-tone-info-bg ring-1 ring-tone-info-border")}>
      {section === "tasks" && (
        <input type="checkbox" checked={false} disabled={readOnly || !act.done} aria-label={`Mark done: ${item.text}`}
          onChange={() => act.done?.()} className="mt-0.5 size-4 shrink-0 cursor-pointer accent-foreground max-sm:mt-3.5 max-sm:size-5" />
      )}
      {editing ? (
        <ItemEditor initial={item.text} label="Note text" onSave={async (t) => { const err = await act.save(t); if (!err) setEditing(false); return err; }} onCancel={() => setEditing(false)} />
      ) : (
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <p className="text-sm leading-snug break-words"><Marked text={text} q={q} /></p>
          {why && <p className="border-l-2 pl-2 text-[13px] text-muted-foreground break-words"><span className="font-medium text-foreground/80">Why: </span><Marked text={why} q={q} /></p>}
          <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
            {pinned && <span className="inline-flex items-center gap-1"><Pin aria-hidden className="size-3" />Pinned</span>}
            <span className="rounded-sm border px-1.5">{AUTHOR_LABEL[item.src]}</span>
            {item.at && <RelativeTime iso={item.at} />}
          </p>
        </div>
      )}
      {!readOnly && !editing && (
        <span className="flex shrink-0 items-center opacity-100 transition-opacity sm:opacity-0 sm:group-focus-within:opacity-100 sm:group-hover:opacity-100">
          <Button size="icon-sm" variant="ghost" aria-label="Edit note" title="Edit" className={TAP} onClick={() => setEditing(true)}><Pencil aria-hidden /></Button>
          <Button size="icon-sm" variant="ghost" aria-label={pinned ? "Unpin note" : "Pin note"} aria-pressed={pinned} title={pinned ? "Unpin" : "Pin: never archived or changed by managers"} className={TAP} onClick={() => act.pin(!pinned)}>
            {pinned ? <PinOff aria-hidden /> : <Pin aria-hidden />}
          </Button>
          <Button size="icon-sm" variant="ghost" aria-label="Delete note" title="Delete" className={TAP} onClick={act.remove}><Trash2 aria-hidden /></Button>
        </span>
      )}
    </li>
  );
}
