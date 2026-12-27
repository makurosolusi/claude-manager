import { useEffect } from "react";
import { showsHistory, useSessionActions } from "@/components/manager.session.actions.tsx";
import { useCatchUp } from "@/components/manager.session.catchup.tsx";
import { useHoldChat } from "@/components/manager.session.held.ts";
import { OutsideSessionView } from "@/components/manager.session.outside.tsx";
import { useManagerSession } from "@/components/manager.session.state.tsx";
import { HostDown, LoadError, NotFound, ReconnectingBanner, SessionSkeleton } from "@/components/manager.session.states.tsx";
import { ManagerSessionView } from "@/components/manager.session.view.tsx";
import { useWriteMode } from "@/lib/agent.write.ts";
import { useChatSign } from "@/lib/line.sign.ts";
import type { PageProps } from "@/lib/page.props.ts";
import { useSessionSmart } from "@/lib/smart.client.ts";
import { useStickToEnd } from "@/lib/stick.bottom.use.ts";
import { useDeviceNames, useInbox } from "@/lib/use.managers.ts";

function Session({ id }: { id: string }) {
  const s = useManagerSession(id);
  const act = useSessionActions(id);
  useHoldChat(id, s.view, act.earlier.items);
  const scroll = useStickToEnd(s.view.chat.messages.length);
  const catching = useCatchUp(s, act, scroll);
  const inbox = useInbox();
  const deviceNames = useDeviceNames();
  // Same rule as the shared cards: only a confirmed read-only dashboard hides the owner controls.
  const readOnly = useWriteMode() === false;
  const requests = inbox.requests.filter((r) => r.managerId === id);
  const smart = useSessionSmart(id);
  const history = showsHistory({ ready: s.load.state === "ready", hasTranscript: !!s.manager?.transcriptPath, messages: s.view.chat.messages.length, earlier: act.earlier });
  useEffect(() => { if (history) act.actions.loadEarlier(); }, [history]);
  const sign = useChatSign(s.reconnecting);

  switch (s.load.state) {
    // Its read waits for the line; the top bar leaves the sign to this page.
    case "loading": return <>{sign &&<ReconnectingBanner />}<SessionSkeleton /></>;
    case "not-found": return <NotFound />;
    case "outside": return <OutsideSessionView id={id} readOnly={readOnly} />;
    case "host-down": return <HostDown cause={s.load.cause} stoppedByOwner={s.load.stoppedByOwner} canStart={!readOnly} onStarted={s.reload} />;
    case "error": return <LoadError message={s.load.message} onRetry={s.reload} />;
  }
  if (!s.manager) return <SessionSkeleton />;
  // Only the kept rows are on the page and the host is down: the card that starts it, not a failed read.
  if (s.view.kept && s.problem?.state === "host-down") return <HostDown cause={s.problem.cause} stoppedByOwner={s.problem.stoppedByOwner} canStart={!readOnly} onStarted={s.reload} />;
  const why = s.problem?.state === "error" ? s.problem.message : s.problem?.state === "host-down" ? s.problem.cause : null;
  return (
    <ManagerSessionView
      manager={s.manager}
      view={catching.checking === "stale" ? { ...s.view, chat: { ...s.view.chat, turn: "idle" } } : s.view}
      checking={catching.checking}
      scroll={scroll}
      failed={why ? { why, retry: s.reload } : catching.error ? { why: catching.error, retry: catching.retry } : null}
      onWorkers={s.setWorkers}
      health={s.health}
      approvals={s.approvals}
      requests={requests}
      deviceNames={deviceNames}
      readOnly={readOnly}
      reconnecting={sign}
      pending={act.pending}
      earlier={act.earlier}
      // Held as idle it may be working: the header's Stop, which asks first only then, waits too.
      busy={act.busy ?? (catching.checking === "stale" ? "stop" : null)}
      error={act.error}
      switchBlock={act.switchBlock}
      note={act.note}
      // A turn held from before the last read may be over: Stop does nothing until the chat is read.
      actions={s.fresh ? act.actions : { ...act.actions, interrupt: () => {}, stop: () => {} }}
      smart={smart}
    />
  );
}

/** `#/managers/<id>`: one manager's chat. Keyed by id so switching managers starts from a clean state. */
export function ManagerSessionPage({ id }: PageProps & { id: string }) {
  return <Session key={id} id={id} />;
}
