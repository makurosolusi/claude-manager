import { useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { agentLabel, CAP_PLAIN, DECISION_LABEL, handSet, withCell } from "@/lib/protection.text.ts";
import { CAPABILITIES, DECISIONS } from "../../policy/policy.presets.ts";
import type { Capability, Decision, PolicyMatrix } from "../../policy/policy.types.ts";
import type { PolicyResponse } from "../../server/policy.types.ts";

export const NO_CELLS = "You set nothing by hand.";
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
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">One agent, one thing it may or may not do. These hold in every mode.</p>
      {!cells.length ? <p className="text-sm">{NO_CELLS}</p> : (
        <ul className="flex flex-col divide-y">
          {cells.map((c) => (
            <li key={`${c.row}.${c.cap}`} className="flex flex-wrap items-center justify-between gap-2 py-1 text-sm">
              <span className="min-w-0 break-words">{agentLabel(c.row)} · {CAP_PLAIN[c.cap]}: <strong className="font-medium">{DECISION_LABEL[c.decision]}</strong></span>
              {edit && <Button size="sm" variant="outline" disabled={busy} aria-label={`Remove ${c.row} ${CAP_PLAIN[c.cap]}`} onClick={() => onSave(withCell(stored, c.row, c.cap, null), `Removed · ${agentLabel(c.row)} · ${CAP_PLAIN[c.cap]}`)}>Remove</Button>}
            </li>
          ))}
        </ul>
      )}
      {edit && (
        <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); onSave(withCell(stored, chosen, cap, decision), `Saved · ${agentLabel(chosen)} · ${CAP_PLAIN[cap]}: ${DECISION_LABEL[decision]}`); }}>
          <select aria-label="Agent" className={SELECT} value={chosen} onChange={(e) => setRow(e.target.value)}>{agents.map((a) => <option key={a} value={a}>{agentLabel(a)}</option>)}</select>
          <select aria-label="What" className={SELECT} value={cap} onChange={(e) => setCap(e.target.value as Capability)}>{CAPABILITIES.map((c) => <option key={c} value={c}>{CAP_PLAIN[c]}</option>)}</select>
          <select aria-label="Choice" className={SELECT} value={decision} onChange={(e) => setDecision(e.target.value as Decision)}>{DECISIONS.map((d) => <option key={d} value={d}>{DECISION_LABEL[d]}</option>)}</select>
          <Button type="submit" size="sm" variant="outline" disabled={busy}>Add</Button>
          {cells.length > 0 && <Button size="sm" variant="ghost" type="button" disabled={busy} className="ml-auto" onClick={() => onSave({}, "Removed everything you set by hand")}>Reset all</Button>}
        </form>
      )}
    </div>
  );
}
