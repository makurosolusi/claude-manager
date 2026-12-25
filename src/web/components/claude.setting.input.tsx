import { useId } from "react";
import type { SettingSpec } from "../../claude/settings.schema.ts";
import type { EditableKind } from "../../server/claude.types.ts";
import { ChipsControl, JsonControl } from "@/components/claude.setting.chips.tsx";
import { Switch } from "@/components/claude.ui.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Select } from "@/components/ui/select.tsx";
import { controlFor } from "@/lib/claude.setting.control.ts";
import { optionLabel } from "@/lib/claude.settings.catalog.ts";
import { DEFAULT_SAY, SETTINGS_SAY } from "@/lib/claude.settings.words.ts";

/**
 * The one control for a setting, chosen by its type: switch (boolean), radio (enum of up to four) or select (more),
 * number input with its range, combobox (suggestions, free typing allowed), chips (list) or JSON text. No saving here.
 */
export function SettingControl({ name, kind, spec, draft, busy, onChange }: {
  name: string; kind: Exclude<EditableKind, { type: "env" }>; spec: SettingSpec | null; draft: unknown; busy: boolean; onChange: (v: unknown) => void;
}) {
  const id = useId();
  const control = controlFor(kind, spec);
  if (kind.type === "bool") {
    return (
      <span className="flex items-center gap-2 text-sm">
        <Switch on={draft === true} label={name} busy={busy} onToggle={() => onChange(draft !== true)} />
        <span aria-hidden>{draft === true ? SETTINGS_SAY().on : SETTINGS_SAY().off}</span>
      </span>
    );
  }
  if (kind.type === "enum" && control === "radio") {
    return (
      <div role="radiogroup" aria-label={name} className="flex flex-wrap gap-x-4">
        {kind.values.map((v) => (
          <label key={v} title={v} className="flex min-h-11 items-center gap-1.5 text-sm sm:min-h-8">
            <input type="radio" name={id} value={v} checked={draft === v} disabled={busy} onChange={() => onChange(v)} />{optionLabel(name, v) ?? v}
          </label>
        ))}
      </div>
    );
  }
  if (kind.type === "enum") {
    return (
      <Select label={name} value={String(draft)} disabled={busy} onChange={(e) => onChange(e.target.value)}>
        <option value="">{DEFAULT_SAY().claudeDefault}</option>
        {kind.values.map((v) => <option key={v} value={v} title={v}>{optionLabel(name, v) ?? v}</option>)}
      </Select>
    );
  }
  if (kind.type === "list") return <ChipsControl name={name} items={draft as string[]} busy={busy} onChange={onChange} />;
  if (kind.type === "json") return <JsonControl name={name} text={String(draft)} busy={busy} onChange={onChange} />;
  const num = kind.type === "int";
  return (
    <>
      <Input
        aria-label={name} value={String(draft)} disabled={busy} onChange={(e) => onChange(e.target.value)} className="h-11 w-full sm:h-9"
        list={control === "combobox" ? `${id}-options` : undefined}
        {...(num ? { type: "number", min: kind.min, max: kind.max } : { maxLength: kind.max })}
      />
      {control === "combobox" && <datalist id={`${id}-options`}>{spec!.suggestions!.map((s) => <option key={s} value={s} label={optionLabel(name, s) ?? undefined} />)}</datalist>}
    </>
  );
}
