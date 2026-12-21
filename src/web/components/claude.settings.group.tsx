import type { ReactNode } from "react";
import type { EffectiveKey, SettingsView, WritableScope } from "../../server/claude.types.ts";
import { ClaudeList, type ClaudeListItem } from "@/components/claude.list.tsx";
import { ENV_PREFIX } from "@/components/claude.settings.control.tsx";
import { isConnectionVar, MoveEnvRow, NOT_USED_NOTE } from "@/components/claude.env.tsx";
import { EnvRemove, InlineSwitch, LockReason, ResetDefault, SettingEdit } from "@/components/claude.settings.edit.tsx";
import { specFor } from "@/lib/claude.setting.control.ts";
import { SourceBadge } from "@/components/claude.source.badge.tsx";
import { ValueView } from "@/components/claude.value.view.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { catalogEntry, defaultLine, groupSettings } from "@/lib/claude.settings.catalog.ts";
import { UI_ICON } from "@/lib/icon.map.ts";

/** Value cell of an allowlisted key no file sets. */
export const NOT_SET = "not set";
/** Env values never reach the browser; the row says so instead of showing a placeholder. */
export const VALUE_HIDDEN = "value hidden";
/** Only when an older server sent no reason; the server's `why` is the real one. */
const READ_ONLY_FALLBACK = "edit the settings file";
const SCOPE_NAME: Record<string, string> = { managed: "managed", user: "user", project: "project", local: "local" };

/** What a row's writes call back with: a value (null deletes) and the file to save to. */
export type SaveFn = (key: string, value: unknown, scope: WritableScope) => void;

/** The value of one row: not set, the env placeholder, or a ValueView (masked values show the lock chip). */
function SettingValue({ k }: { k: EffectiveKey }) {
  if (k.source === null) return <span className="text-xs text-muted-foreground">{NOT_SET}</span>;
  if (k.key.startsWith(ENV_PREFIX)) return <span className="inline-flex items-center gap-1 text-xs text-muted-foreground"><UI_ICON.lock aria-hidden className="size-3.5" />{VALUE_HIDDEN}</span>;
  return <ValueView name={k.key} value={k.value} />;
}

/** "Overrides user, project", with a tooltip saying this file's value wins. */
function Overrides({ k }: { k: EffectiveKey }) {
  if (!k.overridden.length) return null;
  const names = k.overridden.map((o) => SCOPE_NAME[o.scope] ?? o.scope).join(", ");
  return (
    <Tooltip content={`Also set in ${names}; the ${SCOPE_NAME[k.source ?? ""] ?? "highest"} value wins.`} focusable>
      <span className="text-xs text-muted-foreground">Overrides {names}</span>
    </Tooltip>
  );
}

/** One effective key as a list row; controls only when the viewer may write. */
function rowOf(k: EffectiveKey, view: SettingsView, readOnly: boolean, busy: boolean, onSave: SaveFn, onChanged?: () => void): ClaudeListItem {
  const entry = catalogEntry(k.key);
  const spec = specFor(k.key);
  const env = k.key.startsWith(ENV_PREFIX);
  const name = env ? k.key.slice(ENV_PREFIX.length) : entry?.exact ? entry.label : k.key;
  let actions: ReactNode = null;
  if (!readOnly && k.lockedBy) actions = <LockReason by={k.lockedBy} />;
  else if (!readOnly && !k.editable) actions = <span className="text-xs text-muted-foreground">Read-only: {k.why ?? entry?.readOnly ?? READ_ONLY_FALLBACK}</span>;
  else if (!readOnly && k.editable) {
    const hasProject = view.project !== null;
    actions = (
      <>
        {k.editable.type === "bool"
          ? <InlineSwitch k={k} hasProject={hasProject} busy={busy} onSave={(v, s) => onSave(k.key, v, s)} />
          : <SettingEdit k={k} kind={k.editable} hasProject={hasProject} busy={busy} onSave={(v, s) => onSave(k.key, v, s)} />}
        {!env && <ResetDefault k={k} busy={busy} onReset={(s) => onSave(k.key, null, s)} />}
        {env && isConnectionVar(name) && (k.source === "user" || k.source === "project" || k.source === "local") && <MoveEnvRow scope={k.source} busy={busy} onMoved={onChanged} />}
        {env && isConnectionVar(name) && <span className="text-xs text-muted-foreground">{NOT_USED_NOTE}</span>}
        {env && <EnvRemove k={k} view={view} busy={busy} onRemove={(s) => onSave(k.key, null, s)} />}
      </>
    );
  }
  return {
    id: k.key, name,
    meta: <><code className="font-mono">{k.key}</code><span className="ml-2"><SettingValue k={k} /></span>{spec && <span className="ml-2 text-xs text-muted-foreground">{defaultLine(spec)}</span>}</>,
    description: entry?.exact ? entry.description : null,
    status: <>{k.source !== null && <SourceBadge scope={k.source} />}<Overrides k={k} /></>,
    actions,
  };
}

/**
 * Effective settings in collapsible groups (catalog order, unknown keys in Other). Any pending write disables every
 * control: a second write would carry the etag the first one just changed (412). `envAdd` renders inside Environment.
 */
export function SettingsGroups({ view, readOnly, pending, onSave, envAdd, onChanged }: { view: SettingsView; readOnly: boolean; pending: string | null; onSave: SaveFn; envAdd?: ReactNode; onChanged?: () => void }) {
  if (!view.effective.length && !envAdd) return <p className="py-4 text-sm text-muted-foreground">No settings are set here yet.</p>;
  const busy = pending !== null;
  return (
    <div className="flex flex-col gap-3">
      {groupSettings(view.effective).map(({ group, items }) => {
        const add = group === "Environment" ? envAdd : null;
        if (!items.length && !add) return null;
        return (
          <details key={group} open className="group rounded-md border">
            <summary className="flex min-h-11 cursor-pointer items-center gap-2 px-3 sm:min-h-9">
              <h3 className="text-sm font-semibold">{group}</h3>
            </summary>
            <div className="flex flex-col gap-2 border-t px-3 py-2">
              {items.length > 0 && <ClaudeList label={group} heading="h4" items={items.map((k) => rowOf(k, view, readOnly, busy, onSave, onChanged))} />}
              {add}
            </div>
          </details>
        );
      })}
    </div>
  );
}
