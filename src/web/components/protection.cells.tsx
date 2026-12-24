import { useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { agentLabel, CAP_PLAIN, DECISION_LABEL, handSet, withCell } from "@/lib/protection.text.ts";
import { CAPABILITIES, DECISIONS } from "../../policy/policy.presets.ts";
import type { Capability, Decision, PolicyMatrix } from "../../policy/policy.types.ts";
import type { PolicyResponse } from "../../server/policy.types.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    none: "You set nothing by hand.", intro: "One agent, one thing it may or may not do. These hold in every mode.",
    remove: "Remove", removeCell: (row: string, what: string) => `Remove ${row} ${what}`, removed: (what: string) => `Removed · ${what}`,
    saved: (what: string) => `Saved · ${what}`, agent: "Agent", what: "What", choice: "Choice", add: "Add", resetAll: "Reset all", removedAll: "Removed everything you set by hand",
  },
  {
    none: "Belum ada yang Anda atur sendiri.", intro: "Satu agent, satu hal yang boleh atau tidak boleh dilakukannya. Berlaku di semua mode.",
    remove: "Hapus", removeCell: (row, what) => `Hapus ${row} ${what}`, removed: (what) => `Dihapus · ${what}`,
    saved: (what) => `Tersimpan · ${what}`, agent: "Agent", what: "Apa", choice: "Pilihan", add: "Tambah", resetAll: "Atur ulang semua", removedAll: "Semua yang Anda atur sendiri sudah dihapus",
  },
);
/** The English sentence for no cells; the page reads it in its own language. */
export const NO_CELLS = SAY("en").none;
const SELECT = "h-11 max-w-full rounded-md border border-input bg-background px-2 text-sm outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring sm:h-8";

interface Props { policy: Pick<PolicyResponse, "rows" | "config" | "can_apply">; writable: boolean; busy: boolean; onSave: (next: PolicyMatrix, text: string) => void }

/** The exceptions the owner set by hand: list, remove one, add one, reset all. They hold in every protection mode. */
export function ProtectionCells({ policy, writable, busy, onSave }: Props) {
  const [row, setRow] = useState("coder");
  const [cap, setCap] = useState<Capability>("push");
  const [decision, setDecision] = useState<Decision>("deny");
  const cells = handSet(policy.rows);
  const stored = policy.config?.overrides ?? {};
  const edit = writable && policy.can_apply;
  const agents = policy.rows.map((r) => r.row);
  const chosen = agents.includes(row) ? row : agents[0] ?? "main";
  const t = SAY();
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">{t.intro}</p>
      {!cells.length ? <p className="text-sm">{t.none}</p> : (
        <ul className="flex flex-col divide-y">
          {cells.map((c) => (
            <li key={`${c.row}.${c.cap}`} className="flex flex-wrap items-center justify-between gap-2 py-1 text-sm">
              <span className="min-w-0 break-words">{agentLabel(c.row)} · {CAP_PLAIN[c.cap]}: <strong className="font-medium">{DECISION_LABEL[c.decision]}</strong></span>
              {edit && <Button size="sm" variant="outline" disabled={busy} aria-label={t.removeCell(c.row, CAP_PLAIN[c.cap])} onClick={() => onSave(withCell(stored, c.row, c.cap, null), t.removed(`${agentLabel(c.row)} · ${CAP_PLAIN[c.cap]}`))}>{t.remove}</Button>}
            </li>
          ))}
        </ul>
      )}
      {edit && (
        <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); onSave(withCell(stored, chosen, cap, decision), t.saved(`${agentLabel(chosen)} · ${CAP_PLAIN[cap]}: ${DECISION_LABEL[decision]}`)); }}>
          <select aria-label={t.agent} className={SELECT} value={chosen} onChange={(e) => setRow(e.target.value)}>{agents.map((a) => <option key={a} value={a}>{agentLabel(a)}</option>)}</select>
          <select aria-label={t.what} className={SELECT} value={cap} onChange={(e) => setCap(e.target.value as Capability)}>{CAPABILITIES.map((c) => <option key={c} value={c}>{CAP_PLAIN[c]}</option>)}</select>
          <select aria-label={t.choice} className={SELECT} value={decision} onChange={(e) => setDecision(e.target.value as Decision)}>{DECISIONS.map((d) => <option key={d} value={d}>{DECISION_LABEL[d]}</option>)}</select>
          <Button type="submit" size="sm" variant="outline" disabled={busy}>{t.add}</Button>
          {cells.length > 0 && <Button size="sm" variant="ghost" type="button" disabled={busy} className="ml-auto" onClick={() => onSave({}, t.removedAll)}>{t.resetAll}</Button>}
        </form>
      )}
    </div>
  );
}
