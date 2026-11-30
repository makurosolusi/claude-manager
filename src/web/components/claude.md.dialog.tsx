import { useEffect, useRef, useState } from "react";
import type { MdEntry } from "../../server/claude.types.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { MdEditor } from "@/components/claude.md.editor.tsx";
import { useDirtyGuard } from "@/lib/use.dirty.guard.ts";

/**
 * Modal viewer/editor for one skill or command file. Editing is offered only for `entry.editable` and a writer; closing
 * with unsaved edits (Close button or Esc) asks first. `onClose` runs once the dialog is really closed.
 */
export function MdDialog({ entry, project, readOnly, onClose }: { entry: MdEntry | null; project: string | undefined; readOnly: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [dirty, setDirty] = useState(false);
  const [asking, setAsking] = useState(false);
  // beforeunload and Back/hash navigation ask first while the dialog holds unsaved edits.
  const { pending, confirmDiscard, keepEditing } = useDirtyGuard(dirty);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (entry && !d.open) d.showModal();
    else if (!entry && d.open) d.close();
  }, [entry]);
  const request = () => (dirty ? setAsking(true) : onClose());
  return (
    <>
      <dialog
        ref={ref} aria-label={entry ? `File ${entry.name}` : "File"} onCancel={(e) => { e.preventDefault(); request(); }}
        className="m-auto max-h-[90vh] w-[min(64rem,calc(100vw-1.5rem))] overflow-auto rounded-lg border border-border bg-card p-3 text-card-foreground shadow-lg backdrop:bg-black/50 sm:p-4"
      >
        {entry && <MdEditor key={entry.id} project={project} id={entry.id} name={entry.name} readOnly={readOnly} allowEdit={entry.editable} viaFile onDirty={setDirty} onClose={request} />}
      </dialog>
      <ConfirmDialog
        open={asking} title="Discard unsaved changes?" body="Your edits haven't been saved and will be lost." confirmLabel="Discard" cancelLabel="Keep editing" destructive
        onConfirm={() => { setAsking(false); setDirty(false); onClose(); }} onCancel={() => setAsking(false)}
      />
      <ConfirmDialog
        open={pending !== null} title="Discard unsaved changes?" body="Your edits haven't been saved and will be lost." confirmLabel="Discard" cancelLabel="Keep editing" destructive
        onConfirm={confirmDiscard} onCancel={keepEditing}
      />
    </>
  );
}
