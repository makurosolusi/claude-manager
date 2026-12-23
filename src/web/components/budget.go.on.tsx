import type { GoOnSettings as GoOn } from "../../config/config.smart.ts";
import { CHECK_BOX, CHECK_ROW, Panel } from "@/components/budget.panel.tsx";
import type { SmartPatch } from "@/lib/smart.client.ts";

const ROWS: readonly { key: keyof GoOn; label: string }[] = [
  { key: "afterAdd", label: "When I press +$5 for today" },
  { key: "newDay", label: "At midnight, when a new day begins" },
];

/** Whether work a limit cut goes on without him; each change saves at once. */
export function GoOnAfterPause({ goOn, readOnly, busy, onSave }: { goOn: GoOn; readOnly: boolean; busy: boolean; onSave: (patch: SmartPatch) => Promise<boolean> }) {
  return (
    <Panel title="Go on by itself after a pause" hint="A chat a limit stopped in the middle of an open request goes on once, within 12 hours. It costs money again. A chat you stopped stays stopped.">
      {ROWS.map((r) => (
        <label key={r.key} className={CHECK_ROW}>
          <input type="checkbox" checked={goOn[r.key]} disabled={readOnly || busy} className={CHECK_BOX} onChange={(e) => void onSave({ goOn: { [r.key]: e.target.checked } })} />
          {r.label}
        </label>
      ))}
    </Panel>
  );
}
