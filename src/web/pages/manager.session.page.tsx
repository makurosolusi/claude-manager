import { useEffect } from "react";
import { showsHistory, useSessionActions } from "@/components/manager.session.actions.tsx";
import { OutsideSessionView } from "@/components/manager.session.outside.tsx";
import { useManagerSession } from "@/components/manager.session.state.tsx";
import { HostDown, LoadError, NotFound, SessionSkeleton } from "@/components/manager.session.states.tsx";
import { ManagerSessionView } from "@/components/manager.session.view.tsx";
import { useWriteMode } from "@/lib/agent.write.ts";
import type { PageProps } from "@/lib/page.props.ts";
import { useSessionSmart } from "@/lib/smart.client.ts";
import { useDeviceNames, useInbox } from "@/lib/use.managers.ts";

function Session({ id }: { id: string }) {
  const s = useManagerSession(id);
  const act = useSessionActions(id);
  const inbox = useInbox();
  const deviceNames = useDeviceNames();
  // Same rule as the shared cards: only a confirmed read-only dashboard hides the owner controls.
  const readOnly = useWriteMode() === false;
  const requests = inbox.requests.filter((r) => r.managerId === id);
  const smart = useSessionSmart(id);
  const history = showsHistory({ ready: s.load.state === "ready", hasTranscript: !!s.manager?.transcriptPath, messages: s.view.chat.messages.length, earlier: act.earlier });
  useEffect(() => { if (history) act.actions.loadEarlier(); }, [history]);

  switch (s.load.state) {
    case "loading": return <SessionSkeleton />;
    case "not-found": return <NotFound />;
    case "outside": return <OutsideSessionView id={id} readOnly={readOnly} />;
    case "host-down": return <HostDown cause={s.load.cause} stoppedByOwner={s.load.stoppedByOwner} canStart={!readOnly} onStarted={s.reload} />;
    case "error": return <LoadError message={s.load.message} onRetry={s.reload} />;
  }
  if (!s.manager) return <SessionSkeleton />;
  return (
    <ManagerSessionView
      manager={s.manager}
      view={s.view}
      onWorkers={s.setWorkers}
      health={s.health}
      approvals={s.approvals}
      requests={requests}
      deviceNames={deviceNames}
      readOnly={readOnly}
      reconnecting={s.reconnecting}
      pending={act.pending}
      earlier={act.earlier}
      busy={act.busy}
      error={act.error}
      switchBlock={act.switchBlock}
      note={act.note}
      actions={act.actions}
      smart={smart}
    />
  );
}

/** `#/managers/<id>`: one manager's chat. Keyed by id so switching managers starts from a clean state. */
export function ManagerSessionPage({ id }: PageProps & { id: string }) {
  return <Session key={id} id={id} />;
}
