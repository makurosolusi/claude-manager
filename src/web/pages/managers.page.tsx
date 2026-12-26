import { useEffect, useState } from "react";
import { AutopilotPopover } from "@/components/managers.autopilot.tsx";
import { liveWorkers } from "@/components/managers.list.tsx";
import { NewManagerDialog } from "@/components/managers.new.dialog.tsx";
import { ManagersView } from "@/components/managers.view.tsx";
import { useWriteStatus } from "@/lib/agent.write.ts";
import { useContinue } from "@/lib/continue.session.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { HomeSeen, useHomeDetail } from "@/lib/home.workers.ts";
import { shouldAutoStart, startHostThen } from "@/lib/host.autostart.ts";
import { dismissHostWarning, ManagersApiError, startHost } from "@/lib/managers.client.ts";
import { keepManagers } from "@/lib/managers.list.shared.ts";
import { sortManagers } from "@/lib/managers.list.ts";
import { useManagersLive } from "@/lib/managers.live.ts";
import type { PageProps } from "@/lib/page.props.ts";
import { useBudget, useBudgetCtl } from "@/lib/smart.client.ts";
import { useManagersSocket } from "@/lib/use.managers.ts";

const open = (id: string) => { location.hash = hashHref(`/managers/${encodeURIComponent(id)}`); };

/** `#/managers`: the managers on this machine, live. Writes (start, continue, row actions) need an editable dashboard. */
export function ManagersPage({ since, range }: PageProps) {
  const socket = useManagersSocket();
  const live = useManagersLive(socket);
  useEffect(() => { if (live.read && live.data) keepManagers(live.data); }, [live.read, live.data]);
  // Workers of every running host manager, refetched on its events: the faces in rows, the summary and the peek.
  const up = sortManagers(live.data?.managers ?? []).filter((m) => m.status !== "suspended" && m.status !== "exited");
  const detail = useHomeDetail(socket, up, { workersOnly: true });
  const workersOf = Object.fromEntries(Object.entries(detail).map(([id, d]) => [id, d.workers]));
  const seen = {
    stale: !!live.data && live.read === false,
    unread: new Set(Object.entries(detail).filter(([, d]) => liveWorkers(d.before).length > 0).map(([id]) => id)),
    // A count of 0 in the list is an answer already.
    helpersOpen: up.some((m) => m.workers !== 0 && !detail[m.id]?.workers),
  };
  const write = useWriteStatus();
  const [dialog, setDialog] = useState<"new" | null>(null);
  const [hostBusy, setHostBusy] = useState(false);
  const cont = useContinue();
  const spend = useBudget();
  const budget = useBudgetCtl(spend);

  // Host down: with managers known, restart it once on our own. With none, just show the empty state: New manager starts the host.
  const hostDown = live.error instanceof ManagersApiError && live.error.startHost;
  const [startError, setStartError] = useState<string | null>(null);
  const [autoTried, setAutoTried] = useState(false);
  const canWrite = write.status === "write";
  const managerCount = live.data?.managers.length ?? 0;
  const stoppedByOwner = live.error instanceof ManagersApiError && live.error.stoppedByOwner;
  const auto = shouldAutoStart({ hostDown, canWrite, autoTried, managerCount: live.read ? managerCount : 0, stoppedByOwner }); // a list from before a reload starts nothing
  const restarting = hostBusy || auto;
  useEffect(() => {
    if (!hostDown) setAutoTried(false);
    else if (auto) {
      setAutoTried(true);
      void onStartHost();
    }
  }, [hostDown, auto]);

  const onStartHost = async (): Promise<boolean> => {
    setHostBusy(true);
    try {
      await startHost();
      setStartError(null);
      return true;
    } catch (err) {
      setStartError(err instanceof ManagersApiError ? err.serverMessage : (err as Error).message);
      return false;
    } finally {
      live.reload();
      setHostBusy(false);
    }
  };
  const onDismiss = (code: string) => void dismissHostWarning(code).then(live.reload, (err: unknown) => setStartError((err as Error).message));
  const afterHost = (fn: () => void) => void startHostThen(hostDown, onStartHost, fn);

  return (
    <div className="flex flex-col gap-4">
      <HomeSeen value={seen}><ManagersView
        live={live}
        canWrite={canWrite}
        readOnly={write.status === "read-only"}
        hostBusy={restarting}
        startError={startError}
        busyId={cont.busyId}
        otherFail={cont.fail}
        onStartHost={() => void onStartHost()}
        idle={managerCount === 0}
        onNew={() => afterHost(() => setDialog("new"))}
        onContinue={(o, opts) => afterHost(() => void cont.run(o, opts))}
        onDismiss={onDismiss}
        budget={budget}
        spentToday={spend.view?.state.spentTodayUsd}
        spendFailed={!!spend.error}
        spent={spend.view?.state.perManager}
        workersOf={workersOf}
        settings={<AutopilotPopover readOnly={write.status !== "write"} />}
      /></HomeSeen>
      <NewManagerDialog open={dialog === "new" && canWrite} onClose={() => setDialog(null)} managers={live.data?.managers ?? []} since={since} range={range} onStarted={(m) => open(m.id)} />
    </div>
  );
}
