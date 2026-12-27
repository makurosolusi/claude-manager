import { useEffect, useId, useRef, useState } from "react";
import type { DivisionsResponse, DivisionView } from "../../server/divisions.types.ts";
import { Button } from "@/components/ui/button.tsx";
import { RereadNote } from "@/components/reread.note.tsx";
import { rereading, useApi } from "@/lib/api.client.ts";
import { rosterPlan } from "@/lib/agents.facets.ts";
import { defaultFirst } from "@/lib/divisions.view.ts";
import { plural } from "@/lib/format.ts";
import { NAV_ICON } from "@/lib/icon.map.ts";
import { focusInitial } from "@/lib/dialog.focus.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    none: "No divisions yet.", create: "Create a division", first: "first.", list: "Divisions", size: (n: number) => plural(n, "agent"),
    titleFor: (who: string) => `Divisions for ${who}`, many: (n: number) => plural(n, "agent"),
    failed: (why: string) => `Couldn't load divisions. ${why}`, loading: "Loading divisions", cancel: "Cancel", save: "Save", saving: "Saving…",
  },
  {
    none: "Belum ada divisi.", create: "Buat divisi", first: "dulu.", list: "Divisi", size: (n) => `${n} agent`,
    titleFor: (who) => `Divisi untuk ${who}`, many: (n) => `${n} agent`,
    failed: (why) => `Divisi gagal dimuat. ${why}`, loading: "Memuat divisi", cancel: "Tidak jadi", save: "Simpan", saving: "Menyimpan…",
  },
);

/** One roster change as `POST /api/divisions/:id/roster` takes it. */
export type RosterChange = { id: string; assign: string[]; unassign: string[] };

/** Ticked when every agent is in, empty when none is, mixed otherwise (left alone unless the owner clicks it). */
export const membership = (d: Pick<DivisionView, "roster">, names: readonly string[]): "all" | "none" | "some" => {
  const n = names.filter((x) => d.roster.includes(x)).length;
  return n === 0 ? "none" : n === names.length ? "all" : "some";
};

interface BodyProps { divisions: readonly DivisionView[]; names: readonly string[]; want: ReadonlyMap<string, boolean>; onToggle: (id: string, on: boolean) => void }

/** Checkbox list of every division (Default first) with its size. */
export function DivisionChecklist({ divisions, names, want, onToggle }: BodyProps) {
  const list = defaultFirst(divisions);
  const t = SAY();
  if (!list.length) return <p>{t.none} <a href="#/divisions" className="underline underline-offset-2">{t.create}</a> {t.first}</p>;
  return (
    <ul aria-label={t.list} className="flex max-h-72 flex-col gap-1 overflow-y-auto">
      {list.map((d) => {
        const now = membership(d, names);
        const on = want.get(d.id) ?? now === "all";
        const Icon = NAV_ICON.divisions;
        return (
          <li key={d.id}>
            <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-md px-2 hover:bg-surface-hover">
              <input type="checkbox" className="size-4" checked={on} ref={(el) => { if (el) el.indeterminate = !want.has(d.id) && now === "some"; }}
                onChange={(e) => onToggle(d.id, e.target.checked)} />
              <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate text-foreground">{d.name}</span>
              <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{t.size(d.roster.length)}</span>
            </label>
          </li>
        );
      })}
    </ul>
  );
}

interface Props {
  /** Agents to place; the dialog is open while this is non-empty. */
  names: readonly string[];
  onCancel: () => void;
  /** Applies the changes (in order) with the divisions etag; the caller reports and offers Undo. */
  onSave: (changes: RosterChange[], divisions: readonly DivisionView[], etag: string) => Promise<void>;
}

/** "Add to division" for one agent or a selection, from a card, the bulk bar or the agent page. */
export function AgentDivisionDialog({ names, onCancel, onSave }: Props) {
  const open = names.length > 0;
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  const divisions = useApi<DivisionsResponse>(open ? "/api/divisions" : null);
  const { data, error } = divisions;
  const waits = rereading(divisions);
  const [want, setWant] = useState<Map<string, boolean>>(new Map());
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const d = ref.current;
    if (open && d && !d.open) { d.showModal(); focusInitial(d); }
    if (!open) { d?.close(); setWant(new Map()); }
  }, [open]);
  const plan = data ? rosterPlan(names, data.items, want) : [];
  const save = async () => {
    setBusy(true);
    try { await onSave(plan, data!.items, data!.etag); } finally { setBusy(false); }
  };
  const t = SAY();
  const who = names.length === 1 ? names[0]! : t.many(names.length);
  return (
    <dialog ref={ref} aria-labelledby={`${id}-t`} onCancel={(e) => { e.preventDefault(); if (!busy) onCancel(); }}
      className="m-auto w-[min(28rem,calc(100vw-2rem))] rounded-lg border border-border bg-card p-5 text-card-foreground shadow-lg backdrop:bg-black/50">
      <h2 id={`${id}-t`} className="text-base font-semibold">{t.titleFor(who)}</h2>
      <div className="mt-2 flex flex-col gap-3 text-sm text-muted-foreground">
        {error ? <p role="alert" className="text-tone-danger-fg">{t.failed(error.message)}</p>
          : !data ? <div role="status" aria-label={t.loading} className="flex flex-col gap-2">{[0, 1, 2].map((i) => <div key={i} className="h-9 rounded-md bg-muted motion-safe:animate-pulse" />)}</div>
          : <DivisionChecklist divisions={data.items} names={names} want={want} onToggle={(d, on) => setWant((w) => new Map(w).set(d, on))} />}
      </div>
      <div className="mt-5 flex justify-end gap-2">
        <RereadNote show={waits} />
        <Button type="button" variant="outline" autoFocus disabled={busy} onClick={onCancel} className="max-sm:min-h-11">{t.cancel}</Button>
        <Button type="button" busy={busy && "write"} disabled={busy || !plan.length || waits} onClick={() => void save()} className="max-sm:min-h-11">{busy ? t.saving : t.save}</Button>
      </div>
    </dialog>
  );
}
