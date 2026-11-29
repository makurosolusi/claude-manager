import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Approval } from "../../host/approvals.ts";
import type { ManagerRecord } from "../../host/host.types.ts";
import type { HealthItem } from "../../server/managers.types.ts";
import type { WorkerView } from "../../host/workers.types.ts";
import type { RequestView } from "../../server/policy.requests.api.ts";
import { RUN_HINT } from "@/components/approval.parts.tsx";
import { Composer } from "@/components/manager.chat.composer.tsx";
import { MessageList, SystemRow } from "@/components/manager.chat.list.tsx";
import type { Earlier, PendingSend, SessionActions, SwitchBlock } from "@/components/manager.session.actions.tsx";
import { AnsweredCards, PinnedCards } from "@/components/manager.session.cards.tsx";
import { SessionHeader } from "@/components/manager.session.header.tsx";
import { HealthStrip } from "@/components/manager.session.health.tsx";
import { crashMaxOf, systemRows, type ChatView } from "@/components/manager.session.model.tsx";
import { railProps } from "@/components/manager.session.rail.props.ts";
import { ReconnectingBanner } from "@/components/manager.session.states.tsx";
import { SwitchAnyway } from "@/components/manager.session.switch.tsx";
import { WorkersRail, WorkersSheet } from "@/components/manager.session.workers.tsx";
import { ManagerTerminalView } from "@/components/manager.terminal.view.tsx";
import { planMessageId } from "@/lib/approval.summary.ts";
import type { SessionSmart } from "@/lib/smart.client.ts";

/**
 * Full screen below 1024px (dvh, so the phone keyboard and browser bars are accounted for). Above, a panel sized so shell header (3rem),
 * main padding (3rem) and footer (~3.5rem) still fit: the page itself never scrolls, so the session header can't slide under the shell's.
 */
export const SESSION_FRAME = "fixed inset-0 z-30 flex h-dvh flex-col bg-background lg:static lg:z-auto lg:h-[calc(100dvh-9.5rem)] lg:min-h-96 lg:overflow-hidden lg:rounded-lg lg:border";
/** Center column width (spec §13.2: chat ≤ 760 px). */
export const CHAT_COLUMN = "mx-auto w-full max-w-[760px] px-4";
/** Distance from the bottom, in px, within which new content keeps the chat scrolled to the end. */
const STICK_PX = 80;

/** Keeps a scroll box pinned to its end while the reader is at the end; leaves it alone once they scroll up. */
export function useStickToEnd() {
  const ref = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  // Every render: new events, cards and pending sends all re-render; a no-op while the reader is scrolled up.
  useEffect(() => {
    const el = ref.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  });
  const onScroll = () => {
    const el = ref.current;
    if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_PX;
  };
  return { ref, onScroll };
}

export interface SessionViewProps {
  manager: ManagerRecord;
  view: ChatView;
  health: HealthItem[];
  approvals: Approval[];
  requests: RequestView[];
  deviceNames: Record<string, string>;
  /** The dashboard is read-only: no owner buttons, a CLI hint instead of the composer. */
  readOnly: boolean;
  reconnecting: boolean;
  pending: PendingSend[];
  earlier: Earlier;
  /** Replaces the worker list the rail shows (action results and live refetches). */
  onWorkers?: (list: WorkerView[]) => void;
  busy: string | null;
  error: string | null;
  /** A mode switch refused because the manager is working: shown with Switch anyway. */
  switchBlock?: SwitchBlock | null;
  /** Short result line, e.g. "Queued" after Checkpoint now. */
  note?: string | null;
  actions: SessionActions;
  /** Budget bar and model switch; the page owns the data, tests omit it. */
  smart?: SessionSmart;
}

