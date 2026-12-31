import { useState } from "react";
import { OctagonX, Settings, Shield, Smile, Trash2, TriangleAlert } from "lucide-react";
import type { DivisionView } from "../../server/divisions.types.ts";
import { Counter, CONTROL, describe, Field } from "@/components/agent.form.fields.tsx";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { DivisionLook } from "@/components/division.look.tsx";
import { Panel } from "@/components/panel.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { editDivision, type DivisionWrite } from "@/lib/divisions.client.ts";
import { nameError } from "@/lib/divisions.text.ts";
import { draftDirty, draftOf, isSecurity, type DivisionDraft } from "@/lib/divisions.view.ts";
import { DIV_SAY } from "@/lib/divisions.words.ts";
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
      () => ({ tone: "success", text: DIV_SAY().saved(v.name.trim()) }),
    );
  };
  const discard = () => { setV(draftOf(d)); setTouched(false); };
  const say = DIV_SAY();
  return (
    <form className="flex min-w-0 flex-col gap-4" onSubmit={(e) => { e.preventDefault(); save(); }}>
      <Panel icon={Settings} title={say.general}>
        <Field id="ds-name" label={say.name} hint={say.nameHint}error={touched || v.name !== d.name ? error ?? undefined : undefined}>
          <Input id="ds-name" required maxLength={NAME_MAX} aria-invalid={!!error} aria-describedby={describe("ds-name")} value={v.name} onChange={(e) => set({ name: e.target.value })} onBlur={() => setTouched(true)} />
        </Field>
        <Field id="ds-purpose" label={say.purpose} hint={say.purposeHint}counter={v.purpose.length > PURPOSE_COUNT_FROM ? <Counter n={v.purpose.length} max={PURPOSE_MAX} /> : undefined}>
          <textarea id="ds-purpose" rows={2} maxLength={PURPOSE_MAX} className={CONTROL} aria-describedby={describe("ds-purpose")} value={v.purpose} onChange={(e) => set({ purpose: e.target.value })} />
        </Field>
      </Panel>
      <Panel icon={Smile} title={say.look}>
        <DivisionLook name={v.name} icon={v.icon} color={v.color} template={d.template} onChange={set} />
      </Panel>
      {security && (
        <Panel icon={Shield} title={say.scope}>
          <p role="note" className="flex items-start gap-1.5 rounded-md bg-tone-warning-bg p-2 text-xs text-tone-warning-fg"><TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />{say.scopeWarning}</p>
          <Field id="ds-scope" label={say.scope}counter={<Counter n={v.scope.length} max={SCOPE_MAX} />}>
            <textarea id="ds-scope" rows={4} maxLength={SCOPE_MAX} className={CONTROL} placeholder={say.scopePlaceholder}value={v.scope} onChange={(e) => set({ scope: e.target.value })} />
          </Field>
        </Panel>
      )}
      <Panel icon={OctagonX} title={say.danger}className="border-tone-danger-border">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-muted-foreground">{say.dangerLine}</p>
          <Button type="button" variant="outline" className="text-tone-danger-fg max-sm:min-h-11" disabled={busy} onClick={onDelete}><Trash2 aria-hidden />{say.deleteDivision}</Button>
        </div>
      </Panel>
      {dirty && (
        <div role="region" aria-label={say.unsaved} className="sticky bottom-[calc(0.75rem+var(--status-bar))] z-20 flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-popover px-4 py-2.5 shadow-md">
          <span className="text-sm font-medium">{say.unsavedLine}</span>
          <div className="flex gap-2">
            <Button type="button" variant="ghost" className="max-sm:min-h-11" disabled={busy} onClick={discard}>{say.discard}</Button>
            <Button type="submit" className="max-sm:min-h-11" busy={busy && "write"} disabled={busy || !!error}>{busy ? say.saving : say.save}</Button>
          </div>
        </div>
      )}
      <ConfirmDialog
        open={guard.pending !== null} destructive title={say.discardTitle} confirmLabel={say.discard} cancelLabel={say.keepEditing}
        body={say.notSaved(d.name)} onCancel={guard.keepEditing} onConfirm={guard.confirmDiscard}
      />
    </form>
  );
}
