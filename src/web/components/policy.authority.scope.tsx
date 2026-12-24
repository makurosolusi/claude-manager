import { ShieldAlert } from "lucide-react";
import { useId } from "react";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { type DelegationPatch, isHighRisk, SCOPE_CAPS, toggleCap } from "@/lib/authority.client.ts";
import { CAP_PLAIN } from "@/lib/protection.text.ts";
import type { Capability, DelegationConfig } from "../../policy/policy.types.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { highRisk: "High risk", advanced: "Advanced", upTo: "Grants last up to", hours: (n: number) => `${n} h`, minutes: (n: number) => `${n} min` },
  { highRisk: "Risiko tinggi", advanced: "Lanjutan", upTo: "Izin berlaku paling lama", hours: (n) => `${n} jam`, minutes: (n) => `${n} menit` },
);

const FOCUS = "focus-ring";
/** Grant length choices in minutes (stored as minutes). */
export const GRANT_MINUTES = [60, 240, 720, 1440] as const;
export const grantLabel = (min: number): string => (min % 60 === 0 ? SAY().hours(min / 60) : SAY().minutes(min));

/** One checkbox per capability with its plain name; push, secrets, settings and delete carry a "High risk" badge. */
export function CapChecks({ caps, disabled, onChange }: { caps: readonly Capability[]; disabled: boolean; onChange: (caps: Capability[]) => void }) {
  return (
    <div className="grid gap-x-4 gap-y-1 sm:grid-cols-2 lg:grid-cols-3">
      {SCOPE_CAPS.map((cap) => (
        <label key={cap} className="flex min-h-11 items-center gap-2 text-sm sm:min-h-8">
          <input type="checkbox" className={`size-4 ${FOCUS}`} checked={caps.includes(cap)} disabled={disabled} onChange={(e) => onChange(toggleCap(caps, cap, e.target.checked))} />
          <span>{CAP_PLAIN[cap]}</span>
          {isHighRisk(cap) && <ToneBadge tone="danger" icon={ShieldAlert}>{SAY().highRisk}</ToneBadge>}
        </label>
      ))}
    </div>
  );
}

interface Props { delegation: DelegationConfig; readOnly: boolean; busy: boolean; onSave: (patch: DelegationPatch) => void }

/** What managers may grant: the capabilities, and under Advanced how long a grant lasts. Saves on each change. */
export function ScopeEditor({ delegation, readOnly, busy, onSave }: Props) {
  const id = useId();
  const off = readOnly || busy;
  const known: readonly number[] = GRANT_MINUTES;
  // A length set elsewhere (CLI) stays selectable, so opening Advanced never changes it.
  const options = known.includes(delegation.maxTtlMin) ? known : [...known, delegation.maxTtlMin].sort((a, b) => a - b);
  return (
    <div className="flex flex-col gap-3">
      <CapChecks caps={delegation.caps} disabled={off} onChange={(caps) => onSave({ caps })} />
      <details className="text-sm">
        <summary className={`min-h-11 cursor-pointer py-2 text-muted-foreground sm:min-h-0 ${FOCUS}`}>{SAY().advanced}</summary>
        <label htmlFor={`${id}-ttl`} className="mt-2 flex flex-wrap items-center gap-2">
          {SAY().upTo}
          <select id={`${id}-ttl`} className={`min-h-11 rounded-md border bg-background px-2 text-sm sm:min-h-8 ${FOCUS}`} value={delegation.maxTtlMin} disabled={off}
            onChange={(e) => onSave({ maxTtlMin: Number(e.target.value) })}>
            {options.map((m) => <option key={m} value={m}>{grantLabel(m)}</option>)}
          </select>
        </label>
      </details>
    </div>
  );
}
