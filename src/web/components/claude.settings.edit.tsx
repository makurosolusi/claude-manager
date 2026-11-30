import { useState } from "react";
import type { EditableKind, EffectiveKey, SettingsView, WritableScope } from "../../server/claude.types.ts";
import { needsConfirm, REDIRECT_WARNING, REMOVE_ENV_BODY, removeTarget, removeTitle } from "@/components/claude.env.tsx";
import { DraftControl, draftOf, ENV_PREFIX, SaveTo, valueOf } from "@/components/claude.settings.control.tsx";
import { TAP } from "@/components/claude.ui.tsx";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { UI_ICON } from "@/lib/icon.map.ts";

export const SAVE_SETTING = "Save setting";
export const LOCK_TEXT = { managed: "Set by managed settings", "claude-manager": "Set by claude-manager; change it on the Agents or Protection page" } as const;

/** Where an edit saves unless the viewer picks another file: Local when a project is open, else User. */
export const defaultScope = (hasProject: boolean): WritableScope => (hasProject ? "local" : "user");

/** Lock and the reason, for a row managed settings or claude-manager own. */
export const LockReason = ({ by }: { by: keyof typeof LOCK_TEXT }) => (
  <span className="inline-flex items-center gap-1 text-xs text-muted-foreground"><UI_ICON.lock aria-hidden className="size-3.5 shrink-0" />{LOCK_TEXT[by]}</span>
);

/** Body of the edit dialog: the draft control (or a never-prefilled password field for env) and "Save to". */
function EditBody({ k, kind, draft, scope, hasProject, busy, onDraft, onScope }: {
  k: EffectiveKey; kind: EditableKind; draft: unknown; scope: WritableScope; hasProject: boolean; busy: boolean; onDraft: (v: unknown) => void; onScope: (s: WritableScope) => void;
}) {
  const name = k.key.startsWith(ENV_PREFIX) ? k.key.slice(ENV_PREFIX.length) : k.key;
  return (
    <div className="flex flex-col gap-3 text-foreground">
      {kind.type === "env" ? (
        <>
          <Input aria-label={`New value for ${name}`} type="password" autoComplete="new-password" value={String(draft)} disabled={busy} onChange={(e) => onDraft(e.target.value)} className="h-11 sm:h-9" />
          {needsConfirm(name) && <p role="note" className="text-xs text-tone-warning-fg">{REDIRECT_WARNING}</p>}
        </>
      ) : <DraftControl name={k.key} kind={kind} draft={draft} busy={busy} onChange={onDraft} />}
      <SaveTo scope={scope} hasProject={hasProject} onChange={onScope} />
    </div>
  );
}

/** "Edit" for an allowlisted row: a dialog with the control, "Save to" and "Save setting". Env values are write-only. */
export function SettingEdit({ k, kind, hasProject, busy, onSave }: { k: EffectiveKey; kind: EditableKind; hasProject: boolean; busy: boolean; onSave: (value: unknown, scope: WritableScope) => void }) {
  const [open, setOpen] = useState(false);
  const env = kind.type === "env";
  const [draft, setDraft] = useState<unknown>(env ? "" : draftOf(kind, k.value));
  const [scope, setScope] = useState<WritableScope>(defaultScope(hasProject));
  const close = () => setOpen(false);
  // The draft restarts from the current row value on every open, so a saved value never reopens stale.
  const show = () => { setDraft(env ? "" : draftOf(kind, k.value)); setScope(defaultScope(hasProject)); setOpen(true); };
  return (
    <>
      <Button size="xs" variant="outline" disabled={busy} aria-label={`Edit ${k.key}`} onClick={show} className={TAP}><UI_ICON.edit aria-hidden />Edit</Button>
      <ConfirmDialog
        open={open} title={`Edit ${k.key}`} busy={busy} onCancel={close}
        confirmLabel={env && needsConfirm(k.key.slice(ENV_PREFIX.length)) ? "Save anyway" : SAVE_SETTING}
        body={open && <EditBody k={k} kind={kind} draft={draft} scope={scope} hasProject={hasProject} busy={busy} onDraft={setDraft} onScope={setScope} />}
        onConfirm={() => {
          if (env && draft === "") return;
          close();
          onSave(env ? draft : valueOf(kind, draft), scope);
        }}
      />
    </>
  );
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
