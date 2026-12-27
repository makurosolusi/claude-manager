import { Ellipsis, MessageSquare, SquareTerminal } from "lucide-react";
import type { DivisionView } from "../../server/divisions.types.ts";
import { ActFace, ActMark } from "@/components/act.mark.tsx";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { BotIdentity } from "@/components/bot.identity.tsx";
import { hasFace, ManagerAvatar } from "@/components/manager.avatar.tsx";
import type { Act } from "@/lib/act.ts";
import { closeMenu } from "@/components/manager.session.menu.tsx";
import { CELLS_SAY } from "@/components/managers.more.words.ts";
import { managerFace } from "@/components/managers.persona.ts";
import { MENU_SAY } from "@/components/managers.row.words.ts";
import { actOfStatus, StatusPill } from "@/components/status.pill.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { cn } from "@/lib/cn.ts";
import { botIcon, presenceOf } from "@/lib/bot.persona.ts";
import { colorOf, iconOf } from "@/lib/divisions.view.ts";
import type { ContinueOpts } from "@/lib/continue.session.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { callNameOf } from "@/lib/manager.callname.ts";
import type { OtherRow } from "@/lib/managers.attention.ts";
import { continueOf } from "@/lib/managers.list.ts";
import { resumeCommand, SOURCE_LABEL, type Source, type UnifiedRow } from "@/lib/managers.unified.ts";

export const ITEM = "flex min-h-11 w-full items-center gap-2 px-3 py-2 text-left text-sm outline-hidden hover:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-60 sm:min-h-9";

/** The manager as a bot: face, persona nickname and "Frontend manager · shop-web" (the folder path only in the tooltip), with its activity badge. */
export function ManagerCell({ r, teams, size = "md" }: { r: UnifiedRow; teams: readonly DivisionView[]; size?: "md" | "lg" }) {
  const f = managerFace(r.agent, r.name, teams, r.division);
  return (
    <span className="flex min-w-0" title={r.path || undefined}>
      <BotIdentity name={f.role} manager animal={r.m?.animal} label={r.m ? callNameOf(r.m, f.nickname) : f.nickname} line={f.line} size={size} presence={presenceOf(r.status.key)} act={actOfStatus(r.status)} />
    </span>
  );
}

/** A manager's 44px face showing its activity, for page headers: its own face when `animal` is a known one, else the role's. */
export const HeaderFace = ({ role, act, animal }: { role: string; act: Act; animal?: string | null }) => (
  <ActFace act={act} size={44}>
    {hasFace(animal)
      ? <ManagerAvatar animal={animal} size={44} decorative />
      : <AgentAvatar role={role} icon={botIcon(role)} manager size={44} decorative />}
  </ActFace>
);

/** Division chip in the division's colour and icon ("Default" for the built-in manager); "—" for a custom main agent. */
export function TeamChip({ name, team, className }: { name: string | null; team?: DivisionView; className?: string }) {
  if (!name) return <span className="text-xs text-muted-foreground">—</span>;
  const Icon = team ? iconOf(team) : null;
  return (
    <span className={cn("inline-flex h-6 max-w-full min-w-0 items-center gap-1 rounded-full px-2 text-xs font-medium", team ? colorOf(team) : "bg-muted", className)}>
      {Icon && <Icon aria-hidden className="size-3.5 shrink-0" />}<span className="truncate">{name}</span>
    </span>
  );
}

/** Status in the one vocabulary (StatusPill); `pending` ("Stopping…") replaces the label while a row action runs. */
export const StatusDot = ({ r, pending }: { r: Pick<UnifiedRow, "status">; pending?: string }) => <StatusPill status={r.status} pending={pending} variant="dot" mark={false} />;

/** "Dashboard chat" or "Terminal", with what that means. */
export function SourceBadge({ source }: { source: Source }) {
  const Icon = source === "terminal" ? SquareTerminal : MessageSquare;
  return (
    <Tooltip content={source === "terminal" ? CELLS_SAY().terminalTip : CELLS_SAY().dashboardTip} focusable>
      <span className="inline-flex h-5 items-center gap-1 rounded-md bg-foreground/[0.06] px-1.5 text-xs whitespace-nowrap text-muted-foreground"><Icon aria-hidden className="size-3.5" />{SOURCE_LABEL[source]}</span>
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
  const t = CELLS_SAY();
  return (
    <Popover
      label={MENU_SAY().actions}
      align="end"
      trigger={(props) => (
        <Button size="icon-sm" variant="ghost" aria-label={MENU_SAY().more(name)} className={cn("max-sm:size-11", className)} {...props}><Ellipsis aria-hidden /></Button>
      )}
    >
      <div role="menu" className="flex w-72 flex-col py-1 whitespace-normal">
        <a role="menuitem" href={hashHref(`/sessions/${encodeURIComponent(o.sessionId)}`)} className={ITEM}>{t.open}</a>
        <button type="button" role="menuitem" className={cn(ITEM, "flex-col items-start gap-0")} disabled={busy} onClick={(e) => closeMenu(e, () => onContinue(o))}>
          <span className="inline-flex items-center gap-1.5">{busy && <ActMark act="run" className="text-current" />}{busy ? t.working : t.continue}</span>
          <span className="text-xs text-muted-foreground">{go.help}</span>
        </button>
        <div role="group" className="mt-1 flex flex-col border-t pt-1">
          <button type="button" role="menuitem" className={ITEM} onClick={(e) => closeMenu(e, () => void copy(resumeCommand(o.sessionId, o.cwd), "resume command"))}>{t.copyResume}</button>
          {o.agentId && <button type="button" role="menuitem" className={ITEM} onClick={(e) => closeMenu(e, () => void copy(`claude attach ${o.agentId}`, "attach command"))}>{t.copyAttach}</button>}
        </div>
      </div>
    </Popover>
  );
}
