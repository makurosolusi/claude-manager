import { useState } from "react";
import { needsConfirm } from "../../claude/env.confirm.ts";
import type { ClaudeScope, EffectiveKey, SettingsView, WritableScope } from "../../server/claude.types.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { SaveTo } from "@/components/claude.settings.control.tsx";
import { TAP } from "@/components/claude.ui.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";

// Write-only env values (PLAN/18 §9, §10): a value is typed into a password input that is never prefilled, and the
// server never sends one back.

export const SET_NEW_VALUE = "Set new value…";
export const ADD_ENV = "Add env variable";
/** Mirrors the server's rule (env.write.ts), which decides: these names redirect where requests go. */
export const REDIRECT_WARNING = "requests go to this address";
export const REMOVE_ENV_BODY = "The variable is removed from this settings file. A backup of the file is kept.";
const NAME_PATTERN = "[A-Za-z_][A-Za-z0-9_]{0,127}";
const SCOPE_LABEL: Record<ClaudeScope, string> = { managed: "Managed settings", user: "User settings", project: "Project settings", local: "Local settings" };

export { needsConfirm };

/** Where Remove writes: the file that holds the value, or why it can't be removed. */
export type RemoveTarget = { scope: WritableScope; label: string; path: string | null } | { reason: string };

/** Remove targets the scope that actually holds `k` (not "Save to"); managed, claude-manager-owned and read-only files give a reason. */
export function removeTarget(view: SettingsView, k: EffectiveKey): RemoveTarget {
  if (k.source === null) return { reason: "not set in any file" };
  if (k.lockedBy === "claude-manager") return { reason: "set by claude-manager; change it on the Agents or Protection page" };
  if (k.source === "managed" || k.lockedBy === "managed") return { reason: "set by managed settings; it can't be removed here" };
  const files = view.sources.filter((s) => s.scope === k.source);
  const file = files.find((s) => !s.readOnly);
  if (files.length && !file) return { reason: `${SCOPE_LABEL[k.source]} are read-only here` };
  return { scope: k.source, label: SCOPE_LABEL[k.source], path: file?.path ?? null };
}

/** Name (only when `name` is not given) and a password-type value; a redirecting name shows the warning before Save. */
export function EnvValueForm({ name, busy, onSave, onCancel }: { name?: string; busy: boolean; onSave: (name: string, value: string) => void; onCancel?: () => void }) {
  const [n, setN] = useState(name ?? "");
  const [value, setValue] = useState("");
  const redirect = needsConfirm(n);
  return (
    <form className="flex flex-wrap items-center gap-1.5" onSubmit={(e) => { e.preventDefault(); if (n && value) onSave(n, value); }}>
      {name === undefined && (
        <Input aria-label="Variable name" value={n} required pattern={NAME_PATTERN} disabled={busy} onChange={(e) => setN(e.target.value)} className="h-11 w-44 font-mono sm:h-8" />
      )}
      <Input
        aria-label={`New value for ${n || "the variable"}`} type="password" autoComplete="new-password" value={value} required disabled={busy}
        onChange={(e) => setValue(e.target.value)} className="h-11 w-44 sm:h-8"
      />
      {redirect && <p role="note" className="w-full text-xs text-tone-warning-fg">{REDIRECT_WARNING}</p>}
      <Button type="submit" size="xs" variant="outline" disabled={busy} className={TAP}>{redirect ? "Save anyway" : "Save variable"}</Button>
      {onCancel && <Button type="button" size="xs" variant="ghost" disabled={busy} onClick={onCancel} className={TAP}>Cancel</Button>}
    </form>
  );
}

/** Confirm title naming the file Remove will write, e.g. "Remove FOO from Local settings (/p/.claude/settings.local.json)?". */
export const removeTitle = (name: string, t: Extract<RemoveTarget, { scope: WritableScope }>): string => `Remove ${name} from ${t.label}${t.path ? ` (${t.path})` : ""}?`;

/** Controls of one env row: "Set new value…" opens an empty form; Remove asks first. `null` removes. */
export function EnvControl({ name, target, busy, onSave }: { name: string; target: RemoveTarget; busy: boolean; onSave: (value: string | null) => void }) {
  const [open, setOpen] = useState(false);
  const [ask, setAsk] = useState(false);
  if (open) return <EnvValueForm name={name} busy={busy} onCancel={() => setOpen(false)} onSave={(_, v) => { setOpen(false); onSave(v); }} />;
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      <Button size="xs" variant="outline" disabled={busy} onClick={() => setOpen(true)} className={TAP}>{SET_NEW_VALUE}</Button>
      {"scope" in target ? (
        <>
          <Button size="xs" variant="outline" disabled={busy} onClick={() => setAsk(true)} className={TAP}>Remove variable</Button>
          <ConfirmDialog
            open={ask} title={removeTitle(name, target)} body={REMOVE_ENV_BODY} confirmLabel="Remove variable" destructive busy={busy}
            onCancel={() => setAsk(false)} onConfirm={() => { setAsk(false); onSave(null); }}
          />
        </>
      ) : <span className="text-xs text-muted-foreground">Can't remove: {target.reason}</span>}
    </span>
  );
}

/** "Add env variable": a collapsed form for a new name; a rename is a Remove plus an add. */
export function EnvAdd({ hasProject, busy, onSave }: { hasProject: boolean; busy: boolean; onSave: (name: string, value: string, scope: WritableScope) => void }) {
  const [scope, setScope] = useState<WritableScope>(hasProject ? "local" : "user"); // same default as the Settings edit dialog
  return (
    <details className="flex flex-col gap-2 text-sm">
      <summary className="min-h-11 cursor-pointer py-2 sm:min-h-0">{ADD_ENV}</summary>
      <SaveTo scope={hasProject ? scope : "user"} hasProject={hasProject} onChange={setScope} />
      <EnvValueForm busy={busy} onSave={(n, v) => onSave(n, v, hasProject ? scope : "user")} />
    </details>
  );
}
