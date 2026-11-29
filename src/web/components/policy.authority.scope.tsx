import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { type DelegationPatch, SCOPE_CAPS, toggleCap } from "@/lib/authority.client.ts";
import { riskOf } from "@/lib/approval.summary.ts";
import type { Capability, DelegationConfig } from "../../policy/policy.types.ts";

const INPUT = "h-8 w-24 rounded-md border bg-background px-2 text-sm tabular-nums";

/** One checkbox per capability; shell and mcp carry a "high risk" badge. */
export function CapChecks({ caps, disabled, onChange }: { caps: readonly Capability[]; disabled: boolean; onChange: (caps: Capability[]) => void }) {
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-2">
      {SCOPE_CAPS.map((cap) => (
        <label key={cap} className="flex min-h-11 items-center gap-1.5 text-sm sm:min-h-0">
          <input type="checkbox" checked={caps.includes(cap)} disabled={disabled} onChange={(e) => onChange(toggleCap(caps, cap, e.target.checked))} />
          <span className="font-mono">{cap}</span>
          {riskOf({ capability: cap, decision: "allow" }) === "high" && <Badge variant="destructive">high risk</Badge>}
        </label>
      ))}
    </div>
  );
}

interface Props { delegation: DelegationConfig; readOnly: boolean; busy: boolean; names: Record<string, string>; onSave: (patch: DelegationPatch) => void }

/** The scope the owner sets: allowed caps, max grant length and per-manager overrides. Saves on each change. */
export function ScopeEditor({ delegation, readOnly, busy, names, onSave }: Props) {
  const off = readOnly || busy;
  const overrides = Object.entries(delegation.managers ?? {});
  const setOverride = (id: string, caps: Capability[] | null) => {
    const next = { ...delegation.managers };
    if (caps) next[id] = caps;
    else delete next[id];
    onSave({ managers: Object.keys(next).length ? next : null });
  };
  return (
    <div className="flex flex-col gap-3">
      <CapChecks caps={delegation.caps} disabled={off} onChange={(caps) => onSave({ caps })} />
      <label className="flex items-center gap-2 text-sm">
        Max grant length (minutes)
        <input key={delegation.maxTtlMin} className={INPUT} type="number" min={1} defaultValue={delegation.maxTtlMin} disabled={off}
          onBlur={(e) => Number(e.target.value) !== delegation.maxTtlMin && onSave({ maxTtlMin: Number(e.target.value) })} />
      </label>
      <div className="flex flex-col gap-2">
        <h3 className="text-xs font-medium text-muted-foreground">Per-manager overrides</h3>
        {!overrides.length && <p className="text-sm text-muted-foreground">None: every manager gets the scope above.</p>}
        {overrides.map(([id, caps]) => (
          <div key={id} className="flex flex-col gap-1 rounded-md border p-2">
            <span className="flex items-center justify-between gap-2 font-mono text-sm">{names[id] ?? id}
              {!readOnly && <Button size="xs" variant="outline" disabled={busy} onClick={() => setOverride(id, null)}>Remove</Button>}</span>
            <CapChecks caps={caps} disabled={off} onChange={(next) => setOverride(id, next)} />
          </div>
        ))}
        {!readOnly && !!Object.keys(names).length && (
          <select aria-label="Add an override" className="h-8 w-fit rounded-md border bg-background px-2 text-sm outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:min-h-11" value="" disabled={busy} onChange={(e) => e.target.value && setOverride(e.target.value, delegation.caps)}>
            <option value="">Add an override…</option>
            {Object.entries(names).filter(([id]) => !(id in (delegation.managers ?? {}))).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
        )}
      </div>
    </div>
  );
}
