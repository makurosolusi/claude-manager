import { useEffect, useState } from "react";
import { errorText, useApi } from "../lib/api.ts";
import type { StatRow, Stats } from "../lib/types.ts";

/** Width of a bar in percent of the largest value (at least a sliver for a non-zero value). */
export const barPercent = (value: number, max: number): number => (max <= 0 || value <= 0 ? 0 : Math.max(Math.round((value / max) * 100), 2));

/** One breakdown: a row per key with its 7- and 30-day counts and a bar for the 30 days. No chart library. */
export function StatTable({ title, rows }: { title: string; rows: StatRow[] }) {
  const max = Math.max(0, ...rows.map((r) => r.d30));
  return (
    <section aria-label={title} className="flex flex-col gap-1 rounded-md border p-3">
      <h3 className="font-semibold">{title}</h3>
      {rows.length === 0 && <p className="text-sm text-muted-foreground">Nothing in the last 30 days.</p>}
      {rows.map((r) => (
        <div key={r.key} className="grid grid-cols-[8rem_1fr_6rem] items-center gap-2 text-sm">
          <span className="truncate">{r.key || "(none)"}</span>
          <div className="h-2 rounded bg-muted"><div className="h-2 rounded bg-primary" role="presentation" style={{ width: `${barPercent(r.d30, max)}%` }} /></div>
          <span className="text-right text-muted-foreground">{r.d7} · {r.d30}</span>
        </div>
      ))}
    </section>
  );
}

/** Stats: new reports in the last 7 and 30 days by status, category, priority and project. */
export function StatsView() {
  const api = useApi();
  const [stats, setStats] = useState<Stats | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { api.call<Stats>("GET", "/v1/admin/stats").then(setStats).catch((e: unknown) => setError(errorText(e))); }, [api]);
  if (error) return <p role="alert" className="text-destructive">{error}</p>;
  if (!stats) return <p className="text-muted-foreground">Loading…</p>;
  return (
    <section className="flex flex-col gap-3">
      <p className="text-lg"><strong>{stats.total.d7}</strong> new in 7 days, <strong>{stats.total.d30}</strong> in 30 days. Rows show 7 days · 30 days.</p>
      <div className="grid gap-3 md:grid-cols-2">
        <StatTable title="By status" rows={stats.byStatus} />
        <StatTable title="By category" rows={stats.byCategory} />
        <StatTable title="By priority" rows={stats.byPriority} />
        <StatTable title="By project" rows={stats.byProject} />
      </div>
    </section>
  );
}
