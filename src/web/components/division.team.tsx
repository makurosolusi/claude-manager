import { useState } from "react";
import { Plus } from "lucide-react";
import type { DivisionsResponse, DivisionView } from "../../server/divisions.types.ts";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { DivisionAssignPicker } from "@/components/division.assign.picker.tsx";
import { Modal } from "@/components/managers.dialog.tsx";
import { Panel } from "@/components/panel.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { changeRoster, type DivisionWrite } from "@/lib/divisions.client.ts";
import { agentsText, DEFAULT_NOTE, jobOf, teamChip } from "@/lib/divisions.view.ts";

interface Props {
  division: DivisionView;
  data: DivisionsResponse;
  /** Remove and Add agents show only with edit rights, and never on Default. */
  editable: boolean;
  busy: boolean;
  onWrite: DivisionWrite;
}

/** The division's team: one row per agent with its job; Remove applies at once (with Undo), Add agents opens a picker. */
export function DivisionTeam({ division: d, data, editable, busy, onWrite }: Props) {
  const [adding, setAdding] = useState(false);
  const byName = new Map(data.pool.map((p) => [p.name, p]));
  const remove = (n: string) => void onWrite((etag) => changeRoster(d.id, { unassign: [n] }, etag), () => ({
    tone: "success", text: `${n} removed.`,
    undo: () => void onWrite((etag) => changeRoster(d.id, { assign: [n] }, etag), () => ({ tone: "success", text: `${n} is back on ${d.name}.` })),
  }));
  return (
    <Panel title={`Team · ${d.roster.length}`} action={editable ? <Button size="sm" variant="outline" disabled={busy} onClick={() => setAdding(true)}><Plus aria-hidden />Add agents</Button> : undefined}>
      {d.implicit && <p className="text-sm text-muted-foreground">{DEFAULT_NOTE}</p>}
      {d.roster.length === 0 ? <p className="text-sm text-muted-foreground">No agents yet.{editable ? " Add some so this manager has someone to hand work to." : ""}</p> : (
        <ul className="flex flex-col">
          {d.roster.map((n) => {
            const p = byName.get(n);
            const job = p ? jobOf(p) : "";
            return (
              <li key={n} className="flex min-h-11 items-center gap-3 border-b py-1.5 last:border-b-0">
                <span className="shrink-0 rounded-full bg-muted p-0.5"><AgentAvatar role={n} size={28} decorative /></span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="flex flex-wrap items-center gap-1.5 text-sm font-medium">
                    {n}
                    {p?.disabled && <ToneBadge tone="warning">Turned off</ToneBadge>}
                    {d.labels[n] && <span className={cn("rounded-sm border px-1 text-xs font-normal", teamChip(d.labels[n]!))}>{d.labels[n]} team</span>}
                  </span>
                  {job && <span title={job} className="truncate text-xs text-muted-foreground">{job}</span>}
                </span>
                {editable && <Button size="sm" variant="ghost" disabled={busy} aria-label={`Remove ${n} from ${d.name}`} onClick={() => remove(n)}>Remove</Button>}
              </li>
            );
          })}
        </ul>
      )}
      {editable && (
        <Modal open={adding} title={`Add agents to ${d.name}`} onClose={() => setAdding(false)} wide>
          <AddAgents division={d} data={data} busy={busy} onWrite={onWrite} onDone={() => setAdding(false)} />
        </Modal>
      )}
    </Panel>
  );
}

function AddAgents({ division: d, data, busy, onWrite, onDone }: { division: DivisionView; data: DivisionsResponse; busy: boolean; onWrite: DivisionWrite; onDone: () => void }) {
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const toggle = (n: string) => setPicked((s) => { const x = new Set(s); if (!x.delete(n)) x.add(n); return x; });
  const add = async () => {
    const names = [...picked];
    if (await onWrite((etag) => changeRoster(d.id, { assign: names }, etag), () => ({ tone: "success", text: `Added ${names.length === 1 ? names[0] : agentsText(names.length)} to ${d.name}.` }))) onDone();
  };
  return (
    <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void add(); }}>
      <DivisionAssignPicker pool={data.pool} selected={picked} hidden={new Set([d.manager, ...d.roster])} count={d.roster.length + picked.size} limits={data.limits} labels={d.labels} onToggle={toggle} />
      <div className="sticky bottom-0 -mx-5 -mb-5 flex justify-end gap-2 border-t bg-card px-5 py-3">
        <Button type="button" variant="outline" onClick={onDone}>Cancel</Button>
        <Button type="submit" disabled={busy || picked.size === 0}>{picked.size ? `Add ${agentsText(picked.size)}` : "Add agents"}</Button>
      </div>
    </form>
  );
}
