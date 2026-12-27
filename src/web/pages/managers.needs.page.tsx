import { useEffect, useMemo, useState } from "react";
import type { ManagerRow } from "../../server/managers.types.ts";
import { NeedsError } from "@/components/needs.host.down.tsx";
import { NeedsSection } from "@/components/needs.list.tsx";
import { NeedsView } from "@/components/needs.view.tsx";
import { ApprovalReadOnlyHint } from "@/components/approval.parts.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { useWriteMode } from "@/lib/agent.write.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { NEEDS_ICON } from "@/lib/icon.map.ts";
import { listManagers } from "@/lib/managers.client.ts";
import { useNeeds } from "@/lib/needs.store.ts";
import { groupPending, pendingId, type Pending } from "@/lib/needs.group.ts";
import { originOf } from "@/lib/need.origin.ts";
import { needsNote } from "@/lib/overview.suggest.ts";
import type { PageProps } from "@/lib/page.props.ts";
import { useDeviceNames, useInbox } from "@/lib/use.managers.ts";

/** Manager id → folder and name (the owner's, else call name and project) for group titles; `names` is absent until the list arrives. */
function useTitles() {
  const [titles, setTitles] = useState<{ cwds: Record<string, string>; names?: Record<string, string> }>({ cwds: {} });
  useEffect(() => {
    let alive = true;
    const put = (managers: readonly ManagerRow[]) => setTitles({ cwds: Object.fromEntries(managers.map((m) => [m.id, m.cwd])), names: Object.fromEntries(managers.map((m) => [m.id, m.name ?? originOf(m)])) });
    listManagers().then((r) => alive && put(r.managers), (e: unknown) => console.warn(`manager names unavailable: ${(e as Error).message}`));
    return () => { alive = false; };
  }, []);
  return titles;
}

/** Answered requests are a log, so they live on the Logs page. */
export function PastAnswersLink() {
  return <p className="text-sm text-muted-foreground">Past answers: <a className="inline-flex min-h-11 items-center underline underline-offset-4 lg:min-h-0" href={hashHref("/logs", { source: "answers" })}>View in Logs</a></p>;
}

/** `#/managers/needs-you`: every pending approval and policy request, grouped per manager, oldest first. */
export function NeedsYouPage(_props: PageProps) {
  const inbox = useInbox();
  const deviceNames = useDeviceNames();
  const { cwds, names } = useTitles();
  const write = useWriteMode();
  const [seen, setSeen] = useState<Pending[]>([]);
  const groups = useMemo(() => groupPending(inbox.approvals, inbox.requests, seen), [inbox.approvals, inbox.requests, seen]);
  // Remember everything shown (answered ones too) so a card the owner just answered collapses in place instead of vanishing.
  useEffect(() => {
    const all = groups.flatMap((g) => g.items);
    setSeen((prev) => (all.map((p) => pendingId(p) + (p.gone ? "!" : "")).join() === prev.map((p) => pendingId(p) + (p.gone ? "!" : "")).join() ? prev : all));
  }, [groups]);
  const needs = useNeeds();
  const { count } = needs;
  return (
    <>
      <PageHeader title="Needs you" icon={NEEDS_ICON} description={count ? `${count} waiting, oldest first.` : "What waits for your answer shows up here."} />
      {write === false && count === 0 && <ApprovalReadOnlyHint />}
      {inbox.error && <NeedsError error={inbox.error} canStart={write === true} />}
      {!inbox.loaded && !inbox.error && <p role="status" className="text-sm text-muted-foreground">Loading…</p>}
      {count === 0 && !needs.allClear && !inbox.error && <p role="status" className="text-sm text-muted-foreground">{needsNote(needs)}</p>}
      {inbox.loaded && (groups.length > 0 || needs.allClear) &&<NeedsView groups={groups} cwds={cwds} names={names} deviceNames={deviceNames} readOnly={write === false} />}
      <NeedsSection skipApprovals readOnly={write === false} />
      <PastAnswersLink />
    </>
  );
}
