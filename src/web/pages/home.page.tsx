import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import type { Overview, ProjectsResponse } from "../../server/dashboard.types.ts";
import type { AuditResponse } from "../../server/policy.types.ts";
import type { BudgetView } from "../../server/smart.budget.api.ts";
import { CARDS_MAX, HomeView } from "@/components/home.view.tsx";
import { FEED_SIZE } from "@/components/home.feed.tsx";
import { useWriteStatus } from "@/lib/agent.write.ts";
import { useApi } from "@/lib/api.client.ts";
import { deliver, draftTargets, isFirstRun, NEW, reduceDraft, rememberDraft, restoreDraft, targetNames } from "@/lib/home.draft.ts";
import { useHomeDetail } from "@/lib/home.workers.ts";
import { ManagersApiError, startHost } from "@/lib/managers.client.ts";
import { sortManagers } from "@/lib/managers.list.ts";
import { useManagersLive } from "@/lib/managers.live.ts";
import { sinceFor } from "@/lib/range.ts";
import { refreshInbox, useDeviceNames, useInbox, useManagersSocket } from "@/lib/use.managers.ts";

const FOLDER_CHOICES = 30;

/** `#/`: give a manager an order and see the rest at a glance. It never starts the host on its own, only on a button. */
export function HomePage({ dataVersion }: { dataVersion: number }) {
  const socket = useManagersSocket();
  const live = useManagersLive(socket);
  const inbox = useInbox();
  const deviceNames = useDeviceNames();
  const canWrite = useWriteStatus().status === "write";
  const rows = sortManagers(live.data?.managers ?? []);
  const detail = useHomeDetail(socket, rows.slice(0, CARDS_MAX));
  const all = useMemo(() => sinceFor("all"), []);
  const day = useMemo(() => sinceFor("24h"), [dataVersion]);
  const budget = useApi<BudgetView>("/api/budget", {}, dataVersion).data;
  const feed = useApi<AuditResponse>("/api/policy/audit", { since: all, size: FEED_SIZE }, dataVersion);
  const usage = useApi<Overview>("/api/overview", { since: day, range: "24h" }, dataVersion).data;
  const firstRun = isFirstRun(live.data, live.error, budget?.state.perManager);
  const [draft, dispatch] = useReducer(reduceDraft, undefined, restoreDraft);
  useEffect(() => rememberDraft(draft), [draft]);
  const projects = useApi<ProjectsResponse>(draft.target === NEW ? "/api/projects" : null, { since: all, range: "all", page: 1, pageSize: FOLDER_CHOICES }, dataVersion).data;

  const down = live.error instanceof ManagersApiError && live.error.startHost;
  const ids = rows.filter((m) => !m.cwdMissing).map((m) => m.id).join(",");
  const known = live.data !== undefined && !down;
  // Only a list that really loaded may set or clear the target.
  useEffect(() => { if (known || firstRun) dispatch({ type: "targets", ids: ids ? ids.split(",") : [] }); }, [known, firstRun, ids, draft.busy, draft.text === ""]);

  const [hostBusy, setHostBusy] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  /** null = started, else why not. */
  const onStartHost = async (): Promise<string | null> => {
    setHostBusy(true);
    try {
      await startHost();
      setStartError(null);
      return null;
    } catch (err) {
      const why = err instanceof ManagersApiError ? err.serverMessage : (err as Error).message;
      setStartError(why);
      return why;
    } finally {
      live.reload();
      setHostBusy(false);
    }
  };

  // One delivery at a time: a second Enter before the re-render must not send the order twice.
  const sending = useRef(false);
  const onSend = async () => {
    if (sending.current) return;
    sending.current = true;
    const names = targetNames(draftTargets(rows, draft));
    try {
      if (firstRun) {
        dispatch({ type: "sending" });
        const why = await onStartHost();
        if (why !== null) return dispatch({ type: "failed", error: `Couldn't start the host. ${why.replace(/\.$/, "")}. Your text is kept. Try again.` });
      }
      await deliver(draft, (id) => names[id] ?? id, (a) => { dispatch(a); if (a.type === "started" || a.type === "failed") live.reload(); });
    } finally {
      sending.current = false;
    }
  };

  return (
    <HomeView live={live} detail={detail} approvals={inbox.approvals} requests={inbox.requests} inboxKnown={inbox.loaded && !inbox.error} deviceNames={deviceNames} budget={budget?.state} firstRun={firstRun}
      canWrite={canWrite} hostBusy={hostBusy} startError={startError} draft={draft} dispatch={dispatch}
      folders={(projects?.items ?? []).filter((p) => p.kind !== "temp").map((p) => ({ path: p.project, label: p.path_display }))}
      feed={feed} usage={usage?.total} onStartHost={() => void onStartHost()} onSend={() => void onSend()} onAnswered={refreshInbox} />
  );
}
