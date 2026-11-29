import { useId } from "react";
import type { RoutingMode } from "../../config/config.smart.ts";
import { CHECK_BOX, CHECK_ROW, FIELD_ROW, Panel, SELECT } from "@/components/budget.panel.tsx";
import type { SmartPatch } from "@/lib/smart.client.ts";

const MODES: { value: RoutingMode; label: string; text: string }[] = [
  { value: "auto", label: "Auto", text: "Built-in subagents run on cheaper models unless a call names one." },
  { value: "saver", label: "Saver", text: "Like Auto, and refuses per-call upgrades above the role's tier." },
  { value: "off", label: "Off", text: "Nothing is rewritten; every subagent runs as asked." },
];
export const PLAN_GUARD_TEXT = "Keeps plan mode on the manager's model (stops a hidden Sonnet switch)";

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
  const mode = MODES.find((m) => m.value === routing) ?? MODES[0]!;
  return (
    <Panel title="Routing" hint="Applies to built-in subagents only. At 80% of a limit the budget forces Saver whatever is set here.">
      <label className={FIELD_ROW}>
        <span className="w-28 shrink-0">Routing mode</span>
        <select value={routing} disabled={readOnly || busy} aria-describedby={`${id}-r`} className={SELECT} onChange={(e) => void onSave({ routing: e.target.value as RoutingMode })}>
          {MODES.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
        </select>
      </label>
      <p id={`${id}-r`} className="text-xs text-muted-foreground">{mode.text}</p>
      <label className={CHECK_ROW}>
        <input type="checkbox" checked={planGuard} disabled={readOnly || busy} aria-describedby={`${id}-g`} className={CHECK_BOX} onChange={(e) => void onSave({ planGuard: e.target.checked })} />
        Plan guard
      </label>
      <p id={`${id}-g`} className="text-xs text-muted-foreground">{PLAN_GUARD_TEXT}</p>
    </Panel>
  );
}
