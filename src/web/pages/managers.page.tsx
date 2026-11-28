import { useEffect, useState } from "react";
import type { OutsideSession } from "../../managers/outside.sessions.ts";
import { DevicesDialog } from "@/components/devices.dialog.tsx";
import { NewManagerDialog } from "@/components/managers.new.dialog.tsx";
import { ManagersView } from "@/components/managers.view.tsx";
import { ViewSwitch } from "@/components/managers.switch.tsx";
import { useWriteStatus } from "@/lib/agent.write.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { ManagersApiError, recover, startHost, startManager } from "@/lib/managers.client.ts";
import { useManagersLive } from "@/lib/managers.live.ts";
import type { PageProps } from "@/lib/page.props.ts";
import { refreshInbox, useDeviceNames, useInbox, useManagersSocket } from "@/lib/use.managers.ts";

const open = (id: string) => { location.hash = hashHref(`/managers/${encodeURIComponent(id)}`); };

/** `#/managers`: the managers on this machine, live. Writes (start, continue, devices) need an editable dashboard. */
export function ManagersPage({ since, range }: PageProps) {
  const live = useManagersLive(useManagersSocket());
  const inbox = useInbox();
  const deviceNames = useDeviceNames();
  const write = useWriteStatus();
  const [dialog, setDialog] = useState<"new" | "devices" | null>(null);
  const [hostBusy, setHostBusy] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [otherError, setOtherError] = useState<string | null>(null);

  // Host down: restart it once on our own; only when that fails does the panel show the cause and Start host.
  const hostDown = live.error instanceof ManagersApiError && live.error.startHost;
  const [startError, setStartError] = useState<string | null>(null);
  const [autoTried, setAutoTried] = useState(false);
  const canWrite = write.status === "write";
  const restarting = hostBusy || (hostDown && canWrite && !autoTried);
  useEffect(() => {
    if (!hostDown) setAutoTried(false);
    else if (canWrite && !autoTried) {
      setAutoTried(true);
      void onStartHost();
    }
  }, [hostDown, canWrite, autoTried]);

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

  // "Continue here": a plain resume when the session allows it, otherwise a fresh manager in the same folder.
  const onContinue = async (o: OutsideSession, how: "resume" | "fork") => {
    setBusyId(o.sessionId);
    setOtherError(null);
    try {
      if (how === "resume") await recover(o.sessionId, "resume");
      else if (o.cwd) await startManager({ cwd: o.cwd, separate: true });
      else throw new Error("This session has no known folder to continue in.");
      open(o.sessionId);
    } catch (err) {
      setOtherError(`Couldn't continue the session. ${(err as Error).message}`);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <ViewSwitch active="managers" />
      <ManagersView
        live={live}
        approvals={inbox.approvals}
        requests={inbox.requests}
        deviceNames={deviceNames}
        canWrite={canWrite}
        readOnly={write.status === "read-only"}
        hostBusy={restarting}
        startError={startError}
        busyId={busyId}
        otherError={otherError}
        onStartHost={() => void onStartHost()}
        onNew={() => setDialog("new")}
        onDevices={() => setDialog("devices")}
        onContinue={(o, how) => void onContinue(o, how)}
        onAnswered={refreshInbox}
      />
      <NewManagerDialog open={dialog === "new"} onClose={() => setDialog(null)} managers={live.data?.managers ?? []} since={since} range={range} onStarted={(m) => open(m.id)} />
      <DevicesDialog open={dialog === "devices"} onClose={() => setDialog(null)} canWrite={canWrite} />
    </div>
  );
}
