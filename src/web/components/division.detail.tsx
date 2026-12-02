import { useState } from "react";
import { TriangleAlert } from "lucide-react";
import type { DivisionsResponse, DivisionView } from "../../server/divisions.types.ts";
import { DivisionAssignPicker } from "@/components/division.assign.picker.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { toFailure } from "@/lib/agent.write.ts";
import { changeRoster, editDivision } from "@/lib/divisions.client.ts";
import { DIVISION_COLORS, DIVISION_ICONS, SCOPE_WARNING } from "@/lib/divisions.view.ts";
import { cn } from "@/lib/cn.ts";

const PURPOSE_MAX = 200;
const SCOPE_MAX = 1000;
const FIELD = "w-full min-w-0 rounded-md border border-input bg-transparent px-3 py-2 text-base shadow-xs outline-hidden focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 md:text-sm";

interface Props {
  division: DivisionView;
  data: DivisionsResponse;
  onSaved: (next: DivisionsResponse) => void;
  onCancel: () => void;
  onFailed: (text: string, reload: boolean) => void;
}

/** Edit panel of one division: name, purpose, icon and colour, the approved scope (security) and the roster. */
export function DivisionDetail({ division: d, data, onSaved, onCancel, onFailed }: Props) {
  const [name, setName] = useState(d.name);
  const [purpose, setPurpose] = useState(d.purpose);
  const [icon, setIcon] = useState(d.icon ?? "");
  const [color, setColor] = useState(d.color ?? "");
  const [scope, setScope] = useState(d.scope);
  const [roster, setRoster] = useState(() => new Set(d.roster));
  const [busy, setBusy] = useState(false);
  const security = d.template === "security" || Object.values(d.labels).includes("red");
  const toggle = (n: string) => setRoster((s) => { const x = new Set(s); if (!x.delete(n)) x.add(n); return x; });

  async function save() {
    setBusy(true);
    try {
      const patch = { name: name.trim(), purpose, icon, color, ...(security ? { scope } : {}) };
      let next = await editDivision(d.id, patch, data.etag);
      const assign = [...roster].filter((n) => !d.roster.includes(n));
      const unassign = d.roster.filter((n) => !roster.has(n));
      if (assign.length || unassign.length) next = await changeRoster(d.id, { assign, unassign }, next.etag);
      onSaved(next);
    } catch (err) {
      const f = toFailure(err);
      onFailed(f.text, f.reload);
    } finally {
      setBusy(false);
    }
  }

  const choice = (on: boolean) => cn("flex size-11 items-center justify-center rounded-md border outline-hidden focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:size-9", on ? "border-foreground bg-muted" : "hover:bg-surface-hover");
  return (
    <form aria-label={`Edit ${d.name}`} className="flex min-w-0 flex-col gap-4 rounded-lg border bg-card p-4" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <label className="flex flex-col gap-1 text-sm"><span className="font-medium">Name</span><Input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} /></label>
      <label className="flex flex-col gap-1 text-sm">
        <span className="font-medium">Purpose <span className="font-normal text-muted-foreground">({purpose.length}/{PURPOSE_MAX})</span></span>
        <textarea className={FIELD} rows={2} maxLength={PURPOSE_MAX} value={purpose} onChange={(e) => setPurpose(e.target.value)} />
      </label>
      <div className="flex flex-wrap gap-6">
        <fieldset className="flex flex-col gap-1.5"><legend className="text-sm font-medium">Icon</legend>
          <div className="flex flex-wrap gap-1.5">
            {Object.entries(DIVISION_ICONS).map(([key, Ic]) => (
              <button key={key} type="button" aria-label={key} aria-pressed={icon === key} className={choice(icon === key)} onClick={() => setIcon(icon === key ? "" : key)}><Ic aria-hidden className="size-4" /></button>
            ))}
          </div>
        </fieldset>
        <fieldset className="flex flex-col gap-1.5"><legend className="text-sm font-medium">Colour</legend>
          <div className="flex flex-wrap gap-1.5">
            {Object.entries(DIVISION_COLORS).map(([key, cls]) => (
              <button key={key} type="button" aria-label={key} aria-pressed={color === key} className={choice(color === key)} onClick={() => setColor(color === key ? "" : key)}><span className={cn("size-5 rounded-full", cls)} /></button>
            ))}
          </div>
        </fieldset>
      </div>
      {security && (
        <label className="flex flex-col gap-1.5 text-sm">
          <span className="font-medium">Approved scope <span className="font-normal text-muted-foreground">({scope.length}/{SCOPE_MAX})</span></span>
          <textarea className={FIELD} rows={4} maxLength={SCOPE_MAX} value={scope} placeholder="Targets, time window, allowed techniques" onChange={(e) => setScope(e.target.value)} />
          <span role="note" className="flex items-start gap-1.5 text-xs text-tone-warning-fg"><TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />{SCOPE_WARNING}</span>
        </label>
      )}
      <DivisionAssignPicker pool={data.pool} selected={roster} manager={d.manager} labels={d.labels} onToggle={toggle} />
      {roster.size > data.limits.warn && <p className="text-xs text-tone-warning-fg">Over {data.limits.warn} agents: each one costs tokens every turn and similar agents make picking harder. The limit is {data.limits.max}.</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" onClick={onCancel}>Cancel</Button>
        <Button type="submit" disabled={busy || !name.trim()}>{busy ? "Saving…" : "Save"}</Button>
      </div>
    </form>
  );
}
