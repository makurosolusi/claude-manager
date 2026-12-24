import { Network, Power, Trash2, X } from "lucide-react";
import type { AgentRow } from "../../server/agents.types.ts";
import type { AgentOps } from "@/components/agent.ops.tsx";
import { Button } from "@/components/ui/button.tsx";
import { fmtInt, plural } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    region: "Selected agents", selected: (n: number) => `${plural(n, "agent")} selected`, selectAll: (n: number) => `Select all ${n}`,
    add: "Add to division…", disable: "Disable…", remove: "Remove…", clear: "Clear selection",
  },
  {
    region: "Agent terpilih", selected: (n) => `${fmtInt(n)} agent dipilih`, selectAll: (n) => `Pilih semua ${n}`,
    add: "Tambah ke divisi…", disable: "Nonaktifkan…", remove: "Hapus…", clear: "Kosongkan pilihan",
  },
);

interface Props {
  /** Selected rows (team tab only). */
  rows: readonly AgentRow[];
  /** Every row the filters show, for "Select all". */
  shown: readonly AgentRow[];
  ops: AgentOps;
  onSelect: (names: string[]) => void;
}

/** Sticky bar while agents are selected: add to division, turn off, remove; each asks first. */
export function AgentsBulkBar({ rows, shown, ops, onSelect }: Props) {
  if (!rows.length) return null;
  const names = rows.map((r) => r.name);
  const all = shown.length > 0 && shown.every((r) => names.includes(r.name));
  const t = SAY();
  return (
    <div role="region" aria-label={t.region}className="sticky top-2 z-20 flex flex-wrap items-center gap-2 rounded-xl border bg-card/95 p-2 pl-3 shadow-md backdrop-blur">
      <span className="text-sm font-medium" aria-live="polite">{t.selected(rows.length)}</span>
      {!all && <Button size="sm" variant="link" className="px-1" onClick={() => onSelect(shown.map((r) => r.name))}>{t.selectAll(shown.length)}</Button>}
      <div className="flex flex-wrap gap-2 sm:ml-auto">
        <Button size="sm" variant="outline" onClick={() => ops.askDivisions(names)}><Network aria-hidden />{t.add}</Button>
        <Button size="sm" variant="outline" onClick={() => ops.askDisable(rows)}><Power aria-hidden />{t.disable}</Button>
        <Button size="sm" variant="outline" className="text-tone-danger-fg" onClick={() => ops.askRemove(rows)}><Trash2 aria-hidden />{t.remove}</Button>
        <Button size="sm" variant="ghost" aria-label={t.clear}onClick={() => onSelect([])}><X aria-hidden /></Button>
      </div>
    </div>
  );
}
