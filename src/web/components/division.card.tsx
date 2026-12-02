import { useState } from "react";
import { Pencil, Trash2, TriangleAlert } from "lucide-react";
import type { DivisionView } from "../../server/divisions.types.ts";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { DivisionStart } from "@/components/division.start.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { colorOf, iconOf, rosterText, TEAM_CHIP, TEAM_CHIP_FALLBACK } from "@/lib/divisions.view.ts";

const FACES = 10;

interface Props {
  division: DivisionView;
  limits: { warn: number; max: number };
  write: boolean;
  editing: boolean;
  busy?: boolean;
  onEdit: () => void;
  onDelete: () => void;
}

/** One division: icon, purpose, the roster as faces, team colours (security), its limit and actions. Default has no Delete. */
export function DivisionCard({ division: d, limits, write, editing, busy, onEdit, onDelete }: Props) {
  const [deleting, setDeleting] = useState(false);
  const Icon = iconOf(d);
  const teams = [...new Set(d.roster.map((n) => d.labels[n]).filter((l): l is string => !!l))];
  return (
    <article aria-label={d.name} className="flex min-w-0 flex-col gap-3 rounded-lg border bg-card p-4">
      <header className="flex items-start gap-3">
        <span className={cn("flex size-11 shrink-0 items-center justify-center rounded-full", colorOf(d))}><Icon aria-hidden className="size-5" /></span>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h3 className="flex flex-wrap items-baseline gap-x-2 text-lg font-semibold break-words">
            {d.name}{d.implicit && <ToneBadge>Default</ToneBadge>}
          </h3>
          <p className="text-sm break-words text-muted-foreground">{d.purpose || "No purpose written yet."}</p>
        </div>
      </header>
      <div>
        {d.roster.length ? (
          <ul aria-label={`${d.name} roster`} className="flex flex-wrap gap-1.5">
            {d.roster.slice(0, FACES).map((n) => (
              <li key={n} title={d.labels[n] ? `${n} (${d.labels[n]} team)` : n} className="rounded-full bg-muted p-1">
                <AgentAvatar role={n} size={28} /><span className="sr-only">{n}{d.labels[n] ? `, ${d.labels[n]} team` : ""}</span>
              </li>
            ))}
            {d.roster.length > FACES && <li className="flex items-center px-1 text-xs text-muted-foreground">+{d.roster.length - FACES} more</li>}
          </ul>
        ) : <p className="text-sm text-muted-foreground">No agents yet. Edit the roster to add some.</p>}
        <p className={cn("mt-1.5 text-xs", d.warning ? "text-tone-warning-fg" : "text-muted-foreground")}>{rosterText(d.roster.length, limits)}</p>
      </div>
      {teams.length > 0 && (
        <ul aria-label="Teams" className="flex flex-wrap gap-1.5">
          {teams.map((t) => <li key={t} className={cn("rounded-sm border px-1.5 text-xs font-medium", TEAM_CHIP[t] ?? TEAM_CHIP_FALLBACK)}>{t} team</li>)}
        </ul>
      )}
      {d.scope_missing && (
        <p role="note" className="flex items-start gap-1.5 text-xs text-tone-warning-fg"><TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />No approved scope: red-team agents get no work.</p>
      )}
      {d.projects.length > 0 && <p className="text-xs break-all text-muted-foreground">Default for {d.projects.join(", ")}</p>}
      <div className="mt-auto flex flex-wrap items-center gap-2 pt-1">
        <DivisionStart agent={d.agent} divisionName={d.name} />
        {write && !d.implicit && (
          <>
            <Button size="sm" variant="outline" aria-pressed={editing} onClick={onEdit}><Pencil aria-hidden />Edit<span className="sr-only"> {d.name}</span></Button>
            <Button size="sm" variant="ghost" className="ml-auto" disabled={busy} onClick={() => setDeleting(true)}><Trash2 aria-hidden />Delete<span className="sr-only"> {d.name}</span></Button>
            <ConfirmDialog
              open={deleting} destructive busy={busy} title={`Delete ${d.name}?`} confirmLabel="Delete division" onCancel={() => setDeleting(false)}
              onConfirm={() => { setDeleting(false); onDelete(); }}
              body={<>Removes the division and its manager file <code className="font-mono text-xs">{d.agent}.md</code>. The agents stay in your pool.</>}
            />
          </>
        )}
      </div>
    </article>
  );
}
