import { useState } from "react";
import type { SettingsView, WritableScope } from "../../server/claude.types.ts";
import { EnvAdd, needsConfirm } from "@/components/claude.env.tsx";
import { Control, ENV_PREFIX, SaveTo } from "@/components/claude.settings.control.tsx";
import { SettingsRaw } from "@/components/claude.settings.raw.tsx";
import { SourceBadge } from "@/components/claude.source.badge.tsx";
import { Async, ClaudeNotice, Scroll, TABLE, TAP, TD, TH } from "@/components/claude.ui.tsx";
import { Button } from "@/components/ui/button.tsx";
import { etagForScope, noOpText, patchEnv, patchSetting, useClaude, useClaudeWrite } from "@/lib/claude.api.ts";
import { UI_ICON } from "@/lib/icon.map.ts";

export const APPROX_NOTE = "Approximation; /status in a session is authoritative. --settings and env vars are not visible here.";
/** Value cell of an allowlisted key no file sets. */
export const NOT_SET = "not set";
const LOCK_TEXT = { managed: "Set by managed settings", "claude-manager": "Set by claude-manager; change it on the Agents or Policy page" };

/** A merged value as short text; strings stay bare, everything else is JSON. */
export const showValue = (v: unknown): string => (typeof v === "string" ? v : JSON.stringify(v));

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
