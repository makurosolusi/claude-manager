import { useRef, useState } from "react";
import type { DivisionsResponse } from "../../server/divisions.types.ts";
import type { ManagersList } from "../../server/managers.types.ts";
import { AgentNotice } from "@/components/agent.notice.tsx";
import { ReadOnlyBadge } from "@/components/agent.readonly.tsx";
import { DivisionOverview } from "@/components/division.overview.tsx";
import { DivisionDanger, DivisionSettings } from "@/components/division.settings.tsx";
import { DivisionStart } from "@/components/division.start.tsx";
import { DivisionTeam } from "@/components/division.team.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useNotice, useWriteMode } from "@/lib/agent.write.ts";
import { useApi } from "@/lib/api.client.ts";
import { cn } from "@/lib/cn.ts";
import { divisionFailure, type DivisionWrite } from "@/lib/divisions.client.ts";
import { colorOf, iconOf, runningFor } from "@/lib/divisions.view.ts";
import { UI_ICON } from "@/lib/icon.map.ts";
import type { PageProps } from "@/lib/page.props.ts";

const BACK = "#/divisions";
const LINK = "inline-flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground max-sm:min-h-11";

function Skeleton() {
  return (
    <div role="status" aria-busy aria-label="Loading division" className="flex flex-col gap-4">
      <div className="h-11 w-1/2 animate-pulse rounded-sm bg-muted" />
      {[0, 1, 2].map((i) => <div key={i} className="h-32 animate-pulse rounded-lg bg-muted" />)}
    </div>
  );
}

/** One division: header with Start manager, overview, team, and (not Default) settings and the danger zone. */
export function DivisionDetailPage({ id, dataVersion }: Pick<PageProps, "dataVersion"> & { id: string }) {
  const [retry, setRetry] = useState(0);
  const reload = () => setRetry((n) => n + 1);
  const write = useWriteMode();
  const { data, error } = useApi<DivisionsResponse>("/api/divisions", {}, dataVersion + retry);
  const managers = useApi<ManagersList>("/api/managers", {}, dataVersion + retry);
  const path = `/divisions/${encodeURIComponent(id)}`;
  const [notice, setNotice] = useNotice(path, path);
  const [busy, setBusy] = useState(false);
  // Undo runs after later reloads: it must use the newest etag, not the one of the render that made the notice.
  const etag = useRef("");
  etag.current = data?.etag ?? "";

  const onWrite: DivisionWrite = async (work, ok) => {
    setBusy(true);
    try {
      const r = await work(etag.current);
      etag.current = r.etag;
      setNotice(ok(r));
      return true;
    } catch (err) {
      setNotice({ tone: "danger", text: divisionFailure(err).text });
      return false;
    } finally {
      setBusy(false);
      reload();
    }
  };

  const back = <a href={BACK} className={LINK}><UI_ICON.back aria-hidden className="size-4" />Divisions</a>;
  if (!data && error) {
    return (
      <div className="flex flex-col gap-4">{back}
        <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-tone-danger-fg">Could not load divisions: {error.message}<Button size="sm" variant="outline" onClick={reload}>Retry</Button></div>
      </div>
    );
  }
  if (!data) return <div className="flex flex-col gap-4">{back}<Skeleton /></div>;
  const d = data.items.find((x) => x.id === id);
  if (!d) {
    return <p className="p-6 text-center text-sm text-muted-foreground">Division "{id}" not found. <a href={BACK} className="underline max-sm:inline-flex max-sm:min-h-11 max-sm:items-center">Back to divisions</a></p>;
  }
  const Icon = iconOf(d);
  const editable = write === true && !d.implicit;
  const rows = managers.error ? null : managers.data?.managers;
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {back}
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <span aria-hidden className={cn("flex size-11 shrink-0 items-center justify-center rounded-full", colorOf(d))}><Icon className="size-5" /></span>
          <div className="flex min-w-0 flex-col gap-1">
            <h1 className="flex flex-wrap items-center gap-2 text-xl font-semibold break-words">{d.name}{d.implicit && <ToneBadge>Default</ToneBadge>}</h1>
            <p className="text-sm break-words text-muted-foreground">{d.purpose || "No purpose written yet."}</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {write === false && <ReadOnlyBadge />}
          <DivisionStart agent={d.agent} divisionName={d.name} projects={d.projects} />
        </div>
      </header>
      <AgentNotice notice={notice} onClose={() => setNotice(null)} />
      <DivisionOverview division={d} running={rows ? runningFor(rows, d.agent) : undefined} write={write === true} busy={busy} onWrite={onWrite} />
      <DivisionTeam division={d} data={data} editable={editable} busy={busy} onWrite={onWrite} />
      {editable && <DivisionSettings key={d.id} division={d} busy={busy} onWrite={onWrite} />}
      {editable && <DivisionDanger division={d} busy={busy} onWrite={onWrite} />}
    </div>
  );
}
