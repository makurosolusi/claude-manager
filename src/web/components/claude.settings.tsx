import { useState } from "react";
import type { SettingsView, WritableScope } from "../../server/claude.types.ts";
import { EnvAdd, needsConfirm } from "@/components/claude.env.tsx";
import { ClaudeListToolbar } from "@/components/claude.list.toolbar.tsx";
import { ENV_PREFIX } from "@/components/claude.settings.control.tsx";
import { defaultScope } from "@/components/claude.settings.edit.tsx";
import { SettingsGroups } from "@/components/claude.settings.group.tsx";
import { SettingsRaw } from "@/components/claude.settings.raw.tsx";
import { Async, ClaudeNotice, TAP } from "@/components/claude.ui.tsx";
import { Button } from "@/components/ui/button.tsx";
import { etagForScope, noOpText, patchEnv, patchSetting, useClaude, useClaudeWrite } from "@/lib/claude.api.ts";
import { matchesQuery } from "@/lib/claude.params.ts";
import { catalogEntry, settingLabel } from "@/lib/claude.settings.catalog.ts";
import { SETTINGS_SAY } from "@/lib/claude.settings.words.ts";

/** The one banner a read-only dashboard shows instead of a reason on every row. */
export const READ_ONLY_BANNER = SETTINGS_SAY("en").readOnlyBanner;

/** `view` with only the keys whose key, label or description match the search text. */
export const filterView = (view: SettingsView, q: string): SettingsView =>
  q ? { ...view, effective: view.effective.filter((k) => matchesQuery(q, k.key, settingLabel(k.key), catalogEntry(k.key)?.description)) } : view;

/** Settings tab: fetches `/settings` only; an edit PATCHes one key into the file its dialog picked, with that file's etag. */
export function SettingsTab({ project, readOnly, q = "" }: { project: string | undefined; readOnly: boolean; q?: string }) {
  const [tick, setTick] = useState(0);
  const reload = () => setTick((t) => t + 1);
  const [raw, setRaw] = useState(false);
  const state = useClaude<SettingsView>("/settings", project, tick);
  const w = useClaudeWrite(reload);
  const t = SETTINGS_SAY();
  // Env values go to their own write-only route; its answer never carries a value, so the tab just reloads.
  const saveEnv = (view: SettingsView, name: string, value: string | null, target: WritableScope) => void w.run(`env.${name}`, async () => {
    const res = await patchEnv(project, target, name, value, value !== null && needsConfirm(name), etagForScope(view, target));
    return res.changed ? t.saved : t.nothingChanged(target);
  });
  const save = (view: SettingsView, key: string, value: unknown, scope: WritableScope) => key.startsWith(ENV_PREFIX)
    ? saveEnv(view, key.slice(ENV_PREFIX.length), value as string | null, scope)
    : void w.run(key, async () => noOpText(view, await patchSetting(project, scope, key, value, etagForScope(view, scope)), scope, key) ?? undefined);
  return (
    <div className="flex flex-col gap-3">
      <ClaudeNotice notice={w.notice} onClose={w.clear} onReload={reload} />
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <ClaudeListToolbar tab="settings" project={project} q={q} placeholder={t.search} />
        <Button size="sm" variant="outline" aria-pressed={raw} onClick={() => setRaw(!raw)} className={TAP}>{raw ? t.effective : t.raw}</Button>
      </div>
      <Async state={state} what={t.what} reload={reload}>
        {(view) => (
          <>
            {readOnly && <p role="status" className="text-xs text-muted-foreground">{t.readOnlyBanner}</p>}
            {view.warnings.map((m) => <p key={m} role="status" className="text-xs text-tone-warning-fg">{m}</p>)}
            {raw ? <SettingsRaw sources={view.sources} /> : (
              <SettingsGroups onChanged={reload} searching={q !== ""}
                view={filterView(view, q)} readOnly={readOnly} pending={w.pending} onSave={(key, value, scope) => save(view, key, value, scope)}
                envAdd={readOnly ? undefined : <EnvAdd hasProject={!!project} busy={w.pending !== null} onSave={(name, value, scope) => saveEnv(view, name, value, scope)} />}
              />
            )}
            <p className="text-xs text-muted-foreground">{t.approx}</p>
          </>
        )}
      </Async>
    </div>
  );
}
