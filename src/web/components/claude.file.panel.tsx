import { useState } from "react";
import type { FileView } from "../../server/claude.types.ts";
import { Async, ClaudeNotice, TAP } from "@/components/claude.ui.tsx";
import { Button } from "@/components/ui/button.tsx";
import { saveFile, saveMemory, useClaude, useClaudeWrite } from "@/lib/claude.api.ts";
import { UI_ICON } from "@/lib/icon.map.ts";

/** Shown over a draft kept across a Reload after the file changed on disk. */
export const KEPT_DRAFT_TEXT = "Your edit is kept; it was based on an older version. Check it against the file and save again.";

/**
 * Plain-text view of one file; a textarea plus Save replaces it only when the server said `editable` and the viewer may
 * write. `draft` seeds the textarea (a kept edit) and `onDraft` reports every change; `kept` shows KEPT_DRAFT_TEXT.
 */
export function FileBody({ file, canEdit, busy, draft: seed, kept = false, onDraft, onSave }: {
  file: FileView; canEdit: boolean; busy: boolean; draft?: string; kept?: boolean; onDraft?: (text: string) => void; onSave: (text: string) => void;
}) {
  const [draft, setDraft] = useState(seed ?? file.text);
  const editing = canEdit && file.editable;
  return (
    <div className="flex flex-col gap-2">
      {file.reason && <p role="note" className="flex items-center gap-1 text-xs text-muted-foreground"><UI_ICON.lock aria-hidden className="size-3.5 shrink-0" />{file.reason}</p>}
      {editing ? (
        <>
          {kept && <p role="status" className="text-xs text-tone-warning-fg">{KEPT_DRAFT_TEXT}</p>}
          <textarea
            aria-label="File text" value={draft} spellCheck={false} disabled={busy} onChange={(e) => { setDraft(e.target.value); onDraft?.(e.target.value); }}
            className="min-h-64 w-full rounded-md border border-input bg-background p-2 font-mono text-xs outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
          />
          <Button size="sm" disabled={busy || draft === file.text} onClick={() => onSave(draft)} className={TAP}>{busy ? "Saving…" : "Save file"}</Button>
        </>
      ) : (
        <pre className="max-h-[32rem] overflow-auto rounded-sm bg-muted p-2 text-xs break-words whitespace-pre-wrap">{file.text}</pre>
      )}
    </div>
  );
}

/**
 * Side panel for one listed file (`id` from a list route). Fetches `/file` when opened; saves with the etag it loaded.
 * The draft lives here, so a 412 Reload (new etag, FileBody remounts) keeps the edit for a re-save. `viaFile` saves a
 * skill, command or rule through PUT /file; otherwise a CLAUDE.md through PUT /memory.
 */
export function FilePanel({ project, id, name, readOnly, allowEdit = false, viaFile = false, onClose }: {
  project: string | undefined; id: string; name: string; readOnly: boolean; allowEdit?: boolean; viaFile?: boolean; onClose: () => void;
}) {
  const save = viaFile ? saveFile : saveMemory;
  const [tick, setTick] = useState(0);
  const reload = () => setTick((t) => t + 1);
  const [kept, setKept] = useState<{ text: string; base: string } | null>(null);
  const state = useClaude<FileView>("/file", project, tick, { id });
  const w = useClaudeWrite(reload);
  return (
    <aside aria-label={`File ${name}`} className="flex min-w-0 flex-col gap-2 rounded-lg border bg-card p-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="min-w-0 truncate text-sm font-medium">{name}</h3>
        <Button size="xs" variant="outline" onClick={onClose} className={TAP}>Close</Button>
      </div>
      <ClaudeNotice notice={w.notice} onClose={w.clear} onReload={reload} />
      <Async state={state} what="the file" reload={reload}>
        {(file) => (
          <FileBody
            key={file.etag} file={file} canEdit={allowEdit && !readOnly} busy={w.pending !== null}
            draft={kept?.text} kept={kept !== null && kept.base !== file.etag}
            onDraft={(text) => setKept((k) => ({ text, base: k?.base ?? file.etag }))}
            onSave={(text) => void w.run("save", async () => { await save(project, id, text, file.etag); setKept(null); return "Saved."; })}
          />
        )}
      </Async>
    </aside>
  );
}
