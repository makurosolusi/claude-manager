import { CircleAlert, File as FileIcon, Image as ImageIcon, X } from "lucide-react";
import type { Attachment } from "@/lib/workspace.attach.ts";

/** One attachment: name, upload progress or error, and Remove (a 44 px target on phones). */
function Chip({ a, onRemove }: { a: Attachment; onRemove: (key: string) => void }) {
  const Icon = a.status === "error" ? CircleAlert : a.image ? ImageIcon : FileIcon;
  return (
    <li className="flex max-w-full min-w-0 items-center gap-1.5 rounded-lg border bg-background py-1 pr-1 pl-2 text-xs" data-status={a.status}>
      {a.preview && a.status !== "error"
        ? <img src={a.preview} alt={`Preview of ${a.name}`} className="size-10 shrink-0 rounded-md object-cover" />
        : <Icon aria-hidden className={a.status === "error" ? "size-4 shrink-0 text-destructive" : "size-4 shrink-0 text-muted-foreground"} />}
      <span className="flex min-w-0 flex-col">
        <span className="max-w-40 truncate font-medium">{a.name}</span>
        {a.status === "uploading" && <span role="progressbar" aria-label={`Uploading ${a.name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={a.progress} className="mt-0.5 h-1 w-24 overflow-hidden rounded-full bg-muted"><span className="block h-full bg-primary" style={{ width: `${a.progress}%` }} /></span>}
        {a.status === "error" && <span role="alert" className="max-w-40 truncate text-destructive">{a.error}</span>}
      </span>
      <button type="button" aria-label={`Remove ${a.name}`} onClick={() => onRemove(a.key)} className="inline-flex size-7 items-center justify-center rounded-md outline-hidden hover:bg-accent focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:size-11">
        <X aria-hidden className="size-3.5" />
      </button>
    </li>
  );
}

/** The files on the message being written. */
export function AttachmentChips({ items, onRemove }: { items: readonly Attachment[]; onRemove: (key: string) => void }) {
  if (items.length === 0) return null;
  return <ul aria-label="Attachments" className="flex flex-wrap gap-1.5 px-3 pt-3">{items.map((a) => <Chip key={a.key} a={a} onRemove={onRemove} />)}</ul>;
}
