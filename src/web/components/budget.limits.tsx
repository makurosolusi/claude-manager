import { useState, type FormEvent } from "react";
import { Gauge, TriangleAlert } from "lucide-react";
import { LineMark } from "@/components/settings.mark.tsx";
import type { SmartSettings } from "../../config/config.smart.ts";
import { Panel } from "@/components/budget.panel.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Switch } from "@/components/ui/switch.tsx";
import { draftOf, limitsPatch, turnOn, type LimitsDraft } from "@/lib/budget.model.ts";
import type { SmartPatch } from "@/lib/smart.client.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    title: "Limits",
    hintOn: "At the limit a manager stops after its turn; at 150% it is interrupted.", hintOff: "Nothing is paused. You get one notice a day past the daily amount.",
    how: "How it counts", counts: "Only managers' chats count. Spend is counted per local day; the weekly window is the last 7 days. Models are never downgraded for cost.",
    pause: "Pause managers at these limits", daily: "Daily limit (USD)", amount: "Daily amount (USD)", weekly: "Weekly limit (USD)", none: "none",
    byDefault: (usd: number) => `${usd} (default)`, table: "Limit per manager", who: "Chat", day: "Daily", week: "Weekly",
    dayOf: (name: string) => `${name} daily limit`, weekOf: (name: string) => `${name} weekly limit`, gone: "Closed chat", save: "Save limits",
  },
  {
    title: "Batas",
    hintOn: "Pada batas, manager berhenti setelah giliran itu; pada 150% langsung dihentikan.", hintOff: "Tidak ada yang dijeda. Anda mendapat satu pemberitahuan sehari bila lewat jumlah harian.",
    how: "Cara menghitungnya", counts: "Hanya chat manager yang dihitung. Biaya dihitung per hari setempat; jendela mingguan adalah 7 hari terakhir. Model tidak pernah diturunkan demi biaya.",
    pause: "Jeda manager pada batas ini", daily: "Batas harian (USD)", amount: "Jumlah harian (USD)", weekly: "Batas mingguan (USD)", none: "tanpa batas",
    byDefault: (usd) => `${usd} (bawaan)`, table: "Batas per manager", who: "Chat", day: "Harian", week: "Mingguan",
    dayOf: (name) => `Batas harian ${name}`, weekOf: (name) => `Batas mingguan ${name}`, gone: "Chat yang sudah ditutup", save: "Simpan batas",
  },
);

/** Whose limit a row is: the chat's name, and under it the project it works in. */
export interface LimitRow { id: string; label: string; detail?: string }
interface Props {
  budget: SmartSettings["budget"];
  /** Managers known to the host; any manager that already has a limit is listed too. */
  managers: readonly LimitRow[];
  readOnly: boolean;
  busy: boolean;
  /** The last change here was saved. */
  saved?: boolean;
  onSave: (patch: SmartPatch) => Promise<boolean>;
}

const NUM = "max-sm:h-11 w-36 tabular-nums";
const num = { type: "number", inputMode: "decimal", min: 0.5, step: 0.5 } as const;

/** Budget on/off, the global daily and weekly limits, and the per-manager limits. Empty = no limit. */
export function BudgetLimits({ budget, managers, readOnly, busy, saved, onSave }: Props) {
  const [draft, setDraft] = useState<LimitsDraft>(() => draftOf(budget));
  const [error, setError] = useState<string | null>(null);
  const t = SAY();
  const closed = Object.keys(budget.perManager).filter((id) => !managers.some((m) => m.id === id));
  // Closed chats have no name left: numbered when several so they read apart, the id in the row's tooltip.
  const rows: (LimitRow & { title?: string })[] = [...managers, ...closed.map((id, i) => ({ id, title: id, label: closed.length > 1 ? `${t.gone} ${i + 1}` : t.gone }))];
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
    <Panel icon={Gauge} title={t.title}hint={budget.enabled ? t.hintOn : t.hintOff} saved={saved}>
      <details className="text-xs text-muted-foreground">
        <summary className="w-fit cursor-pointer rounded-sm focus-ring max-sm:min-h-11 max-sm:content-center">{t.how}</summary>
        <p>{t.counts}</p>
      </details>
      <Switch showLabel label={t.pause} checked={budget.enabled} disabled={readOnly} busy={busy} onCheckedChange={(on) => void onSave({ budget: on ? turnOn() : { enabled: false } })} />
      <form onSubmit={submit} className="flex flex-col gap-3">
        <div className="flex flex-wrap gap-x-6 gap-y-2">
          <label className="flex flex-col gap-1 text-sm">{budget.enabled ? t.daily : t.amount}<Input {...num} placeholder={budget.enabled && budget.dailyUsd > 0 ? t.byDefault(budget.dailyUsd) : t.none} value={draft.dailyUsd} disabled={off} className={NUM} onChange={(e) => setDraft({ ...draft, dailyUsd: e.target.value })} /></label>
          <label className="flex flex-col gap-1 text-sm">{t.weekly}<Input {...num} placeholder={t.none} value={draft.weeklyUsd} disabled={off} className={NUM} onChange={(e) => setDraft({ ...draft, weeklyUsd: e.target.value })} /></label>
        </div>
        {rows.length > 0 && (
          <table className="w-full max-w-3xl table-fixed text-sm">
            <caption className="pb-1 text-left text-xs font-medium text-muted-foreground">{t.table}</caption>
            <thead className="text-xs text-muted-foreground"><tr><th scope="col" className="py-1 text-left font-medium">{t.who}</th><th scope="col" className="w-22 px-1 text-left font-medium sm:w-30">{t.day}</th><th scope="col" className="w-22 px-1 text-left font-medium sm:w-30">{t.week}</th></tr></thead>
            <tbody>
              {rows.map((r) => {
                const name = r.detail ? `${r.label} (${r.detail})` : r.label;
                return (
                  <tr key={r.id} className="border-t">
                    <th scope="row" title={r.title} className="py-1.5 pr-2 text-left font-normal break-words">
                      {r.label}
                      {r.detail && <span className="block text-xs text-muted-foreground">{r.detail}</span>}
                    </th>
                    {(["dailyUsd", "weeklyUsd"] as const).map((k) => (
                      <td key={k} className="px-1 py-1"><Input {...num} aria-label={k === "dailyUsd" ? t.dayOf(name) : t.weekOf(name)} placeholder="—" value={draft.perManager[r.id]?.[k] ?? ""} disabled={off} className="w-full tabular-nums max-sm:h-11" onChange={(e) => edit(r.id, k, e.target.value)} /></td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {error && <p role="alert" className="text-xs text-tone-danger-fg"><LineMark icon={TriangleAlert} small />{error}</p>}
        {!readOnly && <Button type="submit" disabled={busy} className="self-start max-sm:min-h-11">{t.save}</Button>}
      </form>
    </Panel>
  );
}
