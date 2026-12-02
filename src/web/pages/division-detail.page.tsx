import { useRef, useState } from "react";
import type { DivisionsResponse } from "../../server/divisions.types.ts";
import type { ManagersList } from "../../server/managers.types.ts";
import { AgentNotice } from "@/components/agent.notice.tsx";
import { DivisionDeleteDialog } from "@/components/division.delete.tsx";
import { DivisionHeader } from "@/components/division.header.tsx";
import { DivisionOverview } from "@/components/division.overview.tsx";
import { DivisionProjects } from "@/components/division.projects.tsx";
import { DivisionSettings } from "@/components/division.settings.tsx";
import { DivisionTeam } from "@/components/division.team.tsx";
import { Button } from "@/components/ui/button.tsx";
import { holdNotice, READ_ONLY_REASON, type Notice, useNotice, useWriteMode } from "@/lib/agent.write.ts";
import { useApi } from "@/lib/api.client.ts";
import { deleteDivision, divisionFailure, duplicateDivision, type DivisionWrite } from "@/lib/divisions.client.ts";
import { tabOf, type DivisionTab } from "@/lib/divisions.list.ts";
import { removePackDivision, removeText } from "@/lib/market.packs.ts";
import { managerRows, runningFor } from "@/lib/divisions.view.ts";
import { hashHref, parseHash } from "@/lib/hash.route.ts";
import { UI_ICON } from "@/lib/icon.map.ts";
import type { PageProps } from "@/lib/page.props.ts";

const BACK = "#/divisions";
const LINK = "inline-flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground max-sm:min-h-11";

/** Placeholder of the header, tabs and first cards while the division loads. */
export function DivisionSkeleton() {
  return (
    <div role="status" aria-busy aria-label="Loading division" className="flex flex-col gap-4">
      <div className="flex items-center gap-3"><div className="size-11 rounded-xl bg-muted motion-safe:animate-pulse" /><div className="h-6 w-48 rounded bg-muted motion-safe:animate-pulse" /></div>
      <div className="h-11 w-2/3 rounded bg-muted motion-safe:animate-pulse" />
      <div className="grid gap-3 sm:grid-cols-3">{[0, 1, 2].map((i) => <div key={i} className="h-28 rounded-lg bg-muted motion-safe:animate-pulse" />)}</div>
    </div>
  );
}

/** One division as tabs (Overview, Team, Projects, Settings) under a sticky header; the open tab lives in `?tab=`. */
export function DivisionDetailPage({ id, dataVersion }: Pick<PageProps, "dataVersion"> & { id: string }) {
  const [retry, setRetry] = useState(0);
  const reload = () => setRetry((n) => n + 1);
  const write = useWriteMode();
  const { data, error } = useApi<DivisionsResponse>("/api/divisions", {}, dataVersion + retry);
  const managers = useApi<ManagersList>("/api/managers", {}, dataVersion + retry);
  const path = `/divisions/${encodeURIComponent(id)}`;
  const [notice, setNotice] = useNotice(path, path);
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);
  // Undo runs after later reloads: it must use the newest etag, not the one of the render that made the notice.
  const etag = useRef("");
  etag.current = data?.etag ?? "";

  const onWrite: DivisionWrite = async <R extends { etag: string }>(work: (etag: string) => Promise<R>, ok: (r: R) => Notice) => {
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
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-lg border border-tone-danger-border bg-tone-danger-bg p-4 text-sm text-tone-danger-fg">Could not load divisions: {error.message}<Button size="sm" variant="outline" onClick={reload}>Try again</Button></div>
      </div>
    );
  }
  if (!data) return <div className="flex flex-col gap-4">{back}<DivisionSkeleton /></div>;
  const d = data.items.find((x) => x.id === id);
  if (!d) {
    return (
      <div className="flex flex-col items-center gap-3 p-8 text-center text-sm text-muted-foreground">
        <p><span className="block font-medium text-foreground">Division "{id}" not found</span>It may have been deleted in another tab or the CLI.</p>
        <a href={BACK} className="underline max-sm:inline-flex max-sm:min-h-11 max-sm:items-center">Back to divisions</a>
      </div>
    );
  }
  // The shell re-renders the page on every hash change, so the query is read straight from the hash.
  const tab = tabOf(parseHash(location.hash).params, d.implicit);
  const tabHref = (t: DivisionTab | string) => hashHref(path, { tab: t === "overview" ? undefined : t });
  const editable = write === true && !d.implicit;
  const rows = managerRows(managers);
  const duplicate = async () => {
    setBusy(true);
    try {
      await duplicateDivision(d, { items: data.items, etag: etag.current });
    } catch (err) {
      setNotice({ tone: "danger", text: divisionFailure(err).text });
      reload();
    } finally {
      setBusy(false);
    }
  };
  const remove = async (fireHired: boolean) => {
    let text = `${d.name} deleted.`;
    const ok = fireHired
      ? await onWrite((tag) => removePackDivision(d.id, true, tag), (r) => ({ tone: "success", text: (text = removeText(d.name, r)) }))
      : await onWrite((tag) => deleteDivision(d.id, tag), () => ({ tone: "success", text }));
    setDeleting(false);
    if (ok) {
      holdNotice({ tone: "success", text }, "/divisions");
      location.hash = BACK;
    }
  };

  return (
    <div className="flex min-w-0 flex-col gap-4">
      {back}
      <DivisionHeader division={d} running={rows ? runningFor(rows, d.agent) : undefined} tab={tab} tabHref={tabHref} write={write} busy={busy}
        onDuplicate={() => void duplicate()} onDelete={() => setDeleting(true)} />
      <AgentNotice notice={notice} onClose={() => setNotice(null)} />
      {tab === "overview" && <DivisionOverview division={d} limits={data.limits} managers={rows} tabHref={tabHref} />}
      {tab === "team" && <DivisionTeam division={d} data={data} editable={editable} busy={busy} onWrite={onWrite} />}
      {tab === "projects" && <DivisionProjects division={d} editable={write === true} busy={busy} onWrite={onWrite} />}
      {tab === "settings" && (editable
        ? <DivisionSettings key={d.id} division={d} otherNames={data.items.filter((x) => x.id !== d.id).map((x) => x.name)} busy={busy} onWrite={onWrite} onDelete={() => setDeleting(true)} />
        : write === false && <p className="text-sm text-muted-foreground">{READ_ONLY_REASON}</p>)}
      {editable && <DivisionDeleteDialog name={d.name} fromPack={!!d.pack} open={deleting} busy={busy} onCancel={() => setDeleting(false)} onConfirm={(fire) => void remove(fire)} />}
    </div>
  );
}
