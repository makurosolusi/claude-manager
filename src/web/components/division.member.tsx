import type { ReactNode } from "react";
import { Ban, CircleCheck, Cpu } from "lucide-react";
import { ModelMark } from "@/components/model.badge.tsx";
import { ActFace } from "@/components/act.mark.tsx";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { actOfPresence } from "@/lib/act.ts";
import type { Column } from "@/components/data.table.tsx";
import { DivisionMenu, type MenuItem } from "@/components/division.controls.tsx";
import { StatusPill } from "@/components/status.pill.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import type { LiveBot } from "@/lib/agents.live.ts";
import { modelWords } from "@/lib/plain.words.ts";
import { cn } from "@/lib/cn.ts";
import { agentHref, modelChip, type Member } from "@/lib/divisions.team.ts";
import { teamChip } from "@/lib/divisions.view.ts";
import { DIV_SAY } from "@/lib/divisions.words.ts";

const FOCUS = "focus-ring";
/** Label around a select checkbox: a 44 px tap target on phones, the bare box on desktop. */
const TapBox = ({ className, children }: { className?: string; children: ReactNode }) => <label className={cn("flex cursor-pointer items-center justify-center max-sm:size-11", className)}>{children}</label>;
const CHECK = "size-4 shrink-0 cursor-pointer accent-foreground max-sm:size-5";

/** On/Off badge in words and an icon (colour is never the only cue). */
export const MemberState = ({ on }: { on: boolean }) => (on ? <ToneBadge tone="success" icon={CircleCheck}>{DIV_SAY().stateOn}</ToneBadge> : <ToneBadge icon={Ban}>{DIV_SAY().stateOff}</ToneBadge>);

/** Model in plain words ("Everyday model", "Always opus"); a built-in says so. */
export const ModelChip = ({ m }: { m: Member }) => (
  <span className="inline-flex items-center gap-1 text-xs whitespace-nowrap text-muted-foreground">
    {m.model && m.model !== "inherit" ? <ModelMark model={m.model} /> : <Cpu aria-hidden className="size-3 shrink-0" />}
    {m.builtin && !m.model && !m.tier ? modelChip(m) : modelWords(m)}
  </span>
);

/** What a member is doing: live work (pill and task), Off when it can't run, else nothing (an idle bot needs no badge). */
export function MemberNow({ m, live }: { m: Member; live?: LiveBot }) {
  if (live && live.presence !== "offline") return <span className="flex min-w-0 flex-col items-center gap-1"><StatusPill status={live.presence} mark={false} />{live.task && <span className="line-clamp-1 text-xs text-muted-foreground" title={live.task}>{live.task}</span>}</span>;
  return m.on ? null : <MemberState on={false} />;
}

const TeamLabel = ({ label }: { label: string | null }) => (label ? <span className={cn("rounded-sm px-1 text-xs", teamChip(label))}>{DIV_SAY().teamTag(label)}</span> : null);

/** Per-member actions: open the agent and, when editable, remove it (asks first). */
export const memberMenu = (m: Member, onRemove?: () => void): MenuItem[] => [
  { id: "open", label: DIV_SAY().openAgent, href: agentHref(m.name) },
  ...(onRemove ? [{ id: "remove", label: DIV_SAY().removeFromDivision,onSelect: onRemove, destructive: true }] : []),
];

interface CardProps {
  m: Member;
  /** What it is doing now; absent = not live. */
  live?: LiveBot;
  /** Present when editable: ticks the member for bulk actions. */
  selected?: boolean;
  onSelect?: () => void;
  onRemove?: () => void;
}

