import { useId, useState } from "react";
import { NotebookPen } from "lucide-react";
import { quietLine } from "@/lib/chat.system.ts";

/** In place of a note only for the manager: one muted line saying why work started; a click shows the note as it was sent. */
export function QuietNote({ notes }: { notes: readonly string[] }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col items-center gap-1 text-xs text-muted-foreground">
      <button type="button" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(!open)}
        className="min-h-6 max-w-full rounded-sm px-2 text-center break-words outline-hidden hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:min-h-11">
        <NotebookPen aria-hidden className="mr-1.5 inline size-3.5 align-text-bottom" />{quietLine(notes)}
      </button>
      {open && <div id={id} className="max-h-72 w-full overflow-auto rounded-md bg-muted/50 px-3 py-2 text-left whitespace-pre-wrap [overflow-wrap:anywhere]">{notes.join("\n\n")}</div>}
    </div>
  );
}
