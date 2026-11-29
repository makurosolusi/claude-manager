import { useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Field, Modal } from "@/components/managers.dialog.tsx";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { MANAGER_NAME_MAX } from "../../host/host.types.ts";

interface Props {
  open: boolean;
  /** The current owner-given name (undefined = the project folder shows). */
  name: string | undefined;
  /** What shows when there is no name. */
  fallback: string;
  busy: boolean;
  onSave: (name: string | null) => void;
  onClose: () => void;
}

/** The form; mounted only while the dialog is open, so each opening starts from the current name. */
function RenameForm({ name, fallback, busy, onSave, onClose }: Omit<Props, "open">) {
  const [draft, setDraft] = useState(name ?? "");
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        onSave(draft.trim() || null);
      }}
    >
      <Field label="Name" hint={`Leave empty to show the project folder (${fallback}).`}>
        <Input value={draft} maxLength={MANAGER_NAME_MAX} autoFocus onChange={(e) => setDraft(e.target.value)} />
      </Field>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
        <Button type="submit" disabled={busy}>Save name</Button>
      </div>
    </form>
  );
}

/** Small dialog to name a manager; an empty box goes back to the project folder name. */
export const RenameDialog = ({ open, ...rest }: Props) => (
  <Modal open={open} title="Rename manager" onClose={rest.onClose}><RenameForm {...rest} /></Modal>
);

/** "Renamed to X · Undo": restores the exact previous name (or none) and goes away after the usual success delay. */
export function RenamedNotice({ was, now, onUndo, onClose }: { was: string | undefined; now: string | null; onUndo: () => void; onClose: () => void }) {
  return (
    <NoticeBar tone="success" onClose={onClose}>
      {now ? `Renamed to "${now}".` : "Name removed."}{" "}
      <button type="button" className="font-medium underline underline-offset-2 max-sm:min-h-11" aria-label={`Undo rename${was ? ` and go back to ${was}` : ""}`} onClick={onUndo}>Undo</button>
    </NoticeBar>
  );
}
