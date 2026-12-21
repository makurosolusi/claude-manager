import { useState } from "react";
import type { EditableKind, EffectiveKey, SettingsView, WritableScope } from "../../server/claude.types.ts";
import { needsConfirm, REDIRECT_WARNING, REMOVE_ENV_BODY, removeTarget, removeTitle } from "@/components/claude.env.tsx";
import { SettingControl } from "@/components/claude.setting.input.tsx";
import { ENV_PREFIX, SaveTo } from "@/components/claude.settings.control.tsx";
import { Switch, TAP } from "@/components/claude.ui.tsx";
import { draftError, draftOf, specFor, valueOf } from "@/lib/claude.setting.control.ts";
import { defaultHint } from "@/lib/claude.settings.catalog.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { UI_ICON } from "@/lib/icon.map.ts";

export const SAVE_SETTING = "Save setting";
export const LOCK_TEXT = { managed: "Set by managed settings", "claude-manager": "Set by claude-manager; change it on the Agents or Protection page" } as const;

/** Where an edit saves unless the viewer picks another file: Local when a project is open, else User. */
export const defaultScope = (hasProject: boolean): WritableScope => (hasProject ? "local" : "user");

export const STATUS_LINE_LOCK = "Kept by claude-manager so the status line works";
const TIER_MODEL_KEY = /^env\.ANTHROPIC_DEFAULT_(OPUS|SONNET|HAIKU)_MODEL$/;

/** Why a locked key is locked, in plain words, and the page that really changes it (none for managed settings). */
export function lockReason(by: keyof typeof LOCK_TEXT, key: string): { text: string; href?: string; link?: string } {
  if (by === "managed") return { text: LOCK_TEXT.managed };
  if (key === "statusLine" || key.startsWith("statusLine.")) return { text: STATUS_LINE_LOCK, href: "#/settings/claude-code?focus=statusline", link: "Status line setting" };
  if (TIER_MODEL_KEY.test(key)) return { text: "Set by claude-manager: the model behind each tier", href: "#/settings/budget?focus=models", link: "Models setting" };
  if (key === "agent") return { text: "Set by claude-manager: the main agent", href: "#/agents", link: "Agents page" };
  return { text: LOCK_TEXT["claude-manager"] };
}

/** Lock and the reason, for a row managed settings or claude-manager own; links the page that changes it when there is one. */
export function LockReason({ by, k }: { by: keyof typeof LOCK_TEXT; k: string }) {
  const r = lockReason(by, k);
  return (
    <span className="inline-flex min-w-0 flex-wrap items-center gap-x-1 text-xs text-muted-foreground">
      <UI_ICON.lock aria-hidden className="size-3.5 shrink-0" />{r.text}
      {r.href && <>{" · "}<a href={r.href} className="underline underline-offset-2 max-sm:inline-flex max-sm:min-h-11 max-sm:items-center">{r.link}</a></>}
    </span>
  );
}

/** Body of the edit dialog: the draft control (or a never-prefilled password field for env) and "Save to". */
function EditBody({ k, kind, draft, scope, hasProject, busy, onDraft, onScope }: {
  k: EffectiveKey; kind: EditableKind; draft: unknown; scope: WritableScope; hasProject: boolean; busy: boolean; onDraft: (v: unknown) => void; onScope: (s: WritableScope) => void;
}) {
  const name = k.key.startsWith(ENV_PREFIX) ? k.key.slice(ENV_PREFIX.length) : k.key;
  const spec = specFor(k.key);
  const error = kind.type === "env" ? null : draftError(kind, draft);
  return (
    <div className="flex flex-col gap-3 text-foreground">
      {kind.type === "env" ? (
        <>
          <Input aria-label={`New value for ${name}`} type="password" autoComplete="new-password" value={String(draft)} disabled={busy} onChange={(e) => onDraft(e.target.value)} className="h-11 sm:h-9" />
          {needsConfirm(name) && <p role="note" className="text-xs text-tone-warning-fg">{REDIRECT_WARNING}</p>}
        </>
      ) : (
        <>
          <SettingControl name={k.key} kind={kind} spec={spec} draft={draft} busy={busy} onChange={onDraft} />
          {error && <p role="alert" className="text-xs text-tone-danger-fg">{error}</p>}
          {spec && defaultHint(k.key, spec) && <p className="text-xs text-muted-foreground">{defaultHint(k.key, spec)}</p>}
        </>
      )}
      <SaveTo scope={scope} hasProject={hasProject} onChange={onScope} />
    </div>
  );
}

