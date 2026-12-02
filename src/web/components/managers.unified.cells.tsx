import { Ellipsis, MessageSquare, SquareTerminal } from "lucide-react";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { closeMenu } from "@/components/manager.session.menu.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import type { ContinueOpts } from "@/lib/continue.session.ts";
import { hashHref } from "@/lib/hash.route.ts";
import type { OtherRow } from "@/lib/managers.attention.ts";
import { continueOf } from "@/lib/managers.list.ts";
import { resumeCommand, SOURCE_LABEL, type Source, type UnifiedRow } from "@/lib/managers.unified.ts";

export const SOURCE_TIP: Record<Source, string> = {
  dashboard: "Runs on the claude-manager host: chat with it from any device, stop or resume it here.",
  terminal: "Started with `claude` in a terminal. Watch it here; control it in its terminal, or continue it in the dashboard.",
};
export const ITEM = "flex min-h-11 w-full items-center gap-2 px-3 py-2 text-left text-sm outline-hidden hover:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-60 sm:min-h-9";

/** Avatar, project name and its `~` path. */
export const ProjectCell = ({ r }: { r: UnifiedRow }) => (
  <span className="flex min-w-0 items-center gap-2">
    <AgentAvatar role={r.agent} size={24} manager decorative />
    <span className="flex min-w-0 flex-col">
      <span className="truncate font-medium">{r.name}</span>
      {r.path && <span className="truncate font-mono text-xs text-muted-foreground" title={r.cwd ?? undefined}>{r.path}</span>}
    </span>
  </span>
);

/** Division chip ("Default" for the built-in manager) and the agent it runs as. */
export const DivisionCell = ({ r }: { r: UnifiedRow }) => (
  <span className="flex min-w-0 flex-col items-start gap-0.5">
    {r.division ? <span className="inline-flex h-5 max-w-full items-center truncate rounded-full border bg-muted px-2 text-xs font-medium">{r.division}</span> : <span className="text-xs text-muted-foreground">No division</span>}
    <span className="max-w-full truncate font-mono text-xs text-muted-foreground">{r.agent}</span>
  </span>
);

/** A coloured dot (pulsing while working) and the label; the label carries the meaning, colour only repeats it. */
/** Status dot and label; `pending` ("Stopping…") replaces the label while a row action runs. */
export const StatusDot = ({ r, pending }: { r: UnifiedRow; pending?: string }) => (
  <span className="inline-flex items-center gap-1.5 text-sm font-medium whitespace-nowrap">
    <span aria-hidden className={cn("size-2 shrink-0 rounded-full", TONE_CLASSES[r.status.tone].dot, r.status.key === "working" && "motion-safe:animate-pulse")} />
    {pending ?? r.status.label}
  </span>
);

/** "Dashboard chat" or "Terminal", with what that means. */
export function SourceBadge({ source }: { source: Source }) {
  const Icon = source === "terminal" ? SquareTerminal : MessageSquare;
  return (
    <Tooltip content={SOURCE_TIP[source]} focusable>
      <span className="inline-flex h-5 items-center gap-1 rounded-md border px-1.5 text-xs whitespace-nowrap text-muted-foreground"><Icon aria-hidden className="size-3.5" />{SOURCE_LABEL[source]}</span>
    </Tooltip>
  );
}

async function copy(text: string, what: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch (err) {
    console.warn(`copy ${what} failed: ${(err as Error).message}`);
  }
}

interface TerminalMenuProps {
  o: OtherRow;
  name: string;
  busy: boolean;
  onContinue: (o: OtherRow, opts?: ContinueOpts) => void;
  className?: string;
}

/** The ⋯ menu of a terminal row: Open, Continue in dashboard, and the commands to resume or attach elsewhere. */
export function TerminalMenu({ o, name, busy, onContinue, className }: TerminalMenuProps) {
  const go = continueOf(o);
  return (
    <Popover
      label="Manager actions"
      align="end"
      trigger={(t) => (
        <Button size="icon-sm" variant="ghost" aria-label={`More actions for ${name}`} className={cn("max-sm:size-11", className)} {...t}><Ellipsis aria-hidden /></Button>
      )}
    >
      <div role="menu" className="flex w-72 flex-col py-1 whitespace-normal">
        <a role="menuitem" href={hashHref(`/sessions/${encodeURIComponent(o.sessionId)}`)} className={ITEM}>Open</a>
        <button type="button" role="menuitem" className={cn(ITEM, "flex-col items-start gap-0")} disabled={busy} onClick={(e) => closeMenu(e, () => onContinue(o))}>
          <span>{busy ? "Working…" : "Continue in dashboard"}</span>
          <span className="text-xs text-muted-foreground">{go.help}</span>
        </button>
        <div role="group" className="mt-1 flex flex-col border-t pt-1">
          <button type="button" role="menuitem" className={ITEM} onClick={(e) => closeMenu(e, () => void copy(resumeCommand(o.sessionId, o.cwd), "resume command"))}>Copy resume command</button>
          {o.agentId && <button type="button" role="menuitem" className={ITEM} onClick={(e) => closeMenu(e, () => void copy(`claude attach ${o.agentId}`, "attach command"))}>Copy attach command</button>}
        </div>
      </div>
    </Popover>
  );
}
