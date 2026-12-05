import { useMemo, useState } from "react";
import { Plus, Search, X } from "lucide-react";
import type { DivisionsResponse, DivisionView } from "../../server/divisions.types.ts";
import type { ManagersList } from "../../server/managers.types.ts";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { DataTable } from "@/components/data.table.tsx";
import { DivisionAssignPicker } from "@/components/division.assign.picker.tsx";
import { LayoutToggle } from "@/components/division.controls.tsx";
import { MemberCard, memberColumns } from "@/components/division.member.tsx";
import { Modal } from "@/components/managers.dialog.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { useLiveBots } from "@/lib/agents.live.ts";
import { useApi } from "@/lib/api.client.ts";
import { changeRoster, type DivisionWrite } from "@/lib/divisions.client.ts";
import { agentHref, DEFAULT_MEMBER_SORT, filterMembers, membersOf, removeConfirm, removeMembers, sortMembers, type MemberSort, type MemberSortKey } from "@/lib/divisions.team.ts";
import { agentsText, DEFAULT_NOTE, managerRows } from "@/lib/divisions.view.ts";
import { useLayoutPref } from "@/lib/use.layout.pref.ts";

/** Card grid of the Team tab: two columns on phones, 220 px cards above. */
export const MEMBER_GRID = "grid grid-cols-2 gap-3 sm:grid-cols-[repeat(auto-fill,minmax(220px,1fr))]";

interface Props {
  division: DivisionView;
  data: DivisionsResponse;
  /** Select, Remove and Add agents show only with edit rights (Default included). */
  editable: boolean;
  busy: boolean;
  onWrite: DivisionWrite;
}

/** The Team tab: search, Grid (default) or List, per-member menu, multi-select with bulk Remove; every remove asks first and offers Undo. */
export function DivisionTeam({ division: d, data, editable, busy, onWrite }: Props) {
  const [layout, setLayout] = useLayoutPref("division-team");
  const live = useLiveBots(managerRows(useApi<ManagersList>("/api/managers")));
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<MemberSort>(DEFAULT_MEMBER_SORT);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [confirm, setConfirm] = useState<string[] | null>(null);
  const [adding, setAdding] = useState(false);
  const all = useMemo(() => membersOf(d, data.pool), [d, data.pool]);
  const rows = sortMembers(filterMembers(all, q), sort);
  // Ticks of agents no longer on the team (removed elsewhere) do not count.
  const selected = new Set([...picked].filter((n) => d.roster.includes(n)));
  const toggle = (n: string) => setPicked((s) => { const x = new Set(s); if (!x.delete(n)) x.add(n); return x; });
  const allShown = rows.length > 0 && rows.every((m) => selected.has(m.name));
  const toggleAll = () => setPicked(allShown ? new Set() : new Set(rows.map((m) => m.name)));
  const ask = editable ? (names: string[]) => setConfirm(names) : undefined;
  const copy = confirm && removeConfirm(confirm, d.name);
  const remove = async () => {
    const names = confirm!;
    const ok = await removeMembers(onWrite, d, names);
    setConfirm(null);
    if (ok) setPicked((s) => new Set([...s].filter((n) => !names.includes(n))));
  };
  const addButton = editable && <Button size="sm" disabled={busy} className="max-sm:min-h-11" onClick={() => setAdding(true)}><Plus aria-hidden />Add agents</Button>;

  return (
    <section aria-label="Team" className="flex min-w-0 flex-col gap-3">
      {d.implicit && <p className="text-sm text-muted-foreground">{DEFAULT_NOTE}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-0 flex-1 basis-56">
          <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input type="search" aria-label="Search this team" placeholder="Search name or job…" value={q} onChange={(e) => setQ(e.target.value)} className="pl-8" />
        </div>
        <LayoutToggle value={layout} onChange={setLayout} />
        {addButton}
      </div>
      {selected.size > 0 && (
        <div role="region" aria-label="Selection" className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/50 px-3 py-1.5 text-sm">
          <span className="font-medium tabular-nums">{selected.size} selected</span>
          <Button size="sm" variant="outline" className="text-tone-danger-fg max-sm:min-h-11" disabled={busy} onClick={() => ask?.([...selected])}>Remove {agentsText(selected.size)}</Button>
          <Button size="sm" variant="ghost" className="max-sm:min-h-11" onClick={() => setPicked(new Set())}><X aria-hidden />Clear</Button>
        </div>
      )}
      {all.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
          <AgentAvatar role="main" size={64} decorative />
          <p><span className="block font-medium text-foreground">No agents on this team yet</span>{editable ? "Add agents so this division's manager has someone to hand work to." : ""}</p>
          {addButton}
        </div>
      ) : rows.length === 0 ? (
        <div className="flex flex-col items-center gap-2 p-6 text-center text-sm text-muted-foreground">
          <p>No agent matches "{q}".</p>
          <Button size="sm" variant="outline" onClick={() => setQ("")}>Clear search</Button>
        </div>
      ) : layout === "grid" ? (
        <ul aria-label={`Team of ${d.name}`} className={MEMBER_GRID}>
          {rows.map((m) => (
            <li key={m.name} className="grid min-w-0">
              <MemberCard m={m} live={live.get(m.name)} selected={selected.has(m.name)} onSelect={editable ? () => toggle(m.name) : undefined} onRemove={ask && (() => ask([m.name]))} />
            </li>
          ))}
        </ul>
      ) : (
        <div className="rounded-lg border bg-card [--table-bg:var(--card)]">
          <DataTable
            label={`Team of ${d.name}`} rows={rows} rowKey={(m) => m.name} rowHref={(m) => agentHref(m.name)}
            columns={memberColumns(editable ? { selected, onSelect: toggle, allSelected: allShown, onSelectAll: toggleAll, onRemove: (n) => ask!([n]) } : {})}
            sort={sort} onSort={(s) => setSort({ key: s.key as MemberSortKey, dir: s.dir })}
          />
        </div>
      )}
      <ConfirmDialog open={!!copy} destructive busy={busy} title={copy?.title ?? ""} body={copy?.body ?? ""} confirmLabel={copy?.confirm ?? "Remove"} onCancel={() => setConfirm(null)} onConfirm={() => void remove()} />
      {editable && (
        <Modal open={adding} title={`Add agents to ${d.name}`} onClose={() => setAdding(false)} wide>
          <AddAgents division={d} data={data} busy={busy} onWrite={onWrite} onDone={() => setAdding(false)} />
        </Modal>
      )}
    </section>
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
