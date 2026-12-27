import { useId } from "react";
import { Workflow } from "lucide-react";
import type { RoutingMode } from "../../config/config.smart.ts";
import { FIELD_ROW, Panel, useSaved } from "@/components/budget.panel.tsx";
import { Select } from "@/components/ui/select.tsx";
import { Switch } from "@/components/ui/switch.tsx";
import type { SmartPatch } from "@/lib/smart.client.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    title: "Routing", hint: "Applies to built-in helpers only. The budget never changes it.", mode: "Routing mode", guard: "Plan guard",
    guardText: "Keeps plan mode on the manager's model (stops a hidden Sonnet switch)",
    modes: {
      auto: { label: "Auto", text: "Built-in helpers run on cheaper models unless a call names one." },
      saver: { label: "Saver", text: "Like Auto, and refuses per-call upgrades above the role's tier." },
      off: { label: "Off", text: "Nothing is rewritten; every helper runs as asked." },
    },
  },
  {
    title: "Routing", hint: "Hanya berlaku untuk helper bawaan. Anggaran tidak pernah mengubahnya.", mode: "Mode routing", guard: "Plan guard",
    guardText: "Plan mode tetap memakai model manager (mencegah pindah diam-diam ke Sonnet)",
    modes: {
      auto: { label: "Auto", text: "Helper bawaan memakai model lebih murah, kecuali panggilan menyebut model." },
      saver: { label: "Hemat", text: "Seperti Auto, dan menolak kenaikan model di atas tier perannya." },
      off: { label: "Mati", text: "Tidak ada yang diubah; setiap helper berjalan sesuai permintaan." },
    },
  },
);
const MODES: readonly RoutingMode[] = ["auto", "saver", "off"];

interface Props {
  routing: RoutingMode;
  planGuard: boolean;
  readOnly: boolean;
  busy: boolean;
  onSave: (patch: SmartPatch) => Promise<boolean>;
}

/** Subagent routing mode and the plan-mode guard; each change saves at once. */
export function RoutingSettings({ routing, planGuard, readOnly, busy, onSave }: Props) {
  const id = useId();
  const { saved, save } = useSaved(onSave);
  const t = SAY();
  const mode = MODES.includes(routing) ? routing : "auto";
  return (
    <Panel icon={Workflow} title={t.title}hint={t.hint} saved={saved}>
      <label className={FIELD_ROW}>
        <span className="w-28 shrink-0">{t.mode}</span>
        <Select label={t.mode} value={routing} disabled={readOnly || busy} aria-describedby={`${id}-r`} onChange={(e) => void save({ routing: e.target.value as RoutingMode })}>
          {MODES.map((m) => <option key={m} value={m}>{t.modes[m].label}</option>)}
        </Select>
      </label>
      <p id={`${id}-r`} className="text-xs text-muted-foreground">{t.modes[mode].text}</p>
      <Switch showLabel label={t.guard} checked={planGuard} disabled={readOnly} busy={busy} onCheckedChange={(on) => void save({ planGuard: on })} />
      <p className="text-xs text-muted-foreground">{t.guardText}</p>
    </Panel>
  );
}
