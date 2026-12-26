import type { DivisionChoices } from "../../server/managers.types.ts";
import { Select } from "@/components/ui/select.tsx";
import { DEFAULT_DIVISION } from "@/lib/division.choice.ts";

/** Division picker for starting a manager: Default first, then the divisions. Renders nothing while there are no explicit divisions. */
export function DivisionSelect({ choices, value, onChange, disabled }: { choices: DivisionChoices | undefined; value: string | undefined; onChange: (id: string) => void; disabled?: boolean }) {
  if (!choices || choices.divisions.length === 0 || value === undefined) return null;
  return (
    <label className="flex flex-col gap-1">
      <span className="text-sm font-medium">Division</span>
      <Select label="Division" value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
        <option value={DEFAULT_DIVISION}>Default</option>
        {choices.divisions.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
      </Select>
    </label>
  );
}