/** One member as a card: big bot face, name and nickname, tagline, model chip and state; the whole card opens the agent's page. */
export function MemberCard({ m, live, selected, onSelect, onRemove }: CardProps) {
  return (
    <article aria-label={m.name} data-off={m.on ? undefined : ""} className={cn("relative flex min-w-0 flex-col items-center gap-2 rounded-lg bg-card p-4 pt-5 text-center hover:bg-surface-hover has-[:checked]:bg-accent", !m.on && "opacity-80")}>
      {onSelect && (
        <TapBox className="absolute top-3 left-3 z-10 max-sm:top-1 max-sm:left-1"><input type="checkbox" aria-label={DIV_SAY().select(m.name)} checked={!!selected}onChange={onSelect} className={CHECK} /></TapBox>
      )}
      <div className="absolute top-2 right-2 z-10"><DivisionMenu name={m.name} items={memberMenu(m, onRemove)} /></div>
      <span className={cn("relative rounded-[26%] bg-muted p-2", !m.on && "grayscale")}>
        <ActFace act={live && live.presence !== "offline" ? actOfPresence(live.presence) : undefined} size={72}>
          <AgentAvatar role={m.name} size={72} decorative />
        </ActFace>
      </span>
      <h3 className="flex max-w-full flex-col items-center text-base font-semibold">
        {/* The stretched link makes the whole card clickable; the checkbox and menu sit above it. */}
        <a href={agentHref(m.name)} className={cn("truncate rounded-sm after:absolute after:inset-0 after:rounded-lg max-sm:inline-flex max-sm:min-h-11 max-sm:items-center", FOCUS)}>{m.nickname}</a>
        {m.nickname !== m.name && <code className="font-mono text-xs font-normal text-muted-foreground">{m.name}</code>}
      </h3>
      {m.job && <p title={m.job} className="line-clamp-2 text-[13px] text-muted-foreground">{m.job}</p>}
      <div className="mt-auto flex flex-col items-center gap-1.5 pt-1"><MemberNow m={m} live={live} /><span className="flex flex-wrap justify-center gap-1.5"><ModelChip m={m} /><TeamLabel label={m.label} /></span></div>
    </article>
  );
}

/** Columns of the list view: select (when editable), agent, job, model, state and the row menu. */
export function memberColumns(o: { selected?: ReadonlySet<string>; onSelect?: (name: string) => void; allSelected?: boolean; onSelectAll?: () => void; onRemove?: (name: string) => void }): Column<Member>[] {
  const t = DIV_SAY();
  const select: Column<Member>[] = o.onSelect ? [{
    id: "select", width: "w-10", hideable: false,
    header: <TapBox><input type="checkbox" aria-label={t.selectAll} checked={!!o.allSelected} onChange={o.onSelectAll} className={CHECK} /></TapBox>,
    cell: (m) => <TapBox><input type="checkbox" aria-label={t.select(m.name)}checked={!!o.selected?.has(m.name)} onChange={() => o.onSelect!(m.name)} className={CHECK} /></TapBox>,
  }] : [];
  return [
    ...select,
    {
      id: "name", header: "Agent", sortKey: "name", primary: true, width: "w-56",
      cell: (m) => (
        <span className="flex min-w-0 items-center gap-2">
          <span className="shrink-0 rounded-[26%] bg-muted p-0.5"><AgentAvatar role={m.name} size={28} decorative /></span>
          <span className="flex min-w-0 flex-col"><span className="truncate font-medium">{m.nickname}</span>{m.nickname !== m.name && <code className="truncate font-mono text-xs text-muted-foreground">{m.name}</code>}</span>
        </span>
      ),
    },
    { id: "job", header: t.job,fill: true, hideBelow: "md", cell: (m) => <span title={m.job} className="block truncate text-muted-foreground">{m.job || "—"}</span> },
    { id: "model", header: "Model", sortKey: "model", width: "w-32", cell: (m) => <ModelChip m={m} /> },
    { id: "state", header: t.state, sortKey: "state", width: "w-24", cell: (m) => <span className="flex flex-wrap gap-1"><MemberState on={m.on} /><TeamLabel label={m.label} /></span> },
    { id: "menu", header: <span className="sr-only">{t.actions}</span>, width: "w-12", align: "right", hideable: false, cell: (m) => <DivisionMenu name={m.name} items={memberMenu(m, o.onRemove && (() => o.onRemove!(m.name)))} /> },
  ];
}
