import { useState } from "react";
import { MANAGER_NAME_MAX } from "../../host/host.types.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { Field, Modal } from "@/components/managers.dialog.tsx";
import { DIALOG_SAY } from "@/components/managers.row.words.ts";
import { Toast } from "@/components/toaster.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { confirmWords, stopBody } from "@/lib/managers.actions.ts";
import type { RowCtl, RowNotice } from "@/lib/managers.row.use.ts";

export type AskKind = "stop" | "forget" | "rename";
export interface Asking { kind: AskKind; m: ManagerRow; workers: number }
/** Opens one of the row dialogs; the list view holds the single open dialog. */
export type Ask = (kind: AskKind, m: ManagerRow, workers?: number) => void;

function RenameForm({ m, onSave, onClose }: { m: ManagerRow; onSave: (name: string | null) => void; onClose: () => void }) {
  const [name, setName] = useState(m.name ?? "");
  const trimmed = name.trim();
  const save = (v: string | null) => { onSave(v); onClose(); };
  const t = DIALOG_SAY();
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (trimmed) save(trimmed); }} className="flex flex-col gap-4">
      <Field label={t.name} hint={t.nameHint(MANAGER_NAME_MAX)}>
        <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={MANAGER_NAME_MAX} autoFocus required />
      </Field>
      <div className="flex flex-wrap justify-end gap-2">
        {m.name && <Button type="button" variant="ghost" onClick={() => save(null)}>{t.useProject}</Button>}
        <Button type="button" variant="outline" onClick={onClose}>{t.cancel}</Button>
        <Button type="submit" disabled={!trimmed}>{t.save}</Button>
      </div>
    </form>
  );
}

/** The one open row dialog: rename, forget or stop-while-working. Every confirm names what it does in its button. */
export function RowDialogs({ asking, ctl, onClose }: { asking: Asking | null; ctl: RowCtl; onClose: () => void }) {
  const { kind, m, workers } = asking ?? { kind: null, m: null, workers: 0 };
  const done = (fn: (m: ManagerRow) => void) => () => { onClose(); if (m) fn(m); };
  const t = confirmWords();
  return (
    <>
      <Modal open={kind === "rename"} title={DIALOG_SAY().rename} onClose={onClose}>
        {m && <RenameForm m={m} onSave={(n) => ctl.rename(m, n)} onClose={onClose} />}
      </Modal>
      <ConfirmDialog open={kind === "forget"} title={t.forgetTitle} body={t.forgetBody} confirmLabel={t.forgetLabel} destructive onConfirm={done(ctl.forget)} onCancel={onClose} />
      <ConfirmDialog open={kind === "stop"} title={t.stopTitle} body={stopBody(workers)} confirmLabel={t.stopLabel} destructive onConfirm={done(ctl.stop)} onCancel={onClose} />
    </>
  );
}

/** "Done · Undo" or "Stopped · Resume": the result of the last row action, as a toast in the shared stack. */
export function RowNoticeBar({ notice: n, onClose }: { notice: RowNotice; onClose: () => void }) {
  return (
    <Toast tone={n.tone} onClose={onClose}>
      {n.text}
      {/* Not the toast's `action`: closed before it runs, so a notice the action sets is kept. */}
      {n.action && <div className="mt-2 flex flex-wrap gap-2"><Button type="button" size="xs" variant="outline" onClick={() => { onClose(); n.action!.run(); }}>{n.action.label}</Button></div>}
    </Toast>
  );
}
