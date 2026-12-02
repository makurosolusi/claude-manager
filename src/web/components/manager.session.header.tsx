import { useState } from "react";
import { ChevronLeft, MessageSquare, Pencil, Play, Radio, Square, SquareTerminal, Star } from "lucide-react";
import type { ManagerRecord } from "../../host/host.types.ts";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { StopButton } from "@/components/manager.session.stop.tsx";
import { DivisionSwitch } from "@/components/manager.session.division.tsx";
import { SessionMenu } from "@/components/manager.session.menu.tsx";
import { RenamedNotice, RenameDialog } from "@/components/manager.session.rename.tsx";
import { costText } from "@/components/managers.cells.tsx";
import { UsageChips } from "@/components/usage.chips.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { contextLevel } from "@/lib/context.level.ts";
import { fmtProject, fmtUsd } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { managerStatus } from "@/lib/managers.status.ts";
import { useNow } from "@/lib/now.ts";
import type { ChatState } from "@/lib/managers.model.ts";
import type { Mode } from "@/lib/managers.term.ts";
import type { SessionSmart } from "@/lib/smart.client.ts";
import { LEVEL_TONE } from "@/lib/status.level.ts";

export { closeMenu } from "@/components/manager.session.menu.tsx";

interface Props {
  manager: ManagerRecord;
  costUsd: number;
  /** A turn is running: Interrupt shows. */
  running: boolean;
  /** Dashboard is read-only: no buttons. */
  readOnly: boolean;
  busy: string | null;
  onInterrupt: () => void;
  onStop: () => void; workers?: number; // workers running now: a stop that cuts them short asks first
  onResume: () => void;
  /** Make default: pins this manager for its project. */
  onPin: (on: boolean) => void;
  /** Sets (null clears) the display name. */
  onRename: (name: string | null) => void;
  onForget: () => void;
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
const MODE_TIP = { chat: "Chat: you talk to it on this page.", terminal: "Terminal: the real Claude Code screen, running on the host." } as const;
const LINK = "inline-flex items-center underline underline-offset-2 outline-hidden hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";

/** "62% context": a tone dot plus the number, so the level is never colour alone. */
export function ContextPct({ pct }: { pct: number }) {
  const rounded = Math.round(pct);
  return (
    <span role="meter" aria-label="Context used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(rounded, 100)} className="inline-flex items-center gap-1 whitespace-nowrap tabular-nums">
      <span aria-hidden className={cn("size-2 rounded-full", TONE_CLASSES[LEVEL_TONE[contextLevel(rounded)]].dot)} />
      {rounded}% context
    </span>
  );
}

/** Back link, name (renamable), status, mode, model, cost; Stop or Resume in view, everything else under "More actions". */
export function SessionHeader({ manager: m, costUsd, contextPct, chat, smart, running, readOnly, busy, onInterrupt, onStop, workers, onResume, onPin, onRename, onForget, onMode }: Props) {
  const [renaming, setRenaming] = useState(false);
  const [renamed, setRenamed] = useState<{ was: string | undefined; now: string | null } | null>(null);
  const status = managerStatus(m, useNow(), workers);
  const project = fmtProject(m.cwd);
  const ModeIcon = m.mode === "terminal" ? SquareTerminal : MessageSquare;
  const save = (name: string | null) => { setRenamed({ was: m.name, now: name }); setRenaming(false); onRename(name); };
  return (
    <>
    <header className="flex min-w-0 items-center gap-2 max-sm:flex-wrap border-b bg-background/95 px-3 py-2 backdrop-blur sm:px-4">
      <a href="#/managers" aria-label="Back to managers" className="inline-flex size-9 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-hidden hover:bg-surface-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:size-11">
        <ChevronLeft aria-hidden className="size-4" />
      </a>
      <AgentAvatar role={m.agent} manager size={32} decorative />
      <div className="flex min-w-0 flex-1 flex-col">
        <h1 className="flex min-w-0 items-center gap-1.5 text-sm font-semibold">
          <span className="truncate" title={m.cwd}>{m.name ?? project}</span>
          {!readOnly && <Button size="icon-xs" variant="ghost" aria-label="Rename manager" className="max-sm:size-11" onClick={() => setRenaming(true)}><Pencil aria-hidden /></Button>}
          {/* On a phone the badge left no room for the name. */}
          {m.pinned && <span className="max-sm:hidden"><ToneBadge icon={Star}>Default for this project</ToneBadge></span>}
        </h1>
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
          <span title={status.reason}><ToneBadge tone={status.tone} icon={Radio}>{status.label}</ToneBadge></span>
          <Tooltip content={MODE_TIP[m.mode]} focusable side="bottom"><span className="inline-flex items-center gap-1"><ModeIcon aria-hidden className="size-3.5" />Runs in: {m.mode === "terminal" ? "Terminal" : "Chat"}</span></Tooltip>
          <span className="shrink-0 tabular-nums">{smart ? costText(smart.spentTodayUsd) : fmtUsd(costUsd)}</span>
          {contextPct !== null && contextPct !== undefined && <ContextPct pct={contextPct} />}
        </div>
      </div>
      {!readOnly && (
        <div className="flex shrink-0 items-center gap-1 max-sm:w-full max-sm:justify-end">
          {running && <Button size="sm" variant="outline" disabled={busy === "interrupt"} onClick={onInterrupt} className="max-sm:min-h-11"><Square aria-hidden /> Interrupt</Button>}
          {isRunning(m)
            ? <StopButton manager={m} workers={workers} busy={busy === "stop"} onStop={onStop} />
            : <Button size="sm" disabled={busy === "recover"} onClick={onResume} className="max-sm:min-h-11"><Play aria-hidden /> Resume</Button>}
          <SessionMenu manager={m} busy={busy} onRename={() => setRenaming(true)} onDefault={() => onPin(true)} onForget={onForget} onMode={onMode} onModel={smart?.onModel} modelBusy={smart?.modelBusy} />
        </div>
      )}
    </header>
    {/* Own row: in the title column at 390px the chips truncated to "Ro…". */}
    <div className="flex flex-wrap items-center gap-1.5 border-b bg-background/95 px-3 py-1.5 sm:px-4">
      <UsageChips manager={m} chat={chat} />
      <span className="text-xs text-muted-foreground">Role: {m.agent}{m.agent === "manager" ? " (preset)" : ""} · <a href={hashHref("/agents")} className={cn(LINK, "max-sm:min-h-11")}>Agents</a></span>{!readOnly && <DivisionSwitch manager={m} />}
      {smart?.modelError && <span role="alert" className="min-w-0 text-xs break-words text-tone-danger-fg">Model not changed: {smart.modelError}</span>}
    </div>
    {renamed && <RenamedNotice was={renamed.was} now={renamed.now} onUndo={() => { onRename(renamed.was ?? null); setRenamed(null); }} onClose={() => setRenamed(null)} />}
    <RenameDialog open={renaming} name={m.name} fallback={project} busy={busy === "rename"} onSave={save} onClose={() => setRenaming(false)} />
    </>
  );
}
