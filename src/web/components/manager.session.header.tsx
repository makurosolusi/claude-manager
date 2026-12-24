import { useState } from "react";
import { ChevronLeft, MessageSquare, Pencil, Play, Square, SquareTerminal, Star } from "lucide-react";
import { SAY } from "@/components/manager.session.header.words.ts";
import type { ManagerRecord } from "../../host/host.types.ts";
import { StopButton } from "@/components/manager.session.stop.tsx";
import { DivisionSwitch } from "@/components/manager.session.division.tsx";
import { SessionMenu } from "@/components/manager.session.menu.tsx";
import { RenamedNotice, RenameDialog } from "@/components/manager.session.rename.tsx";
import { costText } from "@/components/managers.cells.tsx";
import { managerFace, projectOf, useTeams } from "@/components/managers.persona.ts";
import { ActFace } from "@/components/act.mark.tsx";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { actOfStatus, StatusPill } from "@/components/status.pill.tsx";
import { UsageChips } from "@/components/usage.chips.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { botIcon, speakerName } from "@/lib/bot.persona.ts";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { contextLevel } from "@/lib/context.level.ts";
import { fmtUsd } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { calmError, connLabel, errorLine, managerStatus } from "@/lib/managers.status.ts";
import { useNow } from "@/lib/now.ts";
import type { ChatState } from "@/lib/managers.model.ts";
import type { Mode } from "@/lib/managers.term.ts";
import type { SessionSmart } from "@/lib/smart.client.ts";
import { LEVEL_TONE } from "@/lib/status.level.ts";

export { closeMenu } from "@/components/manager.session.menu.tsx";
interface Props {
  manager: ManagerRecord; costUsd: number;
  /** A turn is running: Interrupt shows. */
  running: boolean;
  /** Dashboard is read-only: no buttons. */
  readOnly: boolean;
  busy: string | null; onInterrupt: () => void;
  onStop: () => void; workers?: number; // workers running now: a stop that cuts them short asks first
  onResume: () => void; onForget: () => void;
  /** Make default: pins this manager for its project. */
  onPin: (on: boolean) => void;
  /** Sets (null clears) the display name. */
  onRename: (name: string | null) => void;
  /** Restarts the manager in the other mode (after the confirm dialog). */
  onMode: (mode: Mode) => void;
  /** Context window used (percent) from the last turn end; the meter is hidden until the host reports one. */
  contextPct?: number | null;
  /** Per-turn models and the latest rate-limit reading, for the chips. */
  chat?: Pick<ChatState, "lastModels" | "rateLimit">;
  /** Model switch (v0.7.0 Smart); hidden when absent. */
  smart?: SessionSmart;
}

/** The manager's process is up: Stop applies. Otherwise Resume does. */
const isRunning = (m: Pick<ManagerRecord, "status">) => m.status !== "suspended" && m.status !== "exited";
const LINK = "inline-flex items-center underline underline-offset-2 outline-hidden hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";

/** "62% context": a tone dot plus the number, so the level is never colour alone. */
export function ContextPct({ pct }: { pct: number }) {
  const rounded = Math.round(pct);
  return (
    <span role="meter" aria-label={SAY().used} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(rounded, 100)} className="inline-flex items-center gap-1 whitespace-nowrap tabular-nums">
      <span aria-hidden className={cn("size-2 rounded-full", TONE_CLASSES[LEVEL_TONE[contextLevel(rounded)]].dot)} />
      {SAY().context(rounded)}
    </span>
  );
}

