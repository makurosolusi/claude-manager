import type { DivisionChoices } from "../../server/managers.types.ts";
import { DEFAULT_DIVISION } from "@/lib/division.choice.ts";

const CONTROL = "h-11 w-full rounded-md border border-input bg-background px-3 text-sm outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:opacity-60 sm:h-9 dark:bg-input/30";

/** Division picker for starting a manager: Default first, then the divisions. Renders nothing while there are no explicit divisions. */
export function DivisionSelect({ choices, value, onChange, disabled }: { choices: DivisionChoices | undefined; value: string | undefined; onChange: (id: string) => void; disabled?: boolean }) {
  if (!choices || choices.divisions.length === 0 || value === undefined) return null;
  return (
    <label className="flex flex-col gap-1">
      <span className="text-sm font-medium">Division</span>
      <select value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} className={CONTROL}>
        <option value={DEFAULT_DIVISION}>Default</option>
        {choices.divisions.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
      </select>
    </label>
  );
}
