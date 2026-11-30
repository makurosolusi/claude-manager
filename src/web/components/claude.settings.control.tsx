import { useId } from "react";
import type { EditableKind, WritableScope } from "../../server/claude.types.ts";
import { Switch } from "@/components/claude.ui.tsx";
import { Input } from "@/components/ui/input.tsx";

export const SHARED_WARNING = "shared: committed files reach teammates";
/** Prefix of effective keys that are environment variables. */
export const ENV_PREFIX = "env.";
const SELECT = "h-11 rounded-md border border-input bg-background px-2 text-sm outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:opacity-60 sm:h-9";

/** Draft text of a non-env value: booleans stay booleans, everything else is the string the input shows. */
export const draftOf = (kind: EditableKind, v: unknown): unknown => (kind.type === "bool" ? v === true : v === undefined || v === null ? "" : String(v));

/** The value a draft saves as; `null` deletes the key from the chosen file. */
export const valueOf = (kind: EditableKind, draft: unknown): unknown =>
  kind.type === "bool" ? draft === true : draft === "" ? null : kind.type === "int" ? Number(draft) : draft;

/** Draft control for one allowlisted key (no saving here): an On/Off switch, a select, or a text or number input. */
export function DraftControl({ name, kind, draft, busy, onChange }: { name: string; kind: Exclude<EditableKind, { type: "env" }>; draft: unknown; busy: boolean; onChange: (v: unknown) => void }) {
  if (kind.type === "bool") {
    return (
      <span className="flex items-center gap-2 text-sm">
        <Switch on={draft === true} label={name} busy={busy} onToggle={() => onChange(draft !== true)} />
        <span aria-hidden>{draft === true ? "On" : "Off"}</span>
      </span>
    );
  }
  if (kind.type === "enum") {
    return (
      <select aria-label={name} value={String(draft)} disabled={busy} className={SELECT} onChange={(e) => onChange(e.target.value)}>
        <option value="">(unset)</option>
        {kind.values.map((v) => <option key={v} value={v}>{v}</option>)}
      </select>
    );
  }
  const num = kind.type === "int";
  return (
    <Input
      aria-label={name} value={String(draft)} disabled={busy} onChange={(e) => onChange(e.target.value)} className="h-11 w-full sm:h-9"
      {...(num ? { type: "number", min: kind.min, max: kind.max } : { maxLength: kind.max })}
    />
  );
}

/** "Save to" radio group; Project shows the shared-file warning. */
export function SaveTo({ scope, hasProject, onChange }: { scope: WritableScope; hasProject: boolean; onChange: (s: WritableScope) => void }) {
  const name = useId();
  const opts: [WritableScope, string][] = hasProject ? [["local", "Local"], ["project", "Project"], ["user", "User"]] : [["user", "User"]];
  return (
    <fieldset className="flex flex-col gap-1">
      <legend className="mb-1 text-sm font-medium text-foreground">Save to</legend>
      <div className="flex flex-wrap gap-x-4">
        {opts.map(([v, label]) => (
          <label key={v} className="flex min-h-11 items-center gap-1.5 text-sm text-foreground max-sm:min-w-11 max-sm:px-2 sm:min-h-8">
            <input type="radio" name={name} value={v} checked={scope === v} onChange={() => onChange(v)} />{label}
          </label>
        ))}
      </div>
      {scope === "project" && <p role="note" className="text-xs text-tone-warning-fg">{SHARED_WARNING}</p>}
    </fieldset>
  );
}
