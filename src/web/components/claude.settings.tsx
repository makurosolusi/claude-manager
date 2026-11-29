import { useState } from "react";
import type { EditableKind, EffectiveKey, SettingsView, WritableScope } from "../../server/claude.types.ts";
import { EnvAdd, EnvControl, needsConfirm, removeTarget } from "@/components/claude.env.tsx";
import { SettingsRaw } from "@/components/claude.settings.raw.tsx";
import { SourceBadge } from "@/components/claude.source.badge.tsx";
import { Async, ClaudeNotice, Scroll, Switch, TABLE, TAP, TD, TH } from "@/components/claude.ui.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { etagForScope, noOpText, patchEnv, patchSetting, useClaude, useClaudeWrite } from "@/lib/claude.api.ts";
import { UI_ICON } from "@/lib/icon.map.ts";

export const SHARED_WARNING = "shared: committed files reach teammates";
export const APPROX_NOTE = "Approximation; /status in a session is authoritative. --settings and env vars are not visible here.";
/** Value cell of an allowlisted key no file sets. */
export const NOT_SET = "not set";
const LOCK_TEXT ={ managed: "Set by managed settings", "claude-manager": "Set by claude-manager; change it on the Roles or Policy page" };
const ENV_PREFIX = "env.";
const SELECT = "h-11 rounded-md border border-input bg-background px-2 text-sm outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:opacity-60 sm:h-8";

/** A merged value as short text; strings stay bare, everything else is JSON. */
export const showValue = (v: unknown): string => (typeof v === "string" ? v : JSON.stringify(v));

/** Inline control for one editable key; `null` from the control means "delete the key". */
function Control({ k, kind, view, busy, onSave }: { k: EffectiveKey; kind: EditableKind; view: SettingsView; busy: boolean; onSave: (v: unknown, removeScope?: WritableScope) => void }) {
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
      <Button type="submit" size="xs" variant="outline" disabled={busy} className={TAP}>Save</Button>
    </form>
  );
}

/** "Save to" scope for edits; Project shows the shared warning. */
export function SaveTo({ scope, hasProject, onChange }: { scope: WritableScope; hasProject: boolean; onChange: (s: WritableScope) => void }) {
  return (
    <div className="flex flex-col gap-1">
      <label className="flex min-h-11 items-center gap-2 text-sm sm:min-h-0">
        Save to
        <select value={scope} className={SELECT} onChange={(e) => onChange(e.target.value as WritableScope)}>
          {hasProject && <option value="local">Local</option>}
          {hasProject && <option value="project">Project</option>}
          <option value="user">User</option>
        </select>
      </label>
      {scope === "project" && <p role="note" className="text-xs text-tone-warning-fg">{SHARED_WARNING}</p>}
    </div>
  );
}

/** The effective table: key, value, source, overrides, and an edit control or lock per row. */
export function SettingsTable({ view, readOnly, pending, onSave }: { view: SettingsView; readOnly: boolean; pending: string | null; onSave: (key: string, value: unknown, removeScope?: WritableScope) => void }) {
  if (!view.effective.length) return <p className="py-4 text-sm text-muted-foreground">No settings are set here yet.</p>;
  // Any pending write disables every control: a second write would carry the etag the first one just changed (412).
  const busy = pending !== null;
  return (
    <Scroll>
      <table className={TABLE}>
        <thead><tr><th className={TH}>Key</th><th className={TH}>Value</th><th className={TH}>Source</th>{!readOnly && <th className={TH}>Edit</th>}</tr></thead>
        <tbody className="divide-y">
          {view.effective.map((k) => (
            <tr key={k.key}>
              <td className={`${TD} font-mono text-xs`}>{k.key}</td>
              <td className={`${TD} max-w-80 font-mono text-xs break-all`}>{k.source === null ? <span className="font-sans text-muted-foreground">{NOT_SET}</span> : showValue(k.value)}</td>
              <td className={TD}>
                <div className="flex flex-wrap items-center gap-1.5">
                  {k.source !== null && <SourceBadge scope={k.source} />}
                  {k.overridden.length > 0 && <span className="text-xs text-muted-foreground">overrides {k.overridden.map((o) => o.scope).join(", ")}</span>}
                </div>
              </td>
              {!readOnly && (
                <td className={TD}>
                  {k.lockedBy ? (
                    <span className="inline-flex items-center gap-1 text-xs text-muted-foreground"><UI_ICON.lock aria-hidden className="size-3.5 shrink-0" />{LOCK_TEXT[k.lockedBy]}</span>
                  ) : k.editable ? (
                    <Control k={k} kind={k.editable} view={view} busy={busy} onSave={(v, s) => onSave(k.key, v, s)} />
                  ) : null}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </Scroll>
  );
}

/** Settings tab: fetches `/settings` only; edits PATCH one key into the chosen scope's file with that file's etag. */
export function SettingsTab({ project, readOnly }: { project: string | undefined; readOnly: boolean }) {
  const [tick, setTick] = useState(0);
  const reload = () => setTick((t) => t + 1);
  const [scope, setScope] = useState<WritableScope>(project ? "local" : "user");
  const [raw, setRaw] = useState(false);
  const state = useClaude<SettingsView>("/settings", project, tick);
  const w = useClaudeWrite(reload);
  // Env values go to their own write-only route; its answer never carries a value, so the tab just reloads.
  const saveEnv = (view: SettingsView, name: string, value: string | null, target: WritableScope = scope) => void w.run(`env.${name}`, async () => {
    const res = await patchEnv(project, target, name, value, value !== null && needsConfirm(name), etagForScope(view, target));
    return res.changed ? "Saved." : `Nothing changed in ${target} settings`;
  });
  return (
    <div className="flex flex-col gap-3">
      <ClaudeNotice notice={w.notice} onClose={w.clear} onReload={reload} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        {readOnly ? <p className="text-xs text-muted-foreground">Read-only dashboard: settings show but cannot be changed.</p> : <SaveTo scope={scope} hasProject={!!project} onChange={setScope} />}
        <Button size="sm" variant="outline" aria-pressed={raw} onClick={() => setRaw(!raw)} className={TAP}>{raw ? "Effective" : "Raw"}</Button>
      </div>
      <Async state={state} what="settings" reload={reload}>
        {(view) => (
          <>
            {view.warnings.map((m) => <p key={m} role="status" className="text-xs text-tone-warning-fg">{m}</p>)}
            {raw ? <SettingsRaw sources={view.sources} /> : (
              <SettingsTable
                view={view} readOnly={readOnly} pending={w.pending}
                onSave={(key, value, removeScope) => key.startsWith(ENV_PREFIX) ? saveEnv(view, key.slice(ENV_PREFIX.length), value as string | null, removeScope)
                  : void w.run(key, async () => noOpText(view, await patchSetting(project, scope, key, value, etagForScope(view, scope)), scope, key) ?? undefined)}
              />
            )}
            {!readOnly && !raw && <EnvAdd busy={w.pending !== null} onSave={(name, value) => saveEnv(view, name, value)} />}
            <p className="text-xs text-muted-foreground">{APPROX_NOTE}</p>
          </>
        )}
      </Async>
    </div>
  );
}
