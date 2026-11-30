import { CopyButton } from "@/components/agent.copy.tsx";
import { Panel } from "@/components/panel.tsx";
import { useApi } from "@/lib/api.client.ts";
import { PRIVACY_HIDDEN } from "@/lib/privacy.ts";
import { fmtDuration } from "@/lib/format.ts";
import { claudeLine, fmtMb, shortReason } from "@/lib/machine.ts";
import type { Orphan } from "../../machine/orphans.ts";
import type { MachineResponse } from "../../server/machine.api.ts";

/** Orphans listed on the card; the rest are summarised in the title count. */
export const PROCESS_ROWS = 5;
const MS_PER_SEC = 1000;
const KILL_HINT = /^kill \d+$/;

function Rows({ items }: { items: Orphan[] }) {
  return (
    <ul className="flex flex-col divide-y text-xs">
      {items.slice(0, PROCESS_ROWS).map((o) => (
        <li key={o.pid} className="flex items-center gap-3 py-1.5">
          <span className="min-w-0 flex-1">
            <span className="block truncate font-mono" title={o.label}>{o.label}</span>
            <span className="block truncate text-muted-foreground">{o.kind} · up {fmtDuration(o.ageSec * MS_PER_SEC)} · {fmtMb(o.rssMb)}{o.port ? ` · port ${o.port}` : ""}</span>
            {!KILL_HINT.test(o.hint) && <span className="block text-muted-foreground">{o.hint}</span>}
          </span>
          {KILL_HINT.test(o.hint) && <code className="hidden shrink-0 text-muted-foreground sm:block">{o.hint}</code>}
          {o.hint.includes(`kill ${o.pid}`) && <CopyButton text={`kill ${o.pid}`} label={`Copy kill command for process ${o.pid}`} />}
        </li>
      ))}
      {items.length > PROCESS_ROWS && <li className="py-1.5 text-muted-foreground">and {items.length - PROCESS_ROWS} more</li>}
    </ul>
  );
}

/** Overview card for leftover processes and other running dashboards. Read-only; renders nothing while loading, on unsupported platforms or when there is nothing to show (a failed scan shows one muted line). */
export function ProcessesCard({ tick }: { tick: number }) {
  const { data } = useApi<MachineResponse>("/api/machine/processes", {}, tick);
  if (!data?.supported) return null;
  if (data.privacy) return <Panel title="Leftover processes"><p className="text-xs text-muted-foreground">{PRIVACY_HIDDEN}</p></Panel>;
  const leftovers = data.orphans.filter((o) => o.status === "leftover");
  const others = data.orphans.filter((o) => o.status === "running");
  const claude = claudeLine(data.claude.count, data.claude.rssMb);
  if (data.error && !leftovers.length && !others.length) return <p className="text-xs text-muted-foreground">Couldn't scan processes: {shortReason(data.error)}</p>;
  if (!leftovers.length && !others.length) return null;
  return (
    <Panel title={leftovers.length ? `Leftover processes: ${data.totals.orphans} · ${fmtMb(data.totals.orphanRssMb)}` : "Other dashboards"}>
      {data.error && <p className="text-xs text-muted-foreground">Couldn't scan processes: {shortReason(data.error)}</p>}
      {leftovers.length > 0 && <Rows items={leftovers} />}
      {others.length > 0 && (
        <>
          {leftovers.length > 0 && <p className="pt-2 text-xs font-medium">Other dashboards</p>}
          <Rows items={others} />
        </>
      )}
      {claude && <p className="text-xs text-muted-foreground">{claude}</p>}
      <a href="#/machine" className="max-sm:flex max-sm:min-h-11 max-sm:items-center w-fit rounded-sm text-xs underline underline-offset-2 outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring">Open Machine page</a>
    </Panel>
  );
}
