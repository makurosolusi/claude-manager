import { useEffect, useState } from "react";
import { fetchAnalytics, whyFailed } from "@/lib/tasks.client.ts";
import { fmtMin, STATUS_LABEL, tokensText } from "@/lib/tasks.view.ts";
import { taskRef, type TaskAnalytics } from "../../tasks/tasks.types.ts";

/** Analytics window: the last week. */
export const ANALYTICS_DAYS = 7;
const DAY_MS = 86_400_000;
const SHOWN = 5;

/** A strip under the toolbar: success per role, bounces, and the most expensive tasks (minutes and tokens). */
export function AnalyticsStrip({ project, now, rev }: { project: string | undefined; now: number; rev: number }) {
  const [a, setA] = useState<TaskAnalytics | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    fetchAnalytics(now - ANALYTICS_DAYS * DAY_MS, project).then((r) => { if (alive) { setA(r); setError(null); } }, (e: unknown) => { if (alive) setError(whyFailed(e)); });
    return () => { alive = false; };
    // `now` moves every render; the window re-reads on a project change and when the board refreshes (`rev`).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project, rev]);
  if (error) return <p role="alert" className="text-xs text-tone-danger-fg">Analytics unavailable: {error}</p>;
  if (!a || (a.roles.length === 0 && a.tasks.length === 0)) return null;
  const bounces = a.tasks.reduce((n, t) => n + t.bounces, 0);
  const costly = [...a.tasks].sort((x, y) => (y.workMin ?? 0) - (x.workMin ?? 0)).slice(0, SHOWN);
  return (
    <details open className="rounded-lg border p-3 text-sm">
      <summary className="min-h-8 cursor-pointer text-xs font-semibold max-sm:min-h-11 max-sm:leading-[2.75rem]">Last {ANALYTICS_DAYS} days · {a.tasks.length} tasks · {bounces} sent back from Review</summary>
      <div className="mt-2 grid gap-4 sm:grid-cols-2">
        <table aria-label="Success per role" className="w-full text-xs">
          <thead><tr className="text-left text-muted-foreground"><th scope="col" className="font-medium">Role</th><th scope="col" className="text-right font-medium">Runs</th><th scope="col" className="text-right font-medium">Success</th><th scope="col" className="text-right font-medium">Avg time</th></tr></thead>
          <tbody>{a.roles.map((r) => <tr key={`${r.role}:${r.model}`}><th scope="row" className="py-0.5 text-left font-normal">{r.role}{r.model ? ` · ${r.model}` : ""}</th><td className="text-right">{r.runs}</td><td className="text-right">{r.successPct == null ? "—" : `${r.successPct}%`}</td><td className="text-right">{fmtMin(r.avgMin == null ? null : Math.round(r.avgMin))}</td></tr>)}</tbody>
        </table>
        <table aria-label="Time and tokens per task" className="w-full text-xs">
          <thead><tr className="text-left text-muted-foreground"><th scope="col" className="font-medium">Task</th><th scope="col" className="text-right font-medium">Time</th><th scope="col" className="text-right font-medium">Tokens</th></tr></thead>
          <tbody>{costly.map((t) => <tr key={t.id}><th scope="row" className="max-w-40 truncate py-0.5 text-left font-normal" title={`${t.title} (${STATUS_LABEL[t.status]})`}>{taskRef(t.id)} {t.title}</th><td className="text-right">{fmtMin(t.workMin)}{t.estMin != null ? ` / ${fmtMin(t.estMin)}` : ""}</td><td className="text-right">{tokensText(t.tokens)}</td></tr>)}</tbody>
        </table>
      </div>
    </details>
  );
}
