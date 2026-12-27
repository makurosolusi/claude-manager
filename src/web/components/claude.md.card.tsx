import { useRef, useState } from "react";
import { PenLine } from "lucide-react";
import type { FileView } from "../../server/claude.types.ts";
import { Outline, extractOutline } from "@/components/claude.md.outline.tsx";
import { Preview, headingId } from "@/components/claude.md.preview.tsx";
import { TAP } from "@/components/claude.ui.tsx";
import { Button } from "@/components/ui/button.tsx";
import { UI_ICON } from "@/lib/icon.map.ts";
import { SELECTED_BUTTON } from "@/lib/selected.style.ts";
import { TOO_LARGE_TEXT, diffLines } from "@/lib/line.diff.ts";

/** Shown over a draft kept across a Reload after the file changed on disk. */
export const KEPT_DRAFT_TEXT = "Your edit is kept; it was based on an older version. Check it against the file and save again.";

type Pane = "edit" | "preview" | "diff";
const DIFF_CLASS = { "+": "bg-tone-success-bg text-tone-success-fg", "-": "bg-tone-danger-bg text-tone-danger-fg", " ": "" };
const DIFF_NAME = { "+": "Added", "-": "Removed", " ": "Unchanged" };

function DiffPane({ before, after }: { before: string; after: string }) {
  const rows = diffLines(before, after);
  if (!rows) return <p role="status" className="rounded-md bg-foreground/[0.04] p-3 text-sm text-muted-foreground">{TOO_LARGE_TEXT}</p>;
  if (!rows.some((r) => r.op !== " ")) return <p role="status" className="rounded-md bg-foreground/[0.04] p-3 text-sm text-muted-foreground">No changes yet.</p>;
  return (
    <pre aria-label="Changes" className="max-h-[32rem] min-h-64 overflow-auto rounded-md bg-foreground/[0.04] p-2 font-mono text-xs">
      {rows.map((r, i) => <div key={i} className={`whitespace-pre-wrap break-words ${DIFF_CLASS[r.op]}`}><span aria-hidden>{r.op} </span><span className="sr-only">{DIFF_NAME[r.op]}: </span>{r.text}</div>)}
    </pre>
  );
}

/**
 * Edit | Preview | Diff for one file plus its outline. Controlled by `text`; without `canEdit` (read-only viewer or a file
 * the server did not mark editable) it is a read-only source view with no Save or Discard.
 */
export function MdCard({ file, text, canEdit, busy, kept, onText, onSave, onDiscard }: {
  file: FileView; text: string; canEdit: boolean; busy: boolean; kept: boolean; onText: (t: string) => void; onSave: () => void; onDiscard: () => void;
}) {
  const [pane, setPane] = useState<Pane>("edit");
  const area = useRef<HTMLTextAreaElement>(null);
  const dirty = canEdit && text !== file.text;
  const panes: [Pane, string][] = [["edit", canEdit ? "Edit" : "Source"], ["preview", "Preview"], ...(canEdit ? [["diff", "Diff"] as [Pane, string]] : [])];
  const pick = (line: number) => {
    const a = area.current;
    if (pane === "preview") document.getElementById(headingId(line))?.scrollIntoView({ block: "start" });
    else if (pane === "edit" && a) {
      const at = text.split("\n").slice(0, line).join("\n").length + (line ? 1 : 0);
      a.focus();
      a.setSelectionRange(at, at);
      a.scrollTop = (line / text.split("\n").length) * a.scrollHeight;
    }
  };
  return (
    <div className="grid gap-4 min-[1280px]:grid-cols-[minmax(0,1fr)_14rem]">
      <div className="flex min-w-0 flex-col gap-2 rounded-lg bg-card p-3">
        {file.reason && <p role="note" className="flex items-center gap-1 text-xs text-muted-foreground"><UI_ICON.lock aria-hidden className="size-3.5 shrink-0" />{file.reason}</p>}
        <div className="flex flex-wrap items-center gap-2">
          <div role="group" aria-label="View" className="flex gap-1">
            {panes.map(([k, label]) => <Button key={k} size="xs" variant="outline" aria-pressed={pane === k} onClick={() => setPane(k)} className={pane === k ? `${TAP} ${SELECTED_BUTTON}` : TAP}>{label}</Button>)}
          </div>
          {dirty && <span className="flex items-center gap-1 text-xs text-tone-warning-fg"><PenLine aria-hidden className="size-3 shrink-0" />Unsaved changes</span>}
        </div>
        {kept && canEdit && <p role="status" className="text-xs text-tone-warning-fg">{KEPT_DRAFT_TEXT}</p>}
        {pane === "edit" && (
          <textarea
            ref={area} aria-label="File text" value={text} readOnly={!canEdit} spellCheck={false} disabled={busy} onChange={(e) => onText(e.target.value)}
            className="min-h-64 w-full rounded-md border border-input bg-background p-2 font-mono text-xs outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
          />
        )}
        {pane === "preview" && <Preview text={text} />}
        {pane === "diff" && <DiffPane before={file.text} after={text} />}
        {canEdit && (
          <div className="flex gap-2">
            <Button size="sm" disabled={busy || !dirty} busy={busy && "write"} onClick={onSave} className={TAP}>{busy ? "Saving…" : "Save file"}</Button>
            <Button size="sm" variant="outline" disabled={busy || !dirty} onClick={onDiscard} className={TAP}>Discard</Button>
          </div>
        )}
      </div>
      <aside className="hidden min-[1280px]:block"><Outline items={extractOutline(text)} onPick={pick} /></aside>
    </div>
  );
}
