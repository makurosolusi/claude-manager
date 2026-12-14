import { Fragment } from "react";
import { STATUS_LABEL, tokensText } from "@/lib/tasks.view.ts";
import { humanMin, type RoleGroup } from "@/lib/tasks.analytics.ts";
import { taskRef, type TaskCost } from "../../tasks/tasks.types.ts";

const NUM = "py-1 pl-3 text-right tabular-nums";
const HEAD = "py-1.5 pl-3 text-right font-medium";
const pctText = (p: number | null) => (p == null ? "—" : `${p}%`);
const avgTokens = (n: number | null) => tokensText(n == null ? null : Math.round(n));

/** Runs, success, average time and tokens per role, each role's models indented under it. */
export function RolesTable({ roles }: { roles: readonly RoleGroup[] }) {
  if (!roles.length) return <p className="text-sm text-muted-foreground">No runs ended in this window.</p>;
  return (
    <table aria-label="Results per role" className="w-full table-fixed text-sm">
      <colgroup><col /><col className="w-16" /><col className="w-20" /><col className="w-20" /><col className="w-20" /></colgroup>
      <thead className="border-b text-xs text-muted-foreground">
        <tr><th scope="col" className="py-1.5 text-left font-medium">Role · model</th><th scope="col" className={HEAD}>Runs</th><th scope="col" className={HEAD}>Success</th><th scope="col" className={HEAD}>Avg time</th><th scope="col" className={HEAD}>Avg tokens</th></tr>
      </thead>
      <tbody>
        {roles.map((r) => (
          <Fragment key={r.role}>
            <tr className="border-t font-medium">
              <th scope="row" className="truncate py-1 text-left">{r.role}</th>
              <td className={NUM}>{r.runs}</td><td className={NUM}>{pctText(r.successPct)}</td><td className={NUM}>{humanMin(r.avgMin)}</td><td className={NUM}>{avgTokens(r.avgTokens)}</td>
            </tr>
            {r.models.length > 1 && r.models.map((m) => (
              <tr key={`${r.role}:${m.model ?? ""}`} className="text-muted-foreground">
                <th scope="row" className="truncate py-0.5 pl-4 text-left font-normal">{m.model ?? "default model"}</th>
                <td className={NUM}>{m.runs}</td><td className={NUM}>{pctText(m.successPct)}</td><td className={NUM}>{humanMin(m.avgMin)}</td><td className={NUM}>{avgTokens(m.avgTokens)}</td>
              </tr>
            ))}
            {r.models.length === 1 && r.models[0]!.model && <tr className="text-xs text-muted-foreground"><td colSpan={5} className="pb-1 pl-4">{r.models[0]!.model}</td></tr>}
          </Fragment>
        ))}
      </tbody>
    </table>
  );
}

/** The tasks that took the most work time: id and title, status, work time against the estimate, tokens. */
export function CostlyTable({ tasks }: { tasks: readonly TaskCost[] }) {
  if (!tasks.length) return <p className="text-sm text-muted-foreground">No task changed in this window.</p>;
  return (
    <table aria-label="Time and tokens per task" className="w-full table-fixed text-sm">
      <colgroup><col className="w-14" /><col /><col className="w-24" /><col className="w-28" /><col className="w-20" /></colgroup>
      <thead className="border-b text-xs text-muted-foreground">
        <tr><th scope="col" className="py-1.5 text-left font-medium">Task</th><th scope="col" className="py-1.5 text-left font-medium">Title</th><th scope="col" className="py-1.5 pl-3 text-left font-medium">Status</th><th scope="col" className={HEAD}>Work / est.</th><th scope="col" className={HEAD}>Tokens</th></tr>
      </thead>
      <tbody>
        {tasks.map((t) => (
          <tr key={t.id} className="border-t">
            <td className="py-1 font-mono text-xs tabular-nums">{taskRef(t.id)}</td>
            <th scope="row" className="truncate py-1 text-left font-normal" title={t.title}>{t.title}</th>
            <td className="truncate py-1 pl-3 text-muted-foreground">{STATUS_LABEL[t.status]}</td>
            <td className={NUM}>{humanMin(t.workMin)}{t.estMin != null ? ` / ${humanMin(t.estMin)}` : ""}</td>
            <td className={NUM}>{tokensText(t.tokens)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
