import { CircleAlert } from "lucide-react";
import { useRef, useState } from "react";
import { words } from "../../lang/lang.ts";
import type { Checking } from "@/components/approval.parts.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Strip } from "@/components/workspace.states.tsx";
import type { useStickToEnd } from "@/lib/stick.bottom.use.ts";
import type { Approval } from "../../host/approvals.ts";
import type { ManagerRecord } from "../../host/host.types.ts";
import type { HealthItem } from "../../server/managers.types.ts";
import type { WorkerView } from "../../host/workers.types.ts";
import type { RequestView } from "../../server/policy.requests.api.ts";
import { AbilitiesPanel } from "@/components/manager.abilities.tsx";
import type { Earlier, PendingSend, SessionActions, SwitchBlock } from "@/components/manager.session.actions.tsx";
import { BrainPanel } from "@/components/manager.session.brain.tsx";
import { SessionChat, type Fill } from "@/components/manager.session.chat.tsx";
import { SessionHeader } from "@/components/manager.session.header.tsx";
import { HealthStrip } from "@/components/manager.session.health.tsx";
import type { ChatView } from "@/components/manager.session.model.tsx";
import { panelProps } from "@/components/manager.session.rail.props.ts";
import { ReconnectingBanner } from "@/components/manager.session.states.tsx";
import { SwitchAnyway } from "@/components/manager.session.switch.tsx";
import { panelId, SessionTabs, tabId, useSessionTab } from "@/components/manager.session.tabs.tsx";
import { TeamPanel } from "@/components/manager.team.tsx";
import { TimelinePanel } from "@/components/manager.timeline.tsx";
import { cn } from "@/lib/cn.ts";
import { useClosedHealth } from "@/lib/health.closed.ts";
import type { SessionSmart } from "@/lib/smart.client.ts";
import { Z } from "@/lib/layers.ts";

export { CHAT_COLUMN } from "@/components/manager.session.chat.tsx";
const SAY = words(
  { unread: "Could not read what is new. What you see may be out of date.", retry: "Try again" },
  { unread: "Yang baru belum bisa dibaca. Yang Anda lihat mungkin sudah lama.", retry: "Coba lagi" },
);
/**
 * Full screen below 1024px (dvh, so the phone keyboard and browser bars are accounted for). Above, a panel sized so shell header (3rem),
 * main padding (3rem) and footer (~3.5rem) still fit: the page itself never scrolls, so the session header can't slide under the shell's.
 * `lg:relative`, not static: an `sr-only` (absolute) label in the scrolled panel is clipped by this overflow only when the frame is its
 * containing block; otherwise it sits below the fold and stretches the window into an empty band under the shell (T-407).
 */
export const SESSION_FRAME = `fixed inset-0 ${Z.nav} flex h-dvh flex-col bg-background lg:relative lg:z-auto lg:h-[calc(100dvh-9.5rem-var(--status-bar))] lg:min-h-96 lg:overflow-hidden lg:rounded-lg lg:border`;
const SIDE = "lg:w-[420px] lg:flex-none";
const MAIN = "lg:flex-1";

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
  /** Replaces the worker list the Team tab shows (action results and live refetches). */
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
  /** Set until the chat was read again; `stale` also stops it reading as running. */
  checking?: Checking;
  /** The chat's scroll, when the page needs it too (to keep the reader's place while catching up). */
  scroll?: ReturnType<typeof useStickToEnd>;
  /** A read of a chat already on the page failed. */
  failed?: { why: string; retry: () => void } | null;
}

/**
 * The manager page: header, tabs, and two regions that are each in the tree once. From 1024px the chat is the right column and the
 * tab's panel the main area (terminal mode swaps them: a terminal needs the width). Below, one shows at a time; the chat stays
 * mounted behind a panel, so its draft and the terminal's one subscription survive a tab change.
 */
export function ManagerSessionView(p: SessionViewProps) {
  const { manager: m, view, actions: a } = p;
  const tabs = useSessionTab();
  const { tab, wide } = tabs;
  const [fill, setFill] = useState<Fill>();
  const closed = useClosedHealth(m.id, p.health);
  const chat = useRef<HTMLDivElement>(null);
  const terminal = m.mode === "terminal";
  const put = (text: string) => setFill((f) => ({ text, n: (f?.n ?? 0) + 1 }));
  // Filling replaces the box's text, so what the owner already typed goes in front.
  const prefill = (text: string) => {
    const draft = chat.current?.querySelector("textarea")?.value.trimEnd();
    put(draft ? `${draft}\n${text}` : text);
    if (!wide) tabs.setTab("chat");
  };
  const props = panelProps(p, terminal || p.readOnly ? undefined : prefill);
  const running = p.checking !== "stale" && (view.chat.turn === "running" || m.status === "working" || m.status === "stuck");
  const waiting = [...p.approvals, ...p.requests].filter((x) => x.status === "pending").length;
  const chatHidden = !wide && tab !== "chat";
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
      />
      <SessionTabs {...tabs} terminal={terminal} waiting={waiting} />
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        {tab !== "chat" && (
          <div key="panel" role="tabpanel" id={panelId(tab)} aria-labelledby={tabId(tab)} tabIndex={0} className={cn("min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto outline-hidden focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring", terminal ? `${SIDE} lg:border-l` : MAIN)}>
            {tab === "team" && <TeamPanel {...props.team} />}
            {tab === "timeline" && <TimelinePanel {...props.timeline} />}
            {tab === "memory" && <BrainPanel {...props.memory} />}
            {tab === "abilities" && <AbilitiesPanel {...props.abilities} />}
          </div>
        )}
        <div key="conversation" className={cn("flex min-h-0 min-w-0 flex-col max-lg:order-first", chatHidden ? "flex-none" : "flex-1", terminal ? `${MAIN} lg:order-first` : `${SIDE} lg:border-l`)}>
          {/* Strips live in this column: one arriving mid-click never moves the tabs or the panel beside it (backlog d). */}
          {p.reconnecting && <ReconnectingBanner />}
          {p.note && <p role="status" className="border-b px-4 py-1.5 text-xs break-words text-muted-foreground">{p.note}</p>}
          {p.failed && <div className="p-2"><Strip tone="warning" icon={CircleAlert} role="alert" action={<Button size="sm" variant="outline" onClick={p.failed.retry} className="max-sm:min-h-11">{SAY().retry}</Button>}><span title={p.failed.why}>{SAY().unread}</span></Strip></div>}
          <HealthStrip health={p.health.filter(closed.shows)} readOnly={p.readOnly} busy={p.busy === "recover" || p.busy === "checkpoint"} handlers={a} onClose={closed.close} />
          {p.error && <p role="alert" className="border-b px-4 py-1.5 text-xs break-words text-tone-danger-fg">{p.error}</p>}
          {p.switchBlock && !p.readOnly && <SwitchAnyway block={p.switchBlock} busy={p.busy === "mode"} onForce={(mode) => a.mode(mode, true)} />}
          <div ref={chat} data-region="chat" {...(wide ? {} : { role: "tabpanel", id: panelId("chat"), "aria-labelledby": tabId("chat") })} className={chatHidden ? "hidden" : "flex min-h-0 flex-1 flex-col"}>
            <SessionChat p={p} fill={fill} onPrompt={put} />
          </div>
        </div>
      </div>
    </div>
  );
}