/** Back link, the manager as a bot (face, persona nickname, "Frontend manager · shop-web"), one meta row (status, division, context, cost, model); Stop or Resume in view, the rest under "More actions". */
export function SessionHeader({ manager: m, costUsd, contextPct, chat, smart, running, readOnly, busy, onInterrupt, onStop, workers, onResume, onPin, onRename, onForget, onMode }: Props) {
  const [renaming, setRenaming] = useState(false);
  const [renamed, setRenamed] = useState<{ was: string | undefined; now: string | null } | null>(null);
  const status = managerStatus(m, useNow(), workers);
  const teams = useTeams();
  const folder = projectOf(m.cwd), t = SAY();
  const f = managerFace(m.agent, m.name && folder ? `${m.name} (${folder})` : m.name ?? folder, teams);
  const ModeIcon = m.mode === "terminal" ? SquareTerminal : MessageSquare;
  const save = (name: string | null) => { setRenamed({ was: m.name, now: name }); setRenaming(false); onRename(name); };
  return (
    <>
    <header className="flex min-w-0 items-center gap-3 max-sm:flex-wrap border-b bg-background/95 px-3 py-3 backdrop-blur sm:px-4">
      <a href="#/managers" aria-label={t.back}className="inline-flex size-9 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-hidden hover:bg-surface-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:size-11">
        <ChevronLeft aria-hidden className="size-4" />
      </a>
      <ActFace act={actOfStatus(status)} size={44}>
        <AgentAvatar role={f.role} icon={botIcon(f.role)} manager size={44} decorative className="rounded-full" />
      </ActFace>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <h1 className="flex min-w-0 items-center gap-1.5 text-base font-semibold">
          <span className="truncate">{speakerName({ nickname: f.nickname, call: m.callName?.trim() || undefined })}</span>
          {!readOnly && <Button size="icon-xs" variant="ghost" aria-label={t.rename}className="max-sm:size-11" onClick={() => setRenaming(true)}><Pencil aria-hidden /></Button>}
          {m.pinned && <span className="max-sm:hidden"><ToneBadge icon={Star}>{t.isDefault}</ToneBadge></span>}
        </h1>
        <p className="truncate text-xs text-muted-foreground" title={m.cwd}>{f.line}</p>
      </div>
      {!readOnly && (
        <div className="flex shrink-0 items-center gap-1 max-sm:w-full max-sm:justify-end">
          {running && <Button size="sm" variant="outline" disabled={busy === "interrupt"} onClick={onInterrupt} className="max-sm:min-h-11"><Square aria-hidden /> {t.interrupt}</Button>}
          {isRunning(m)
            ? <StopButton manager={m} workers={workers} busy={busy === "stop"} onStop={onStop} />
            : <Button size="sm" disabled={busy === "recover"} onClick={onResume} className="max-sm:min-h-11"><Play aria-hidden /> {t.resume}</Button>}
          <SessionMenu manager={m} busy={busy} onRename={() => setRenaming(true)} onDefault={() => onPin(true)} onForget={onForget} onMode={onMode} onModel={smart?.onModel} modelBusy={smart?.modelBusy} />
        </div>
      )}
    </header>
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b bg-background/95 px-3 py-1.5 text-xs text-muted-foreground sm:px-4">
      <span title={status.reason}><StatusPill status={status} mark={false} /></span>
      {m.lastError && !m.lastError.retrying ? (calmError(m.lastError) ? <span role="status">{errorLine(m.lastError)}</span> : <span role="alert" className="text-tone-danger-fg">{errorLine(m.lastError)}</span>) : connLabel(m.conn) && <span title={t.connTitle}>{t.conn(connLabel(m.conn)!)}</span>}
      <DivisionSwitch manager={m} teams={teams} readOnly={readOnly} />
      {contextPct !== null && contextPct !== undefined && <ContextPct pct={contextPct} />}
      <span className="shrink-0 tabular-nums">{smart ? costText(smart.spentTodayUsd) : fmtUsd(costUsd)}</span>
      <Tooltip content={t.tip[m.mode]} focusable side="bottom"><span className="inline-flex items-center gap-1"><ModeIcon aria-hidden className="size-3.5" />{t.runsIn(t.mode[m.mode])}</span></Tooltip>
      <UsageChips manager={m} chat={chat} />
      <a href={hashHref(`/agents/${encodeURIComponent(m.agent)}`)} className={cn(LINK, "max-sm:min-h-11")}>{t.profile(f.nickname)}</a>
      {smart?.modelError && <span role="alert" className="min-w-0 text-xs break-words text-tone-danger-fg">{t.modelFailed(smart.modelError)}</span>}
    </div>
    {renamed && <RenamedNotice was={renamed.was} now={renamed.now} onUndo={() => { onRename(renamed.was ?? null); setRenamed(null); }} onClose={() => setRenamed(null)} />}
    <RenameDialog open={renaming} name={m.name} fallback={folder ?? t.project}busy={busy === "rename"} onSave={save} onClose={() => setRenaming(false)} />
    </>
  );
}
