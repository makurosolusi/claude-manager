import { useState, type FormEvent } from "react";
import type { SmartSettings } from "../../config/config.smart.ts";
import { CHECK_BOX, CHECK_ROW, Panel } from "@/components/budget.panel.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { draftOf, limitsPatch, turnOn, type LimitsDraft } from "@/lib/budget.model.ts";
import type { SmartPatch } from "@/lib/smart.client.ts";

export interface LimitRow { id: string; label: string }
interface Props {
  budget: SmartSettings["budget"];
  /** Managers known to the host; any manager that already has a limit is listed too. */
  managers: readonly LimitRow[];
  readOnly: boolean;
  busy: boolean;
  onSave: (patch: SmartPatch) => Promise<boolean>;
}

const NUM = "max-sm:h-11 w-28 tabular-nums";
const num = { type: "number", inputMode: "decimal", min: 0.5, step: 0.5 } as const;

/** Budget on/off, the global daily and weekly limits, and the per-manager limits. Empty = no limit. */
export function BudgetLimits({ budget, managers, readOnly, busy, onSave }: Props) {
  const [draft, setDraft] = useState<LimitsDraft>(() => draftOf(budget));
  const [error, setError] = useState<string | null>(null);
  const rows = [...managers, ...Object.keys(budget.perManager).filter((id) => !managers.some((m) => m.id === id)).map((id) => ({ id, label: id }))];
  const off = readOnly || busy;
  const edit = (id: string, key: "dailyUsd" | "weeklyUsd", v: string) =>
    setDraft((d) => ({ ...d, perManager: { ...d.perManager, [id]: { dailyUsd: "", weeklyUsd: "", ...d.perManager[id], [key]: v } } }));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const patch = limitsPatch(draft, budget);
    if ("error" in patch) return setError(patch.error);
    setError(null);
    void onSave(patch);
  };
  return (
    <Panel title="Limits" hint="Off by default: spend is counted and a notice appears once a day past the daily amount, but nothing is paused. A daily or weekly limit you save pauses, unless you turned pausing off below. Spend is counted per local day; the weekly window is the last 7 days. At 80% the budget warns, at 100% a manager stops after its turn, at 150% it is interrupted.">
      <label className={CHECK_ROW}>
        <input type="checkbox" checked={budget.enabled} disabled={off} className={CHECK_BOX} onChange={(e) => void onSave({ budget: e.target.checked ? turnOn(budget) : { enabled: false } })} />
        Pause managers at these limits
      </label>
      {budget.perManagerOff && Object.keys(budget.perManager).length > 0 && (
        <p role="status" className="flex flex-wrap items-center gap-2 text-sm text-tone-warning-fg">
          Limits are off, so these per-manager limits do not pause anything.
          {!off && <Button type="button" size="sm" variant="outline" className="max-sm:min-h-11" onClick={() => void onSave({ budget: turnOn(budget) })}>Turn limits on</Button>}
        </p>
      )}
      <form onSubmit={submit} className="flex flex-col gap-3">
        <div className="flex flex-wrap gap-x-6 gap-y-2">
          <label className="flex flex-col gap-1 text-sm">Daily limit (USD)<Input {...num} placeholder={budget.enabled && !budget.dailyOff ? `${budget.dailyUsd} (default)` : "none"} value={draft.dailyUsd} disabled={off} className={NUM} onChange={(e) => setDraft({ ...draft, dailyUsd: e.target.value })} /></label>
          <label className="flex flex-col gap-1 text-sm">Weekly limit (USD)<Input {...num} placeholder="none" value={draft.weeklyUsd} disabled={off} className={NUM} onChange={(e) => setDraft({ ...draft, weeklyUsd: e.target.value })} /></label>
        </div>
        {rows.length > 0 && (
          <table className="w-full max-w-xl text-sm">
            <caption className="pb-1 text-left text-xs font-medium text-muted-foreground">Per-manager limits</caption>
            <thead className="text-xs text-muted-foreground"><tr><th scope="col" className="py-1 text-left font-medium">Manager</th><th scope="col" className="px-1 text-left font-medium">Daily</th><th scope="col" className="px-1 text-left font-medium">Weekly</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-t">
                  <th scope="row" className="max-w-0 truncate py-1.5 pr-2 text-left font-normal" title={r.id}>{r.label}</th>
                  {(["dailyUsd", "weeklyUsd"] as const).map((k) => (
                    <td key={k} className="px-1 py-1"><Input {...num} aria-label={`${r.label} ${k === "dailyUsd" ? "daily" : "weekly"} limit`} placeholder="none" value={draft.perManager[r.id]?.[k] ?? ""} disabled={off} className="max-sm:h-11 w-20 tabular-nums sm:w-28" onChange={(e) => edit(r.id, k, e.target.value)} /></td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {error && <p role="alert" className="text-xs text-tone-danger-fg">{error}</p>}
        {!readOnly && <Button type="submit" disabled={busy} className="self-start max-sm:min-h-11">Save limits</Button>}
      </form>
    </Panel>
  );
}
