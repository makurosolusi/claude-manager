import { Activity, Star, TriangleAlert } from "lucide-react";
import { ReadOnlyBadge } from "@/components/agent.readonly.tsx";
import { NAV_ICON } from "@/lib/icon.map.ts";
import type { DivisionView } from "../../server/divisions.types.ts";
import { DivisionMenu, type MenuItem } from "@/components/division.controls.tsx";
import { DivisionStart } from "@/components/division.start.tsx";
import { PublishControl } from "@/components/market.publish.button.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { cn } from "@/lib/cn.ts";
import { DIVISION_TABS, type DivisionTab } from "@/lib/divisions.list.ts";
import { accentTile } from "@/lib/division.accent.ts";
import { agentsText } from "@/lib/divisions.text.ts";
import { iconOf } from "@/lib/divisions.view.ts";
import { DIV_SAY } from "@/lib/divisions.words.ts";
import { purposeText } from "@/lib/divisions.purpose.ts";
import { packHref, packIdOfRef } from "@/lib/market.packs.ts";

interface Props {
  division: DivisionView;
  /** Managers running for it; undefined while unknown. */
  running: number | undefined;
  tab: DivisionTab;
  tabHref: (tab: DivisionTab) => string;
  write: boolean | null;
  busy: boolean;
  onDuplicate: () => void;
  onDelete: () => void;
}

const TAB = "flex min-h-11 shrink-0 items-center border-b-2 px-3 text-sm outline-hidden focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring";

/** Sticky (from sm up) page header: coloured icon, name, purpose, badges, Start manager and the ⋯ menu, then the tab links. */
export function DivisionHeader({ division: d, running, tab, tabHref, write, busy, onDuplicate, onDelete }: Props) {
  const Icon = iconOf(d);
  const say = DIV_SAY();
  const items: MenuItem[] = write === true ? [
    { id: "duplicate", label: say.duplicate, onSelect: onDuplicate, disabled: busy },
    ...(d.implicit ? [] : [{ id: "delete", label: say.deleteEllipsis,onSelect: onDelete, destructive: true, disabled: busy }]),
  ] : [];
  const tabs = DIVISION_TABS.filter((t) => !(d.implicit && t.id === "settings"));
  return (
    <div className="z-10 -mx-4 flex flex-col gap-3 border-b bg-background/95 px-4 pt-2 backdrop-blur sm:sticky sm:top-12 sm:-mx-6 sm:px-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex w-full min-w-0 items-start gap-3 sm:w-auto sm:flex-1">
          <span aria-hidden className={cn("flex size-11 shrink-0 items-center justify-center rounded-xl", accentTile(d))}><Icon className="size-5" /></span>
          <div className="flex min-w-0 flex-col gap-1">
            <h1 className="text-xl font-semibold tracking-[-0.01em] break-words">{d.name}</h1>
            <p className="line-clamp-2 text-[13px] break-words text-muted-foreground">{purposeText(d) || say.noPurpose}</p>
            <div className="flex flex-wrap gap-1.5">
              {d.implicit && <ToneBadge tone="info" icon={Star}>Default</ToneBadge>}
              <ToneBadge icon={null}>{agentsText(d.roster.length)}</ToneBadge>
              {!!running && <ToneBadge tone="success" icon={Activity}>{say.managersRunning(running)}</ToneBadge>}
              {d.scope_missing && <ToneBadge tone="warning" icon={TriangleAlert}>{say.scopeMissing}</ToneBadge>}
              {d.pack && (
                <a href={packHref(d.pack.ref)} className="rounded-sm outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:inline-flex max-sm:min-h-11 max-sm:items-center">
                  <ToneBadge tone="info" icon={NAV_ICON.market}>{say.fromPack(packIdOfRef(d.pack.ref), d.pack.version)}</ToneBadge>
                </a>
              )}
              {write === false && <ReadOnlyBadge />}
            </div>
            {d.pack?.warnings.map((w) => <p key={w} className="text-xs text-tone-warning-fg">{w}</p>)}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {!d.implicit && !d.pack && <PublishControl target={{ kind: "pack", local: d.id }} write={write === true} />}
          <DivisionStart agent={d.agent} divisionName={d.name} projects={d.projects} />
          <DivisionMenu name={d.name} items={items} className="size-9" />
        </div>
      </header>
      <nav aria-label={say.sections}className="-mx-4 flex overflow-x-auto px-4 sm:mx-0 sm:px-0">
        {tabs.map((t) => (
          <a key={t.id} href={tabHref(t.id)} aria-current={t.id === tab ? "page" : undefined}
            className={cn(TAB, t.id === tab ? "border-foreground font-medium text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}>
            {say.tabs[t.id]}
            {t.id === "team" && <span className="ml-1.5 text-xs tabular-nums text-muted-foreground">{d.roster.length}</span>}
            {t.id === "projects" && d.projects.length > 0 && <span className="ml-1.5 text-xs tabular-nums text-muted-foreground">{d.projects.length}</span>}
          </a>
        ))}
      </nav>
    </div>
  );
}
