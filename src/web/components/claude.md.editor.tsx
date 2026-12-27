import { useEffect, useState } from "react";
import { FileText } from "lucide-react";
import type { FileView } from "../../server/claude.types.ts";
import { MdCard } from "@/components/claude.md.card.tsx";
import { Async, ClaudeNotice, TAP } from "@/components/claude.ui.tsx";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { Button } from "@/components/ui/button.tsx";
import { saveFile, saveMemory, undoSave, useClaude, useClaudeWrite } from "@/lib/claude.api.ts";

/**
 * Editor for one CLAUDE.md or rule file: fetches `/file`, saves with the etag it loaded, and offers "Saved · Undo".
 * The draft lives here (null = untouched), so a 412 Reload keeps the edit for a re-save. `onDirty` reports unsaved edits to the page guard.
 */
export function MdEditor({ project, id, name, readOnly, allowEdit, viaFile, onDirty, onClose }: {
  project: string | undefined; id: string; name: string; readOnly: boolean; allowEdit: boolean; viaFile: boolean; onDirty: (dirty: boolean) => void; onClose: () => void;
}) {
  const save = viaFile ? saveFile : saveMemory;
  const [tick, setTick] = useState(0);
  const reload = () => setTick((t) => t + 1);
  const [draft, setDraft] = useState<{ text: string; base: string } | null>(null);
  const [undo, setUndo] = useState<{ previous: string; saved: FileView } | null>(null);
  const state = useClaude<FileView>("/file", project, tick, { id });
  const w = useClaudeWrite(reload);
  const file = state.data;
  const dirty = !!file && draft !== null && draft.text !== file.text;
  useEffect(() => { onDirty(dirty); }, [dirty, onDirty]);
  useEffect(() => () => onDirty(false), [onDirty]);
  const doSave = (f: FileView) => void w.run("save", async () => {
    const saved = await save(project, id, draft!.text, f.etag);
    setDraft(null);
    setUndo({ previous: f.text, saved });
  });
  const doUndo = () => void w.run("undo", async () => {
    await undoSave(save, project, id, undo!.previous, undo!.saved);
    setUndo(null);
    return "Undone.";
  });
  return (
    <section aria-label={`File ${name}`} className="flex min-w-0 flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex min-w-0 items-center gap-1.5 text-sm font-medium"><FileText aria-hidden className="size-4 shrink-0 text-muted-foreground" /><span className="min-w-0 truncate">{name}</span></h3>
        <Button size="xs" variant="outline" onClick={onClose} className={TAP}>Close</Button>
      </div>
      {undo && !w.notice && (
        <NoticeBar tone="success" onClose={() => setUndo(null)}>
          <span className="flex flex-wrap items-center gap-2">Saved · <Button size="xs" variant="outline" disabled={w.pending !== null} onClick={doUndo} className={TAP}>Undo</Button></span>
        </NoticeBar>
      )}
      <ClaudeNotice notice={w.notice} onClose={w.clear} onReload={reload} />
      <Async state={state} what="the file" reload={reload}>
        {(f) => (
          <MdCard
            file={f} text={draft?.text ?? f.text} canEdit={allowEdit && !readOnly && f.editable} busy={w.pending !== null} kept={draft !== null && draft.base !== f.etag}
            onText={(text) => { setUndo(null); setDraft((d) => ({ text, base: d?.base ?? f.etag })); }} onSave={() => doSave(f)} onDiscard={() => setDraft(null)}
          />
        )}
      </Async>
    </section>
  );
}
