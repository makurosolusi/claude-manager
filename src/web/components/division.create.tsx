import { useState } from "react";
import { TriangleAlert } from "lucide-react";
import type { DivisionCreateBody, DivisionsResponse } from "../../server/divisions.types.ts";
import { Counter, CONTROL, describe, Field } from "@/components/agent.form.fields.tsx";
import { DivisionAssignPicker } from "@/components/division.assign.picker.tsx";
import { BLANK, TemplateChoice } from "@/components/division.create.templates.tsx";
import { DivisionLook } from "@/components/division.look.tsx";
import { Modal } from "@/components/managers.dialog.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { holdNotice } from "@/lib/agent.write.ts";
import { createDivision, divisionFailure } from "@/lib/divisions.client.ts";
import { agentsText, nameError } from "@/lib/divisions.text.ts";
import { freeId, iconKeyOf, idFromName } from "@/lib/divisions.view.ts";
import { DIV_SAY } from "@/lib/divisions.words.ts";

const NAME_MAX = 60;
const PURPOSE_MAX = 200;
const PURPOSE_COUNT_FROM = 160;
const SCOPE_MAX = 1000;

interface Props {
  open: boolean;
  data: DivisionsResponse;
  onClose: () => void;
  /** Refetch after a 412 so the next try carries the fresh etag. */
  onReload: () => void;
}

/** New division in three steps: template, details (name, purpose, look, scope), team. On success it opens the new division. */
export function DivisionCreate({ open, data, onClose, onReload }: Props) {
  return (
    <Modal open={open} title={DIV_SAY().newDivision} onClose={onClose} wide>
      <Wizard data={data} onClose={onClose} onReload={onReload} />
    </Modal>
  );
}

function Wizard({ data, onClose, onReload }: Omit<Props, "open">) {
  const [step, setStep] = useState(0);
  const [template, setTemplate] = useState(data.templates[0]?.id ?? BLANK);
  const t = data.templates.find((x) => x.id === template);
  const [v, setV] = useState({ name: t?.name ?? "", purpose: t?.purpose ?? "", icon: iconKeyOf({ template }), color: "slate", scope: "" });
  const [roster, setRoster] = useState<Set<string>>(() => new Set(t?.roster));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const security = template === "security";
  const say = DIV_SAY();

  const pick = (id: string) => {
    const n = data.templates.find((x) => x.id === id);
    setTemplate(id);
    setV({ name: n?.name ?? "", purpose: n?.purpose ?? "", icon: iconKeyOf({ template: id }), color: "slate", scope: "" });
    setRoster(new Set(n?.roster));
  };
  const toggle = (n: string) => setRoster((s) => { const x = new Set(s); if (!x.delete(n)) x.add(n); return x; });

  async function create() {
    setBusy(true);
    setError(null);
    const name = v.name.trim();
    const id = freeId(idFromName(name), new Set(data.items.map((d) => d.id)));
    const body: DivisionCreateBody = {
      id, name, purpose: v.purpose.trim(), roster: [...roster], icon: v.icon, color: v.color,
      ...(t ? { template: t.id } : {}), ...(security && v.scope.trim() ? { scope: v.scope.trim() } : {}),
    };
    try {
      await createDivision(body, data.etag);
      holdNotice({ tone: "success", text: say.created(name) }, `/divisions/${id}`);
      location.hash = `#/divisions/${encodeURIComponent(id)}`;
    } catch (err) {
      const f = divisionFailure(err);
      setError(f.text);
      if (f.reload) onReload();
      setBusy(false);
    }
  }

  const dupName = v.name.trim() ? nameError(v.name, data.items.map((d) => d.name)) : null;
  const canNext = step !== 1 || (v.name.trim() !== "" && !dupName);
  return (
    <form className="flex min-w-0 flex-col gap-4" onSubmit={(e) => { e.preventDefault(); if (step < 2) { if (canNext) setStep(step + 1); } else void create(); }}>
      <ol aria-label={say.progress} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        {say.steps.map((s, i) => <li key={s} aria-current={i === step ? "step" : undefined} className={i === step ? "font-semibold text-foreground" : undefined}>{i === step ? say.step(i + 1, say.steps.length, s) : s}</li>)}
      </ol>
      {step === 0 && <TemplateChoice templates={data.templates} value={template} onChange={pick} />}
      {step === 1 && (
        <>
          <Field id="dv-name" label={say.name} hint={say.nameHint} {...(dupName ? { error: dupName } : {})}>
            <Input id="dv-name" required autoFocus maxLength={NAME_MAX} aria-describedby={describe("dv-name", dupName ?? undefined)} aria-invalid={dupName ? true : undefined} value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />
          </Field>
          <Field id="dv-purpose" label={say.purpose} counter={v.purpose.length > PURPOSE_COUNT_FROM ? <Counter n={v.purpose.length} max={PURPOSE_MAX} /> : undefined}>
            <textarea id="dv-purpose" rows={2} maxLength={PURPOSE_MAX} className={CONTROL} value={v.purpose} onChange={(e) => setV({ ...v, purpose: e.target.value })} />
          </Field>
          <DivisionLook name={v.name} icon={v.icon} color={v.color} template={template} onChange={(look) => setV({ ...v, ...look })} />
          {security && (
            <Field id="dv-scope" label={say.scopeOptional} hint={say.scopeLater}>
              <textarea id="dv-scope" rows={3} maxLength={SCOPE_MAX} className={CONTROL} aria-describedby={describe("dv-scope")} placeholder={say.scopePlaceholder}value={v.scope} onChange={(e) => setV({ ...v, scope: e.target.value })} />
              <p role="note" className="flex items-start gap-1.5 rounded-md bg-tone-warning-bg p-2 text-xs text-tone-warning-fg"><TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />{say.scopeWarning}</p>
            </Field>
          )}
        </>
      )}
      {step === 2 && (
        <>
          <DivisionAssignPicker pool={data.pool} selected={roster} hidden={new Set(["manager"])} count={roster.size} limits={data.limits} labels={t?.labels ?? {}} onToggle={toggle} />
          {t && t.slots.length > 0 && (
            <div className="flex flex-col gap-1.5">
              <span className="text-sm font-medium">{say.suggested}</span>
              <ul className="flex flex-wrap gap-1.5">
                {t.slots.map((n) => <li key={n}><a href={`/#/market?q=${encodeURIComponent(n)}`} target="_blank" rel="noopener" className="inline-flex min-h-8 items-center rounded-full bg-foreground/[0.04] px-2.5 text-xs hover:bg-surface-hover max-sm:min-h-11">{n}<span className="sr-only">{say.opensMarket}</span></a></li>)}
              </ul>
              <p className="text-xs text-muted-foreground">{say.notInTeam}</p>
            </div>
          )}
        </>
      )}
      {error && <p role="alert" className="text-sm text-tone-danger-fg">{error}</p>}
      <div className="sticky bottom-0 -mx-5 -mb-5 flex flex-wrap items-center justify-between gap-2 border-t bg-card px-5 py-3">
        <span className="min-w-0 truncate text-sm text-muted-foreground">{step === 2 ? `${v.name.trim()} · ${agentsText(roster.size)}` : ""}</span>
        <div className="flex gap-2">
          <Button type="button" variant="outline" onClick={() => (step ? setStep(step - 1) : onClose())}>{step ? say.back : say.cancel}</Button>
          <Button type="submit" busy={busy && step >= 2 && "write"} disabled={busy || !canNext}>{step < 2 ? say.next : busy ? say.creating : say.create}</Button>
        </div>
      </div>
    </form>
  );
}
