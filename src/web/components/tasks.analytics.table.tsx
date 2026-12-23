import { Fragment } from "react";
import { STATUS_LABEL, tokensText } from "@/lib/tasks.view.ts";
import { humanMin, type RoleGroup } from "@/lib/tasks.analytics.ts";
import { taskRef, type TaskCost } from "../../tasks/tasks.types.ts";
import { fmtInt } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";

const NUM = "py-1 pl-3 text-right tabular-nums";
const HEAD = "py-1.5 pl-3 text-right font-medium";
const SAY = words(
  {
    noRuns: "No runs ended in this window.", perRole: "Results per role", roleModel: "Role · model", runs: "Runs", success: "Success", avgTime: "Avg time", avgTokens: "Avg tokens", defaultModel: "default model",
    noTask: "No task changed in this window.", perTask: "Time and tokens per task", task: "Task", title: "Title", status: "Status", work: "Work / est.", tokens: "Tokens",
  },
  {
    noRuns: "Tidak ada run yang selesai dalam rentang ini.", perRole: "Hasil per peran", roleModel: "Peran · model", runs: "Run", success: "Berhasil", avgTime: "Rata-rata waktu", avgTokens: "Rata-rata token", defaultModel: "model bawaan",
    noTask: "Tidak ada tugas yang berubah dalam rentang ini.", perTask: "Waktu dan token per tugas", task: "Tugas", title: "Judul", status: "Status", work: "Kerja / perkiraan", tokens: "Token",
  },
);
const pctText = (p: number | null) => (p == null ? "—" : `${fmtInt(p)}%`);
const avgTokens = (n: number | null) => tokensText(n == null ? null : Math.round(n));

/** Runs, success, average time and tokens per role, each role's models indented under it. */
export function RolesTable({ roles }: { roles: readonly RoleGroup[] }) {
  const t = SAY();
  if (!roles.length) return <p className="text-sm text-muted-foreground">{t.noRuns}</p>;
  return (
    <table aria-label={t.perRole}className="w-full table-fixed text-sm">
      <colgroup><col /><col className="w-16" /><col className="w-20" /><col className="w-20" /><col className="w-20" /></colgroup>
      <thead className="border-b text-xs text-muted-foreground">
        <tr><th scope="col" className="py-1.5 text-left font-medium">{t.roleModel}</th><th scope="col" className={HEAD}>{t.runs}</th><th scope="col" className={HEAD}>{t.success}</th><th scope="col" className={HEAD}>{t.avgTime}</th><th scope="col" className={HEAD}>{t.avgTokens}</th></tr>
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
                <th scope="row" className="truncate py-0.5 pl-4 text-left font-normal">{m.model ?? t.defaultModel}</th>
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
  const say = SAY();
  if (!tasks.length) return <p className="text-sm text-muted-foreground">{say.noTask}</p>;
  return (
    <table aria-label={say.perTask}className="w-full table-fixed text-sm">
      <colgroup><col className="w-14" /><col /><col className="w-24" /><col className="w-28" /><col className="w-20" /></colgroup>
      <thead className="border-b text-xs text-muted-foreground">
        <tr><th scope="col" className="py-1.5 text-left font-medium">{say.task}</th><th scope="col" className="py-1.5 text-left font-medium">{say.title}</th><th scope="col" className="py-1.5 pl-3 text-left font-medium">{say.status}</th><th scope="col" className={HEAD}>{say.work}</th><th scope="col" className={HEAD}>{say.tokens}</th></tr>
      </thead>
      <tbody>
        {tasks.map((t) => (
          <tr key={t.id} className="border-t">
            <td className="py-1 font-mono text-xs tabular-nums">{taskRef(t.id)}</td>
            <th scope="row" className="truncate py-1 text-left font-normal" title={t.title}>{t.title}</th>
            <td className="truncate py-1 pl-3 text-muted-foreground">{STATUS_LABEL()[t.status]}</td>
            <td className={NUM}>{humanMin(t.workMin)}{t.estMin != null ? ` / ${humanMin(t.estMin)}` : ""}</td>
            <td className={NUM}>{tokensText(t.tokens)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
