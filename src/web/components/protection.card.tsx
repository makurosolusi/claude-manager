import { Choice } from "@/components/choice.tsx";
import { Panel } from "@/components/panel.tsx";
import { PROTECT_MODES, PROTECT_TEXT } from "@/lib/protection.text.ts";
import type { PolicyResponse, Protect } from "../../server/policy.types.ts";

interface Props { policy: Pick<PolicyResponse, "protect" | "can_apply">; writable: boolean; busy: boolean; onChange: (mode: Protect) => void }

/** The one protection setting: three choices, applied at once. */
export function ProtectionCard({ policy, writable, busy, onChange }: Props) {
  return (
    <Panel title="Protection">
      <div className="grid gap-2 md:grid-cols-3" role="radiogroup" aria-label="Protection">
        {PROTECT_MODES.map((m) => (
          <Choice key={m} name="protect" checked={policy.protect === m} disabled={busy || !writable || !policy.can_apply} title={PROTECT_TEXT[m][0]}
            badge={m === "off" ? "default" : undefined} text={PROTECT_TEXT[m][1]} onChange={() => onChange(m)} />
        ))}
      </div>
      {writable && !policy.can_apply && <p className="text-xs text-muted-foreground">Needs the installed binary: run <code className="font-mono">claude-manager dashboard</code>.</p>}
    </Panel>
  );
}
