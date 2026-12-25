import { useState, type ReactNode } from "react";
import { ChevronRight, Copy } from "lucide-react";
import type { ManagerRecord } from "../../host/host.types.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { useHandoffMenu } from "@/components/handoff.menu.tsx";
import { AbilitiesPanel } from "@/components/manager.abilities.tsx";
import type { useSessionActions } from "@/components/manager.session.actions.tsx";
import { BrainPanel } from "@/components/manager.session.brain.tsx";
import { DivisionSwitch } from "@/components/manager.session.division.tsx";
import { ContextPct } from "@/components/manager.session.header.tsx";
import { SAY as HEADER } from "@/components/manager.session.header.words.ts";
import { forgetBody } from "@/components/manager.session.menu.tsx";
import type { ChatView } from "@/components/manager.session.model.tsx";
import { brainKeyOf } from "@/components/manager.session.rail.props.ts";
import { TimelinePanel } from "@/components/manager.timeline.tsx";
import { costText } from "@/components/managers.cells.tsx";
import { managerFace, projectOf, useTeams } from "@/components/managers.persona.ts";
import { Button } from "@/components/ui/button.tsx";
import { UsageChips } from "@/components/usage.chips.tsx";
import { SAY } from "@/components/workspace.chat.details.words.ts";
import type { Approval } from "../../host/approvals.ts";
import { fmtUsd } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { connLabel } from "@/lib/managers.status.ts";
import { resumeCommand } from "@/lib/managers.unified.ts";
import { useSessionSmart } from "@/lib/smart.client.ts";
import { useDeviceNames } from "@/lib/use.managers.ts";

const LINK = "inline-flex min-h-11 items-center underline underline-offset-4 outline-hidden focus-ring sm:min-h-8";
const TOUCH = "max-sm:min-h-11";

export interface SectionsProps {
  manager: ManagerRecord;
  view: ChatView;
  approvals: Approval[];
  readOnly: boolean;
  /** Grows after each change made here: the lazy panels read again. */
  tick: number;
  onChanged: () => void;
  act: ReturnType<typeof useSessionActions>;
}

const Section = ({ title, children }: { title: string; children: ReactNode }) => (
  <section aria-label={title} data-section={title} className="flex flex-col gap-2 border-b px-4 py-3">
    <h3 className="text-sm font-semibold">{title}</h3>
    {children}
  </section>
);

/** A section whose content, and so its requests, starts only when it is first opened. */
function LazySection({ title, children }: { title: string; children: () => ReactNode }) {
  const [seen, setSeen] = useState(false);
  return (
    <details data-section={title} className="group/fold border-b" onToggle={(e) => { if (e.currentTarget.open) setSeen(true); }}>
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-4 text-sm font-semibold focus-ring-inset [&::-webkit-details-marker]:hidden">
        <ChevronRight aria-hidden className="size-4 shrink-0 motion-safe:transition-transform group-open/fold:rotate-90" />{title}
      </summary>
      {seen && children()}
    </details>
  );
}

function Overview({ manager: m, view }: Pick<SectionsProps, "manager" | "view">) {
  const t = SAY(), h = HEADER();
  const teams = useTeams();
  const smart = useSessionSmart(m.id);
  const [copied, setCopied] = useState<"no" | "yes" | "failed">("no");
  const command = resumeCommand(m.sessionId ?? m.id, m.cwd);
  const face = managerFace(m.agent, m.name ?? projectOf(m.cwd), teams);
  const conn = connLabel(m.conn);
  const copy = () => navigator.clipboard.writeText(command).then(
    () => setCopied("yes"),
    (e: unknown) => { console.warn(`copy resume command for chat ${m.id} failed: ${(e as Error).message}`); setCopied("failed"); },
  );
  return (
    <Section title={t.overview}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted-foreground">
        <span>{h.runsIn(h.mode[m.mode])}</span>
        {conn && <span>{h.conn(conn)}</span>}
        {view.chat.contextPct !== null && view.chat.contextPct !== undefined && <ContextPct pct={view.chat.contextPct} />}
        <span className="tabular-nums">{smart.spentTodayUsd === undefined ? fmtUsd(view.chat.costUsd) : costText(smart.spentTodayUsd)}</span>
        <UsageChips manager={m} chat={view.chat} />
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        <a href={hashHref(`/agents/${encodeURIComponent(m.agent)}`)} className={LINK}>{h.profile(face.nickname)}</a>
        <Button size="sm" variant="outline" onClick={() => void copy()} className={TOUCH}><Copy aria-hidden /> {copied === "yes" ? t.copied : t.copy}</Button>
      </div>
      {copied === "failed" && <><p role="alert" className="text-xs text-tone-danger-fg">{t.copyFailed}</p><pre className="overflow-x-auto rounded-md border bg-muted px-3 py-2 font-mono text-xs select-all">{command}</pre></>}
    </Section>
  );
}

