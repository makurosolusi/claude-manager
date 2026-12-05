import { useMemo, useState } from "react";
import type { Overview } from "../../server/dashboard.types.ts";
import type { AuditResponse } from "../../server/policy.types.ts";
import type { BudgetView } from "../../server/smart.budget.api.ts";
import { CARDS_MAX, HomeView } from "@/components/home.view.tsx";
import { FEED_SIZE } from "@/components/home.feed.tsx";
import { useWriteStatus } from "@/lib/agent.write.ts";
import { useApi } from "@/lib/api.client.ts";
import { isFirstRun } from "@/lib/home.draft.ts";
import { useHomeDetail } from "@/lib/home.workers.ts";
import { ManagersApiError, startHost } from "@/lib/managers.client.ts";
import { sortManagers } from "@/lib/managers.list.ts";
import { useManagersLive } from "@/lib/managers.live.ts";
import { sinceFor } from "@/lib/range.ts";
import { refreshInbox, useDeviceNames, useInbox, useManagersSocket } from "@/lib/use.managers.ts";

/** `#/`: who works, what waits for you, what happened. Chatting lives in Workspace. It never starts the host on its own, only on a button. */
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

  const [hostBusy, setHostBusy] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const onStartHost = async () => {
    setHostBusy(true);
    try {
      await startHost();
      setStartError(null);
    } catch (err) {
      setStartError(err instanceof ManagersApiError ? err.serverMessage : (err as Error).message);
    } finally {
      live.reload();
      setHostBusy(false);
    }
  };

  return (
    <HomeView live={live} detail={detail} approvals={inbox.approvals} requests={inbox.requests} inboxKnown={inbox.loaded && !inbox.error} deviceNames={deviceNames} budget={budget?.state} firstRun={firstRun}
      canWrite={canWrite} hostBusy={hostBusy} startError={startError} feed={feed} usage={usage?.total} onStartHost={() => void onStartHost()} onAnswered={refreshInbox} />
  );
}
