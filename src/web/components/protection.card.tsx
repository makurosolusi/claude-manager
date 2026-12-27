import { Shield } from "lucide-react";
import { Choice } from "@/components/choice.tsx";
import { Panel } from "@/components/panel.tsx";
import { PROTECT_MODES, PROTECT_TEXT } from "@/lib/protection.text.ts";
import type { PolicyResponse, Protect } from "../../server/policy.types.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { title: "Protection", byDefault: "default" },
  { title: "Protection", byDefault: "bawaan" },
);

interface Props { policy: Pick<PolicyResponse, "protect" | "can_apply">; writable: boolean; busy: boolean; onChange: (mode: Protect) => void }

/** The one protection setting: three choices, applied at once. */
export function ProtectionCard({ policy, writable, busy, onChange }: Props) {
  const t = SAY();
  return (
    <Panel icon={Shield} title={t.title}>
      <div className="grid gap-2 md:grid-cols-3" role="radiogroup" aria-label={t.title}>
        {PROTECT_MODES.map((m) => (
          <Choice key={m} name="protect" checked={policy.protect === m} disabled={busy || !writable || !policy.can_apply} title={PROTECT_TEXT[m][0]}
            badge={m === "off" ? t.byDefault : undefined} text={PROTECT_TEXT[m][1]} onChange={() => onChange(m)} />
        ))}
      </div>
    </Panel>
  );
}