/** "Edit" for an allowlisted row: a dialog with the control, "Save to" and "Save setting". Env values are write-only. */
export function SettingEdit({ k, kind, hasProject, busy, onSave }: { k: EffectiveKey; kind: EditableKind; hasProject: boolean; busy: boolean; onSave: (value: unknown, scope: WritableScope) => void }) {
  const [open, setOpen] = useState(false);
  const env = kind.type === "env";
  const start = defaultScope(hasProject);
  const [draft, setDraft] = useState<unknown>(env ? "" : draftOf(kind, k.value, start));
  const [scope, setScope] = useState<WritableScope>(start);
  const close = () => setOpen(false);
  // The draft restarts from the current row value on every open, so a saved value never reopens stale.
  const show = () => { setDraft(env ? "" : draftOf(kind, k.value, start)); setScope(start); setOpen(true); };
  // A list starts from the entries of the file it saves to, so another file's entries are never copied into it.
  const pickScope = (s: WritableScope) => { setScope(s); if (kind.type === "list") setDraft(draftOf(kind, k.value, s)); };
  return (
    <>
      <Button size="xs" variant="outline" disabled={busy} aria-label={`Edit ${k.key}`} onClick={show} className={TAP}><UI_ICON.edit aria-hidden />Edit</Button>
      <ConfirmDialog
        open={open} title={`Edit ${k.key}`} busy={busy} onCancel={close} confirmDisabled={!env && draftError(kind, draft) !== null}
        confirmLabel={env && needsConfirm(k.key.slice(ENV_PREFIX.length)) ? "Save anyway" : SAVE_SETTING}
        body={open && <EditBody k={k} kind={kind} draft={draft} scope={scope} hasProject={hasProject} busy={busy} onDraft={setDraft} onScope={pickScope} />}
        onConfirm={() => {
          if (env && draft === "") return;
          close();
          onSave(env ? draft : valueOf(kind, draft), scope);
        }}
      />
    </>
  );
}

const WRITABLE: readonly string[] = ["user", "project", "local"];
/** The file a quick action writes: the one that holds the value, else where an edit starts. */
const targetScope = (k: EffectiveKey, hasProject: boolean): WritableScope => (k.source !== null && WRITABLE.includes(k.source) ? (k.source as WritableScope) : defaultScope(hasProject));

/** Inline switch of a boolean row: saves at once; an unset row shows the documented default. */
export function InlineSwitch({ k, hasProject, busy, onSave }: { k: EffectiveKey; hasProject: boolean; busy: boolean; onSave: (value: unknown, scope: WritableScope) => void }) {
  const on = typeof k.value === "boolean" ? k.value : specFor(k.key)?.default === true;
  return (
    <span className="flex items-center gap-2 text-sm">
      <Switch on={on} label={k.key} busy={busy} onToggle={() => onSave(!on, targetScope(k, hasProject))} />
      <span aria-hidden>{on ? "On" : "Off"}</span>
    </span>
  );
}

/** "Reset to default" for a row a writable file sets: removes the key from that file (the documented default applies again). */
export function ResetDefault({ k, busy, onReset }: { k: EffectiveKey; busy: boolean; onReset: (scope: WritableScope) => void }) {
  if (k.source === null || !WRITABLE.includes(k.source)) return null;
  const scope = k.source as WritableScope;
  return <Button size="xs" variant="outline" disabled={busy} aria-label={`Reset ${k.key} to default`} onClick={() => onReset(scope)} className={TAP}>Reset to default</Button>;
}

/** Remove for an env row: writes to the file that holds the value (not "Save to"), after a confirm; otherwise says why not. */
export function EnvRemove({ k, view, busy, onRemove }: { k: EffectiveKey; view: SettingsView; busy: boolean; onRemove: (scope: WritableScope) => void }) {
  const [ask, setAsk] = useState(false);
  const target = removeTarget(view, k);
  if (!("scope" in target)) return k.source === null ? null : <span className="text-xs text-muted-foreground">Can't remove: {target.reason}</span>;
  return (
    <>
      <Button size="xs" variant="outline" disabled={busy} onClick={() => setAsk(true)} className={TAP}>Remove variable</Button>
      <ConfirmDialog
        open={ask} title={removeTitle(k.key.slice(ENV_PREFIX.length), target)} body={REMOVE_ENV_BODY} confirmLabel="Remove variable" destructive busy={busy}
        onCancel={() => setAsk(false)} onConfirm={() => { setAsk(false); onRemove(target.scope); }}
      />
    </>
  );
}