function Team({ manager: m, readOnly, act, onChanged }: Pick<SectionsProps, "manager" | "readOnly" | "act" | "onChanged">) {
  const t = SAY();
  const teams = useTeams();
  return (
    <Section title={t.team}>
      <div><DivisionSwitch manager={m} teams={teams} readOnly={readOnly} onDone={onChanged} /></div>
      {!readOnly && (
        <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm">
          <input type="checkbox" role="switch" checked={!!m.pinned} disabled={act.busy === "pin"} onChange={() => act.actions.pin(!m.pinned)} className="size-5 shrink-0 accent-primary" />
          <span className="flex min-w-0 flex-col"><span>{t.first}</span><span className="text-xs text-muted-foreground">{t.firstHint}</span></span>
        </label>
      )}
    </Section>
  );
}

/** The old page's Continue in web / Return to terminal, with its questions. */
function Where({ manager: m, act }: Pick<SectionsProps, "manager" | "act">) {
  const t = SAY();
  const handoff = useHandoffMenu(m, act.busy === "mode", act.actions.mode);
  return (
    <Section title={t.where}>
      <div role="menu" aria-label={t.where} className="flex flex-col">
        {handoff.entry("flex min-h-11 w-full rounded-md border px-3 py-2 text-left text-sm outline-hidden focus-ring hover:bg-surface-hover disabled:opacity-60", (_, run) => run())}
      </div>
      {handoff.dialogs}
    </Section>
  );
}

function TakeOff({ act }: Pick<SectionsProps, "act">) {
  const t = SAY();
  const [asking, setAsking] = useState(false);
  return (
    <div className="mt-6 border-y px-4 py-3">
      <Button variant="outline" disabled={act.busy === "forget"} onClick={() => setAsking(true)} className="h-auto min-h-11 w-full whitespace-normal text-tone-danger-fg sm:w-auto">{t.takeOff}</Button>
      <ConfirmDialog open={asking} destructive title={t.takeOffTitle} body={forgetBody()} confirmLabel={t.takeOffConfirm}
        onConfirm={() => { setAsking(false); act.actions.forget(); }} onCancel={() => setAsking(false)} />
    </div>
  );
}

function Timeline({ manager: m, view, approvals, tick }: Pick<SectionsProps, "manager" | "view" | "approvals" | "tick">) {
  const deviceNames = useDeviceNames();
  return <TimelinePanel managerId={m.id} brainKey={brainKeyOf(m)} approvals={approvals} deviceNames={deviceNames} tick={tick + view.footers.length} />;
}

/** The sections of the dialog, in order. */
export function ChatDetailsSections(p: SectionsProps) {
  const { manager: m, view, readOnly, act, tick } = p;
  const t = SAY();
  return (
    <>
      <Overview manager={m} view={view} />
      <Team {...p} />
      <LazySection title={t.permissions}>{() => <AbilitiesPanel manager={m} workers={view.workerViews} />}</LazySection>
      <LazySection title={t.timeline}>{() => <Timeline {...p} />}</LazySection>
      <LazySection title={t.memory}>{() => (
        <BrainPanel brainKey={brainKeyOf(m)} managerId={m.id} readOnly={readOnly} refresh={tick + view.chat.messages.filter((x) => x.system === "brain").length}
          checkpointBusy={act.busy === "checkpoint"} onCheckpoint={act.actions.checkpoint} />
      )}</LazySection>
      {!readOnly && <><Where manager={m} act={act} /><TakeOff act={act} /></>}
    </>
  );
}
