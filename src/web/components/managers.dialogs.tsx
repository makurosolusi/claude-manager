import { useState } from "react";
import { MANAGER_NAME_MAX } from "../../host/host.types.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { Field, Modal } from "@/components/managers.dialog.tsx";
import { Toast } from "@/components/toaster.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { FORGET_BODY, FORGET_LABEL, FORGET_TITLE, STOP_LABEL, STOP_TITLE, stopBody } from "@/lib/managers.actions.ts";
import type { RowCtl, RowNotice } from "@/lib/managers.row.use.ts";
import { MODE_SWITCH_BODY, switchLabel } from "@/lib/managers.term.ts";

export type AskKind = "stop" | "forget" | "mode" | "rename";
export interface Asking { kind: AskKind; m: ManagerRow; workers: number }
/** Opens one of the row dialogs; the list view holds the single open dialog. */
export type Ask = (kind: AskKind, m: ManagerRow, workers?: number) => void;

function RenameForm({ m, onSave, onClose }: { m: ManagerRow; onSave: (name: string | null) => void; onClose: () => void }) {
  const [name, setName] = useState(m.name ?? "");
  const trimmed = name.trim();
  const save = (v: string | null) => { onSave(v); onClose(); };
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (trimmed) save(trimmed); }} className="flex flex-col gap-4">
      <Field label="Name" hint={`1 to ${MANAGER_NAME_MAX} characters. Shown in place of the project folder.`}>
        <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={MANAGER_NAME_MAX} autoFocus required />
      </Field>
      <div className="flex flex-wrap justify-end gap-2">
        {m.name && <Button type="button" variant="ghost" onClick={() => save(null)}>Use project name</Button>}
        <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
        <Button type="submit" disabled={!trimmed}>Save name</Button>
      </div>
    </form>
  );
}

/** The one open row dialog: rename, forget, stop-while-working or the mode switch. Every confirm names what it does in its button. */
export function RowDialogs({ asking, ctl, onClose }: { asking: Asking | null; ctl: RowCtl; onClose: () => void }) {
  const { kind, m, workers } = asking ?? { kind: null, m: null, workers: 0 };
  const done = (fn: (m: ManagerRow) => void) => () => { onClose(); if (m) fn(m); };
  return (
    <>
      <Modal open={kind === "rename"} title="Rename manager" onClose={onClose}>
        {m && <RenameForm m={m} onSave={(n) => ctl.rename(m, n)} onClose={onClose} />}
      </Modal>
      <ConfirmDialog open={kind === "forget"} title={FORGET_TITLE} body={FORGET_BODY} confirmLabel={FORGET_LABEL} destructive onConfirm={done(ctl.forget)} onCancel={onClose} />
      <ConfirmDialog open={kind === "stop"} title={STOP_TITLE} body={stopBody(workers)} confirmLabel={STOP_LABEL} destructive onConfirm={done(ctl.stop)} onCancel={onClose} />
      <ConfirmDialog open={kind === "mode"} title={`${m ? switchLabel(m.mode) : "Switch mode"}?`} body={MODE_SWITCH_BODY} confirmLabel={m ? switchLabel(m.mode) : "Switch mode"} onConfirm={done(ctl.mode)} onCancel={onClose} />
    </>
  );
}

/** "Done · Undo" or "Stopped · Resume": the result of the last row action, as a toast in the shared stack. */
export function RowNoticeBar({ notice: n, onClose }: { notice: RowNotice; onClose: () => void }) {
  return (
    <Toast tone={n.tone} onClose={onClose}>
      {n.text}
      {n.action && <> · <button type="button" onClick={() => { onClose(); n.action!.run(); }} className="font-medium underline underline-offset-2 outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:min-h-11">{n.action.label}</button></>}
    </Toast>
  );
}
