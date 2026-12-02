import { useState } from "react";
import { Plus } from "lucide-react";
import type { DivisionsResponse } from "../../server/divisions.types.ts";
import type { ManagersList } from "../../server/managers.types.ts";
import { AgentNotice } from "@/components/agent.notice.tsx";
import { ReadOnlyBadge } from "@/components/agent.readonly.tsx";
import { DivisionCard } from "@/components/division.card.tsx";
import { DivisionCreate } from "@/components/division.create.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useNotice, useWriteMode } from "@/lib/agent.write.ts";
import { useApi } from "@/lib/api.client.ts";
import { runningFor } from "@/lib/divisions.view.ts";
import { NAV_ICON } from "@/lib/icon.map.ts";
import type { PageProps } from "@/lib/page.props.ts";

export const DIVISIONS_PATH = "/divisions";
const EMPTY = "No divisions yet. Split your team so each manager only uses the agents it needs.";

/** Divisions: one card per team of agents (Default first), each linking to its page; "New division" opens the create dialog. */
export function DivisionsPage({ dataVersion }: Pick<PageProps, "dataVersion">) {
  const [retry, setRetry] = useState(0);
  const reload = () => setRetry((n) => n + 1);
  const write = useWriteMode();
  const { data, error, loading } = useApi<DivisionsResponse>("/api/divisions", {}, dataVersion + retry);
  const managers = useApi<ManagersList>("/api/managers", {}, dataVersion + retry);
  const [notice, setNotice] = useNotice(DIVISIONS_PATH, DIVISIONS_PATH);
  const [creating, setCreating] = useState(false);
  const rows = managers.error ? null : managers.data?.managers;
  const newButton = <Button onClick={() => setCreating(true)}><Plus aria-hidden />New division</Button>;

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <PageHeader
        title="Divisions" icon={NAV_ICON.divisions}
        description="Teams of agents. Each division has its own manager, who only hands work to its team."
        actions={write === true ? newButton : write === false ? <ReadOnlyBadge /> : undefined}
      />
      <AgentNotice notice={notice} onClose={() => setNotice(null)} />
      {loading && !data && <p role="status" className="text-sm text-muted-foreground">Loading divisions…</p>}
      {error && !data && (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-tone-danger-fg">Could not load divisions: {error.message}<Button size="sm" variant="outline" onClick={reload}>Retry</Button></div>
      )}
      {data && (
        <>
          <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {data.items.map((d) => <li key={d.id} className="min-w-0"><DivisionCard division={d} limits={data.limits} running={rows ? runningFor(rows, d.agent) : undefined} /></li>)}
          </ul>
          {data.items.length === 1 && (
            <div className="flex flex-col items-start gap-3 rounded-lg border border-dashed p-6 text-sm text-muted-foreground">
              <p>{EMPTY}</p>
              {write === true && newButton}
            </div>
          )}
          {write === true && <DivisionCreate open={creating} data={data} onClose={() => setCreating(false)} onReload={reload} />}
        </>
      )}
    </div>
  );
}
