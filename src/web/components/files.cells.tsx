import { useState } from "react";
import { ImageOff, MessageSquareShare, Trash2 } from "lucide-react";
import type { AttachmentItem } from "../../attachments/attachments.types.ts";
import { itemKey, PickBox } from "@/components/chat.attachments.select.tsx";
import { fmtBytes, imageLabel, thumbUrl } from "@/components/chat.images.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { cn } from "@/lib/cn.ts";
import { fmtTime } from "@/lib/format.ts";

/** Who stored an image, as the list says it. */
export const senderOf = (it: Pick<AttachmentItem, "kind" | "by">): string => (it.kind === "tool" ? "A tool" : it.by === "loopback" || it.by === "owner" ? "You" : "You (another device)");

/** True when the image can open in the viewer (it has a file and was not deleted). */
export const isViewable = (it: AttachmentItem): boolean => !it.deleted && !it.missing;

/** The image's name and size on one line. */
export const captionOf = (it: AttachmentItem): string => [imageLabel(it, it.idx), fmtBytes(it.size)].filter(Boolean).join(" · ");

/** "Dec 14": the day an image was stored (the title of the row has the time and who). */
const fmtDay = (ms: number): string => new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" });

interface CellProps {
  it: AttachmentItem;
  /** Delete and select are offered (the page can write). */
  canWrite: boolean;
  selecting: boolean; picked: boolean; busy: boolean;
  /** Flips the pick (starts select mode when it was off). */
  onToggle: () => void; onOpen: () => void; onDelete: () => void; onLocate?: () => void;
  /** The picture's name in words, instead of its file name. */
  label?: string;
}

/** The preview of one image, filling its box; a grey icon when it is gone or cannot load. */
function Thumb({ it, label }: { it: AttachmentItem; label: string }) {
  const [failed, setFailed] = useState(false);
  if (failed || !isViewable(it)) return <span role="img" aria-label={`${label}: not available`} className="flex size-full items-center justify-center text-muted-foreground"><ImageOff aria-hidden className="size-5" /></span>;
  return <img src={thumbUrl(it.key)} alt={label} loading="lazy" decoding="async" onError={() => setFailed(true)} className="size-full object-cover" />;
}

/** The thumbnail button that opens the viewer. */
const OpenThumb = ({ it, onOpen, label, className }: Pick<CellProps, "it" | "onOpen"> & { label: string; className: string }) => (
  <button type="button" data-file-key={itemKey(it)} onClick={onOpen} disabled={!isViewable(it)} aria-label={`Open ${label}`} className={cn("relative block shrink-0 overflow-hidden rounded-md border bg-muted", FOCUS, className)}><Thumb it={it} label={label} /></button>
);

/** One square cell of the grid: the thumbnail, a checkbox on hover (always in select mode) and the name below. */
export function GridCell({ it, canWrite, selecting, picked, onToggle, onOpen, label = imageLabel(it, it.idx) }: CellProps) {
  return (
    <li className="group/cell relative flex min-w-0 flex-col gap-1">
      <OpenThumb it={it} onOpen={onOpen} label={label} className="aspect-square w-full" />
      {canWrite && (
        <span className={cn("absolute top-1.5 left-1.5 flex rounded bg-background/85 p-0.5 opacity-0 shadow-sm group-focus-within/cell:opacity-100 group-hover/cell:opacity-100 pointer-coarse:opacity-100", (selecting || picked) && "opacity-100")}>
          <PickBox label={label} checked={picked} onToggle={onToggle} />
        </span>
      )}
      <p className="truncate text-[11px] leading-tight text-muted-foreground" title={`${[label, fmtBytes(it.size)].filter(Boolean).join(" · ")} · ${senderOf(it)}`}>{label}</p>
    </li>
  );
}

const ACT = `inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-60 max-sm:size-11 ${FOCUS}`;

/** One compact row: small thumbnail, name and size, who and when, and the actions on the right. */
export function FileRow({ it, canWrite, selecting, picked, busy, onToggle, onOpen, onDelete, onLocate, label = imageLabel(it, it.idx) }: CellProps) {
  return (
    <li className="flex min-w-0 items-center gap-2">
      {canWrite && selecting && <PickBox label={label} checked={picked} onToggle={onToggle} />}
      <OpenThumb it={it} onOpen={onOpen} label={label} className="size-10" />
      <div className="min-w-0 flex-1" title={`${[label, fmtBytes(it.size)].filter(Boolean).join(" · ")} · ${senderOf(it)} · ${fmtTime(new Date(it.at).toISOString())}`}>
        <p className="truncate text-xs font-medium">{label}</p>
        <p className="truncate text-xs text-muted-foreground">{[fmtBytes(it.size), fmtDay(it.at)].filter(Boolean).join(" · ")}</p>
      </div>
      {!selecting && (
        <span className="flex shrink-0 items-center">
          {onLocate && <Tooltip content="Show in chat" side="bottom"><button type="button" aria-label="Show in chat" onClick={onLocate} className={ACT}><MessageSquareShare aria-hidden className="size-3.5" /></button></Tooltip>}
          {canWrite && <Tooltip content="Delete" side="bottom"><button type="button" aria-label="Delete" onClick={onDelete} disabled={busy} className={cn(ACT, "hover:text-tone-danger-fg")}><Trash2 aria-hidden className="size-3.5" /></button></Tooltip>}
        </span>
      )}
    </li>
  );
}
