import { useState } from "react";
import { Trash2, TriangleAlert } from "lucide-react";
import type { DivisionView } from "../../server/divisions.types.ts";
import { Counter, CONTROL, describe, Field } from "@/components/agent.form.fields.tsx";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { DivisionLook } from "@/components/division.look.tsx";
import { Panel } from "@/components/panel.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { holdNotice } from "@/lib/agent.write.ts";
import { deleteDivision, editDivision, type DivisionWrite } from "@/lib/divisions.client.ts";
import { iconKeyOf, isSecurity, SCOPE_WARNING } from "@/lib/divisions.view.ts";

const NAME_MAX = 60;
const PURPOSE_MAX = 200;
const PURPOSE_COUNT_FROM = 160;
const SCOPE_MAX = 1000;

interface Props {
  division: DivisionView;
  busy: boolean;
  onWrite: DivisionWrite;
}

/** Name, purpose, look and (security divisions) the approved scope, saved together with "Save changes". */
export function DivisionSettings({ division: d, busy, onWrite }: Props) {
  const security = isSecurity(d);
  const [v, setV] = useState({ name: d.name, purpose: d.purpose, icon: iconKeyOf(d), color: d.color ?? "slate", scope: d.scope });
  const save = () => void onWrite(
    (etag) => editDivision(d.id, { name: v.name.trim(), purpose: v.purpose.trim(), icon: v.icon, color: v.color, ...(security ? { scope: v.scope.trim() } : {}) }, etag),
    () => ({ tone: "success", text: `Saved ${v.name.trim()}.` }),
  );
  return (
    <Panel title="Settings">
      <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); save(); }}>
        <Field id="ds-name" label="Name" hint="Shown here and when you start a manager.">
          <Input id="ds-name" required maxLength={NAME_MAX} aria-describedby={describe("ds-name")} value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />
        </Field>
        <Field id="ds-purpose" label="Purpose" counter={v.purpose.length > PURPOSE_COUNT_FROM ? <Counter n={v.purpose.length} max={PURPOSE_MAX} /> : undefined}>
          <textarea id="ds-purpose" rows={2} maxLength={PURPOSE_MAX} className={CONTROL} value={v.purpose} onChange={(e) => setV({ ...v, purpose: e.target.value })} />
        </Field>
        <DivisionLook name={v.name} icon={v.icon} color={v.color} template={d.template} onChange={(look) => setV({ ...v, ...look })} />
        {security && (
          <Field id="ds-scope" label="Approved scope">
            <textarea id="ds-scope" rows={4} maxLength={SCOPE_MAX} className={CONTROL} placeholder="Targets, time window, allowed techniques" value={v.scope} onChange={(e) => setV({ ...v, scope: e.target.value })} />
            <p role="note" className="flex items-start gap-1.5 rounded-md border border-tone-warning-border bg-tone-warning-bg p-2 text-xs text-tone-warning-fg"><TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />{SCOPE_WARNING}</p>
          </Field>
        )}
        <Button type="submit" className="self-start" disabled={busy || !v.name.trim()}>Save changes</Button>
      </form>
    </Panel>
  );
}

/** Delete with a confirm; on success the list page shows "<name> deleted.". */
export function DivisionDanger({ division: d, busy, onWrite }: Props) {
  const [confirming, setConfirming] = useState(false);
  const remove = async () => {
    const ok = await onWrite((etag) => deleteDivision(d.id, etag), () => ({ tone: "success", text: `${d.name} deleted.` }));
    setConfirming(false);
    if (ok) {
      holdNotice({ tone: "success", text: `${d.name} deleted.` }, "/divisions");
      location.hash = "#/divisions";
    }
  };
  return (
    <Panel title="Danger zone" className="border-tone-danger-border">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">Delete this division and its manager.</p>
        <Button variant="outline" className="text-tone-danger-fg" disabled={busy} onClick={() => setConfirming(true)}><Trash2 aria-hidden />Delete division</Button>
      </div>
      <ConfirmDialog
        open={confirming} destructive busy={busy} title={`Delete ${d.name}?`} confirmLabel="Delete division"
        body={`Removes ${d.name} and its manager. Your agents stay in your team.`}
        onCancel={() => setConfirming(false)} onConfirm={() => void remove()}
      />
    </Panel>
  );
}
