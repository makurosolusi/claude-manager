import { useState } from "react";
import type { EditableKind, EffectiveKey, SettingsView, WritableScope } from "../../server/claude.types.ts";
import { EnvControl, removeTarget } from "@/components/claude.env.tsx";
import { Switch, TAP } from "@/components/claude.ui.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";

export const SHARED_WARNING = "shared: committed files reach teammates";
/** Prefix of effective keys that are environment variables. */
export const ENV_PREFIX = "env.";
const SELECT = "h-11 rounded-md border border-input bg-background px-2 text-sm outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:opacity-60 sm:h-8";

/** Inline control for one editable key; `null` from the control means "delete the key". */
export function Control({ k, kind, view, busy, onSave }: { k: EffectiveKey; kind: EditableKind; view: SettingsView; busy: boolean; onSave: (v: unknown, removeScope?: WritableScope) => void }) {
  const [draft, setDraft] = useState(k.value === undefined ? "" : String(k.value));
  if (kind.type === "env") {
    // Remove goes to the file that holds the value; setting a new value goes to "Save to".
    const target = removeTarget(view, k);
    return <EnvControl name={k.key.slice(ENV_PREFIX.length)} target={target} busy={busy} onSave={(v) => onSave(v, v === null && "scope" in target ? target.scope : undefined)} />;
  }
  if (kind.type === "bool") return <Switch on={k.value === true} label={k.key} busy={busy} onToggle={() => onSave(k.value !== true)} />;
  if (kind.type === "enum") {
    return (
      <select aria-label={k.key} value={String(k.value ?? "")} disabled={busy} className={SELECT} onChange={(e) => onSave(e.target.value || null)}>
        <option value="">(unset)</option>
        {kind.values.map((v) => <option key={v} value={v}>{v}</option>)}
      </select>
    );
  }
  const num = kind.type === "int";
  return (
    <form className="flex items-center gap-1.5" onSubmit={(e) => { e.preventDefault(); onSave(draft === "" ? null : num ? Number(draft) : draft); }}>
      <Input
        aria-label={k.key} value={draft} disabled={busy} onChange={(e) => setDraft(e.target.value)} className="h-11 w-40 sm:h-8"
        {...(num ? { type: "number", min: kind.min, max: kind.max } : kind.type === "string" ? { maxLength: kind.max } : {})}
      />
      <Button type="submit" size="xs" variant="outline" disabled={busy} className={TAP}>Save setting</Button>
    </form>
  );
}

/** "Save to" scope for edits; Project shows the shared warning. */
export function SaveTo({ scope, hasProject, onChange }: { scope: WritableScope; hasProject: boolean; onChange: (s: WritableScope) => void }) {
  return (
    <div className="flex flex-col gap-1">
      <label className="flex min-h-11 items-center gap-2 text-sm sm:min-h-0">
        Save to
        <select value={scope} className={`${SELECT} max-sm:min-h-11`} onChange={(e) => onChange(e.target.value as WritableScope)}>
          {hasProject && <option value="local">Local</option>}
          {hasProject && <option value="project">Project</option>}
          <option value="user">User</option>
        </select>
      </label>
      {scope === "project" && <p role="note" className="text-xs text-tone-warning-fg">{SHARED_WARNING}</p>}
    </div>
  );
}
