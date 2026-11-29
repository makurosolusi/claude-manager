import { useEffect, useMemo, useState } from "react";
import { Inbox } from "lucide-react";
import { NeedsError } from "@/components/needs.host.down.tsx";
import { NeedsHistory } from "@/components/needs.history.tsx";
import { NeedsView } from "@/components/needs.view.tsx";
import { ApprovalReadOnlyHint } from "@/components/approval.parts.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { useWriteMode } from "@/lib/agent.write.ts";
import { listManagers } from "@/lib/managers.client.ts";
import { groupPending, pendingId, type Pending } from "@/lib/needs.group.ts";
import type { PageProps } from "@/lib/page.props.ts";
import { useDeviceNames, useInbox } from "@/lib/use.managers.ts";

/** Manager id → cwd for group titles; empty when the host can't be asked (the ids are shown instead). */
function useCwds(): Record<string, string> {
  const [cwds, setCwds] = useState<Record<string, string>>({});
  useEffect(() => {
    let alive = true;
    listManagers().then((r) => alive && setCwds(Object.fromEntries(r.managers.map((m) => [m.id, m.cwd]))), (e: unknown) => console.warn(`manager names unavailable: ${(e as Error).message}`));
    return () => { alive = false; };
  }, []);
  return cwds;
}

/** `#/managers/needs-you`: every pending approval and policy request, grouped per manager, oldest first, plus History. */
export function NeedsYouPage(_props: PageProps) {
  const inbox = useInbox();
  const deviceNames = useDeviceNames();
  const cwds = useCwds();
  const write = useWriteMode();
  const [seen, setSeen] = useState<Pending[]>([]);
  const groups = useMemo(() => groupPending(inbox.approvals, inbox.requests, seen), [inbox.approvals, inbox.requests, seen]);
  // Remember everything shown (answered ones too) so a card the owner just answered collapses in place instead of vanishing.
  useEffect(() => {
    const all = groups.flatMap((g) => g.items);
    setSeen((prev) => (all.map((p) => pendingId(p) + (p.gone ? "!" : "")).join() === prev.map((p) => pendingId(p) + (p.gone ? "!" : "")).join() ? prev : all));
  }, [groups]);
  const count = groups.reduce((n, g) => n + g.items.filter((p) => !p.gone).length, 0);
  return (
    <>
      <PageHeader title="Needs you" icon={Inbox} description={count ? `${count} waiting, oldest first.` : "Approvals and policy requests from your managers show up here."} />
      {write === false && count === 0 && <ApprovalReadOnlyHint />}
      {inbox.error && <NeedsError error={inbox.error} canStart={write === true} />}
      {!inbox.loaded && !inbox.error && <p role="status" className="text-sm text-muted-foreground">Loading…</p>}
      {inbox.loaded && <NeedsView groups={groups} cwds={cwds} deviceNames={deviceNames} readOnly={write === false} />}
      <NeedsHistory requests={inbox.requests} names={deviceNames} />
    </>
  );
}
