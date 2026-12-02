import { useState } from "react";
import { Trash2, TriangleAlert } from "lucide-react";
import type { DivisionView } from "../../server/divisions.types.ts";
import { Counter, CONTROL, describe, Field } from "@/components/agent.form.fields.tsx";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { DivisionLook } from "@/components/division.look.tsx";
import { Panel } from "@/components/panel.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { editDivision, type DivisionWrite } from "@/lib/divisions.client.ts";
import { draftDirty, draftOf, isSecurity, nameError, SCOPE_WARNING, type DivisionDraft } from "@/lib/divisions.view.ts";
import { useDirtyGuard } from "@/lib/use.dirty.guard.ts";

const NAME_MAX = 60;
const PURPOSE_MAX = 200;
const PURPOSE_COUNT_FROM = 160;
const SCOPE_MAX = 1000;

interface Props {
  division: DivisionView;
  /** Names of the other divisions (Default included), for the duplicate-name check. */
  otherNames: readonly string[];
  busy: boolean;
  onWrite: DivisionWrite;
  /** Opens the typed-name delete dialog. */
  onDelete: () => void;
}

/** Settings tab: General, Look and (security divisions) Approved scope cards; an unsaved-changes bar saves or discards, and leaving with edits asks first. */
export function DivisionSettings({ division: d, otherNames, busy, onWrite, onDelete }: Props) {
  const security = isSecurity(d);
  const [v, setV] = useState<DivisionDraft>(() => draftOf(d));
  const [touched, setTouched] = useState(false);
  const dirty = draftDirty(v, d);
  const guard = useDirtyGuard(dirty);
  const error = nameError(v.name, otherNames);
  const set = (patch: Partial<DivisionDraft>) => setV((x) => ({ ...x, ...patch }));
  const save = () => {
    setTouched(true);
    if (error) return;
    void onWrite(
      (etag) => editDivision(d.id, { name: v.name.trim(), purpose: v.purpose.trim(), icon: v.icon, color: v.color, ...(security ? { scope: v.scope.trim() } : {}) }, etag),
      () => ({ tone: "success", text: `Saved ${v.name.trim()}.` }),
    );
  };
  const discard = () => { setV(draftOf(d)); setTouched(false); };
  return (
    <form className="flex min-w-0 flex-col gap-4" onSubmit={(e) => { e.preventDefault(); save(); }}>
      <Panel title="General">
        <Field id="ds-name" label="Name" hint="Shown here and when you start a manager." error={touched || v.name !== d.name ? error ?? undefined : undefined}>
          <Input id="ds-name" required maxLength={NAME_MAX} aria-invalid={!!error} aria-describedby={describe("ds-name")} value={v.name} onChange={(e) => set({ name: e.target.value })} onBlur={() => setTouched(true)} />
        </Field>
        <Field id="ds-purpose" label="Purpose" hint="One line on what this team is for. The manager reads it." counter={v.purpose.length > PURPOSE_COUNT_FROM ? <Counter n={v.purpose.length} max={PURPOSE_MAX} /> : undefined}>
          <textarea id="ds-purpose" rows={2} maxLength={PURPOSE_MAX} className={CONTROL} aria-describedby={describe("ds-purpose")} value={v.purpose} onChange={(e) => set({ purpose: e.target.value })} />
        </Field>
      </Panel>
      <Panel title="Look">
        <DivisionLook name={v.name} icon={v.icon} color={v.color} template={d.template} onChange={set} />
      </Panel>
      {security && (
        <Panel title="Approved scope">
          <p role="note" className="flex items-start gap-1.5 rounded-md border border-tone-warning-border bg-tone-warning-bg p-2 text-xs text-tone-warning-fg"><TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />{SCOPE_WARNING}</p>
          <Field id="ds-scope" label="Approved scope" counter={<Counter n={v.scope.length} max={SCOPE_MAX} />}>
            <textarea id="ds-scope" rows={4} maxLength={SCOPE_MAX} className={CONTROL} placeholder="Targets, time window, allowed techniques" value={v.scope} onChange={(e) => set({ scope: e.target.value })} />
          </Field>
        </Panel>
      )}
      <Panel title="Danger zone" className="border-tone-danger-border">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-muted-foreground">Delete this division and its manager. Your agents stay in your pool.</p>
          <Button type="button" variant="outline" className="text-tone-danger-fg max-sm:min-h-11" disabled={busy} onClick={onDelete}><Trash2 aria-hidden />Delete division</Button>
        </div>
      </Panel>
      {dirty && (
        <div role="region" aria-label="Unsaved changes" className="sticky bottom-3 z-20 flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-popover px-4 py-2.5 shadow-md">
          <span className="text-sm font-medium">You have unsaved changes</span>
          <div className="flex gap-2">
            <Button type="button" variant="ghost" className="max-sm:min-h-11" disabled={busy} onClick={discard}>Discard</Button>
            <Button type="submit" className="max-sm:min-h-11" disabled={busy || !!error}>{busy ? "Saving…" : "Save changes"}</Button>
          </div>
        </div>
      )}
      <ConfirmDialog
        open={guard.pending !== null} destructive title="Discard unsaved changes?" confirmLabel="Discard" cancelLabel="Keep editing"
        body={`Your edits to ${d.name} are not saved.`} onCancel={guard.keepEditing} onConfirm={guard.confirmDiscard}
      />
    </form>
  );
}
