import { CalendarClock, Check, X } from "lucide-react";
import { Panel } from "@/components/panel.tsx";
import { hashHref } from "@/lib/hash.route.ts";
import { personaFor } from "@/lib/workspace.persona.ts";
import { AGENTS_PATH } from "@/lib/agents.table.ts";

/** Opens the New job sheet on the Jobs page with this agent picked. */
const ScheduleLink = ({ name }: { name: string }) => (
  <a href={hashHref("/jobs", { new: name })} className="inline-flex items-center gap-1.5 text-sm font-medium underline-offset-2 hover:underline max-sm:min-h-11">
    <CalendarClock aria-hidden className="size-4" />Schedule a job
  </a>
);

/** The agent's job in plain words: three things to hand it and one to hand someone else (presets only; customs have no persona), with a link that schedules it. */
export function JobPanel({ name, kind }: { name: string; kind?: "preset" | "custom" | "external" }) {
  const p = personaFor(name, kind);
  if (!p.goodFor[0]) return null;
  const other = p.notFor ? personaFor(p.notFor.role, "preset") : null;
  return (
    <Panel title="Job" className="max-lg:order-1" action={<ScheduleLink name={name} />}>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <h3 className="mb-1.5 text-sm font-medium">Hand me…</h3>
          <ul className="flex flex-col gap-1.5 text-sm">{p.goodFor.map((g) => <li key={g} className="flex items-start gap-2"><Check aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />{g}</li>)}</ul>
        </div>
        {p.notFor && other && (
          <div>
            <h3 className="mb-1.5 text-sm font-medium">Don't hand me…</h3>
            <p className="flex items-start gap-2 text-sm"><X aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              <span>{p.notFor.text}, ask <a href={`#${AGENTS_PATH}/${encodeURIComponent(p.notFor.role)}`} className="inline-flex underline underline-offset-2 max-sm:min-h-11 max-sm:items-center">{other.nickname} ({p.notFor.role})</a> instead.</span>
            </p>
          </div>
        )}
      </div>
    </Panel>
  );
}