/** The session view (spec §13.2): header, health, chat with inline cards, pinned pending cards, composer, workers rail. */
export function ManagerSessionView(p: SessionViewProps) {
  const { manager: m, view, actions: a } = p;
  const scroll = useStickToEnd();
  // An example prompt from the empty chat: the composer takes it as its text.
  const [fill, setFill] = useState<{ text: string; n: number }>();
  const running = view.chat.turn === "running" || m.status === "working" || m.status === "stuck";
  const sending = p.pending.some((x) => !x.error && !(x.uuid && view.chat.messages.some((msg) => msg.id === x.uuid)));
  const cards = { approvals: p.approvals, requests: p.requests, deviceNames: p.deviceNames, readOnly: p.readOnly };
  const after: ReactNode = (
    <>
      {systemRows(m, crashMaxOf(m), view.chat.messages.flatMap((x) => (x.system ? [x.system] : []))).map((r) => <SystemRow key={r.key} text={r.text} />)}
      <AnsweredCards {...cards} />
    </>
  );
  const workers = railProps(m, view, p, a);
  const terminal = m.mode === "terminal";
  const hasPending = p.approvals.some((x) => x.status === "pending") || p.requests.some((x) => x.status === "pending");
  return (
    <div className={SESSION_FRAME}>
      <SessionHeader
        manager={m}
        costUsd={view.chat.costUsd}
        contextPct={view.chat.contextPct}
        chat={view.chat}
        smart={p.smart}
        running={running}
        readOnly={p.readOnly}
        busy={p.busy}
        onInterrupt={a.interrupt} onStop={a.stop} workers={view.workerViews?.filter((w) => w.status === "running").length ?? 0} onResume={() => a.recover("resume")} onPin={a.pin} onRename={a.rename} onForget={a.forget} onMode={a.mode}
        extra={<WorkersSheet {...workers} />}
      />
      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
          {/* Strips live in this column, not above the rail: one arriving mid-click moved the rail tabs and lost the click (backlog d). */}
          {p.reconnecting && <ReconnectingBanner />}
          {p.note && <p role="status" className="border-b px-4 py-1.5 text-xs break-words text-muted-foreground">{p.note}</p>}
          <HealthStrip health={p.health} readOnly={p.readOnly} busy={p.busy === "recover" || p.busy === "checkpoint"} handlers={a} />
          {p.error && <p role="alert" className="border-b px-4 py-1.5 text-xs break-words text-tone-danger-fg">{p.error}</p>}
          {p.switchBlock && !p.readOnly && <SwitchAnyway block={p.switchBlock} busy={p.busy === "mode"} onForce={(mode) => a.mode(mode, true)} />}
          {terminal ? (
            <ManagerTerminalView managerId={m.id} readOnly={p.readOnly} deviceNames={p.deviceNames} />
          ) : (
            <div ref={scroll.ref} onScroll={scroll.onScroll} className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain">
              <div className={`${CHAT_COLUMN} py-4`}>
                <MessageList view={view} earlier={p.earlier} onLoadEarlier={a.loadEarlier} pending={p.pending} onDismissPending={a.dismissPending} after={after} hasTranscript={m.transcriptPath !== null} readOnly={p.readOnly} onPrompt={(text) => setFill((f) => ({ text, n: (f?.n ?? 0) + 1 }))} />
              </div>
            </div>
          )}
          {/* Terminal mode has no composer: the bar shows only for pending cards (relayed tool prompts can be answered here). */}
          {(!terminal || hasPending) && (
            <div className="border-t bg-background pb-[env(safe-area-inset-bottom)]">
              <div className={`${CHAT_COLUMN} flex flex-col gap-2 py-2`}>
                <PinnedCards {...cards} planId={planMessageId(view.chat.messages)} />
                {terminal ? null : p.readOnly ? (
                  <p className="py-1 text-sm text-muted-foreground">Read-only dashboard. Continue this manager from the terminal: <code className="font-mono">{RUN_HINT}</code></p>
                ) : (
                  <Composer onSend={a.send} sending={sending} fill={fill} />
                )}
              </div>
            </div>
          )}
        </div>
        <WorkersRail {...workers} />
      </div>
    </div>
  );
}
