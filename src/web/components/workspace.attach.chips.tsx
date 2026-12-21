import { useState } from "react";
import { CircleAlert, File as FileIcon, Image as ImageIcon, X } from "lucide-react";
import { Lightbox } from "@/components/chat.lightbox.tsx";
import { isGenericName, type Attachment } from "@/lib/workspace.attach.ts";

/** What names a chip: its file name, or null when an image has a generic paste name (the chip then shows no name). */
export const chipName = (a: Pick<Attachment, "name" | "image">): string | null => (a.image && isGenericName(a.name) ? null : a.name);

/** One attachment: preview (opens full size), name, upload progress or error, and Remove (a 44 px target on phones). `n` is its place among the images. */
function Chip({ a, n, onRemove }: { a: Attachment; n: number; onRemove: (key: string) => void }) {
  const [open, setOpen] = useState(false);
  const shown = chipName(a);
  const label = shown ?? `image ${n}`;
  const Icon = a.status === "error" ? CircleAlert : a.image ? ImageIcon : FileIcon;
  const preview = a.preview && a.status !== "error" ? a.preview : null;
  const noPreview = a.image && a.status === "done" && !preview; // restored without its picture: say so rather than show a bare icon
  return (
    <li className="flex max-w-full min-w-0 items-center gap-1.5 rounded-lg border bg-background p-1 pl-1.5 text-xs" data-status={a.status}>
      {preview
        ? <button type="button" aria-label={`Open ${label}`} onClick={() => setOpen(true)} className="size-20 shrink-0 overflow-hidden rounded-md outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"><img src={preview} alt="" draggable={false} className="size-full object-cover" /></button>
        : <Icon aria-hidden className={a.status === "error" ? "size-4 shrink-0 text-destructive" : "size-4 shrink-0 text-muted-foreground"} />}
      {(shown || noPreview || a.status === "uploading" || a.status === "error") && (
        <span className="flex min-w-0 flex-col">
          {shown && <span className="max-w-40 truncate font-medium">{shown}</span>}
          {noPreview && <span className="max-w-40 truncate text-muted-foreground">{shown ? "Preview not available" : `Image ${n} (preview not available)`}</span>}
          {a.status === "uploading" && <span role="progressbar" aria-label={`Uploading ${label}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={a.progress} className="mt-0.5 h-1 w-24 overflow-hidden rounded-full bg-muted"><span className="block h-full bg-primary" style={{ width: `${a.progress}%` }} /></span>}
          {a.status === "error" && <span role="alert" className="max-w-40 truncate text-destructive">{a.error}</span>}
        </span>
      )}
      <button type="button" aria-label={`Remove ${label}`} onClick={() => onRemove(a.key)} className="inline-flex size-7 items-center justify-center self-start rounded-md outline-hidden hover:bg-accent focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:size-11">
        <X aria-hidden className="size-3.5" />
      </button>
      {open && preview && <Lightbox images={[{ key: a.key, mime: "image/*", label, src: preview }]} start={0} onClose={() => setOpen(false)} />}
    </li>
  );
}

/** The files on the message being written. */
export function AttachmentChips({ items, onRemove }: { items: readonly Attachment[]; onRemove: (key: string) => void }) {
  if (items.length === 0) return null;
  let images = 0;
  return <ul aria-label="Attachments" className="flex flex-wrap gap-1.5 px-3 pt-3">{items.map((a) => <Chip key={a.key} a={a} n={a.image ? ++images : 0} onRemove={onRemove} />)}</ul>;
}
