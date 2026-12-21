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
import { claudeHref, type ClaudeTab } from "@/lib/claude.params.ts";
import { catalogEntry, defaultHint, groupSettings, optionLabel, settingLabel, unsetText } from "@/lib/claude.settings.catalog.ts";
import { UI_ICON } from "@/lib/icon.map.ts";
import { hookCount } from "@/components/claude.hooks.group.tsx";
/** Env values never reach the browser; the row says so instead of showing a placeholder. */
export const VALUE_HIDDEN = "value hidden";
/** Only when an older server sent no reason; the server's `why` is the real one. */
const READ_ONLY_FALLBACK = "edit the settings file";
const SCOPE_NAME: Record<string, string> = { managed: "managed", user: "user", project: "project", local: "local" };
/** Most topics the fold line names before "…". */
const FOLD_TOPICS = 3;

/** What a row's writes call back with: a value (null deletes) and the file to save to. */
export type SaveFn = (key: string, value: unknown, scope: WritableScope) => void;

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
const lowerFirst = (s: string) => (/^[A-Z][a-z]/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s);
const upperFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Keys another tab manages: one line with a link to that tab instead of a row each. */
const ELSEWHERE: { prefix: string; tab: ClaudeTab; link: string; line: (rows: EffectiveKey[]) => string }[] = [
  { prefix: "hooks.", tab: "hooks", link: "Open Hooks tab", line: (rows) => {
    const n = rows.reduce((sum, k) => sum + hooksIn(k.value), 0);
    return n ? hookCount(n) : `Hooks on ${plural(rows.length, "event")}`; // a fully masked value can't be counted
  } },
  { prefix: "enabledPlugins.", tab: "plugins", link: "Open Plugins tab", line: (rows) => `${plural(rows.length, "plugin")} turned on or off` },
  { prefix: "extraKnownMarketplaces.", tab: "plugins", link: "Open Plugins tab", line: (rows) => plural(new Set(rows.map((k) => k.key.split(".")[1])).size, "plugin source") },
];

/** Hook entries in one `hooks.<event>` value (merged `{ value, source }` entries or the raw groups), as the Hooks tab counts them. */
export function hooksIn(value: unknown): number {
  if (!Array.isArray(value)) return 0;
  return value.reduce((n: number, g: unknown) => {
    const group = g && typeof g === "object" && "source" in g && "value" in g ? (g as { value: unknown }).value : g;
    const hooks = group && typeof group === "object" ? (group as { hooks?: unknown }).hooks : undefined;
    return n + (Array.isArray(hooks) ? hooks.length : 0);
  }, 0);
}

/** Whether the owner can change this row on this page; every other row leaves the main view. */
export const changeable = (k: EffectiveKey): boolean => k.editable !== null && k.lockedBy === null;

/** A group's rows split three ways: the ones shown, the locked or read-only ones folded away, and lines for other tabs. */
export function splitGroup(items: EffectiveKey[]) {
  const elsewhere = ELSEWHERE.map((e) => ({ ...e, rows: items.filter((k) => k.key.startsWith(e.prefix)) })).filter((e) => e.rows.length);
  const rest = items.filter((k) => !ELSEWHERE.some((e) => k.key.startsWith(e.prefix)));
  return { shown: rest.filter(changeable), locked: rest.filter((k) => !changeable(k)), elsewhere };
}

/** "3 more set by claude-manager (status line)": how many rows are folded, who sets them and what they are about. */
export function foldLine(locked: EffectiveKey[], more: boolean): string {
  const by = new Set(locked.map((k) => k.lockedBy ?? "elsewhere"));
  const who = by.size === 1 && by.has("managed") ? "set by managed settings" : by.size === 1 && by.has("claude-manager") ? "set by claude-manager" : "changed outside this page";
  const topics = [...new Set(locked.map((k) => lowerFirst(settingLabel(k.key.startsWith(ENV_PREFIX) ? k.key : k.key.split(".")[0]!))))];
  const list = topics.slice(0, FOLD_TOPICS).join(", ") + (topics.length > FOLD_TOPICS ? ", …" : "");
  return `${locked.length}${more ? " more" : ""} ${who} (${list})`;
}

/**
 * The value of one row: what applies while unset ("Off by default"), the env placeholder, a plain option label (raw
 * value on hover), or a ValueView (one line; long values open in Show).
 */
function SettingValue({ k }: { k: EffectiveKey }) {
  if (k.source === null) return <span className="text-xs text-muted-foreground">{unsetText(k.key, specFor(k.key))}</span>;
  if (k.key.startsWith(ENV_PREFIX)) return <span className="inline-flex items-center gap-1 text-xs text-muted-foreground"><UI_ICON.lock aria-hidden className="size-3.5" />{VALUE_HIDDEN}</span>;
  const label = optionLabel(k.key, k.value);
  if (label) return <span title={String(k.value)} className="text-xs">{label}</span>;
  return <ValueView name={settingLabel(k.key)} value={k.value} />;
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

/** One row the owner can change, as a list row; controls only when the viewer may write. */
function rowOf(k: EffectiveKey, view: SettingsView, readOnly: boolean, busy: boolean, onSave: SaveFn, onChanged?: () => void): ClaudeListItem {
  const entry = catalogEntry(k.key);
  const spec = specFor(k.key);
  const hint = spec && k.source !== null ? defaultHint(k.key, spec, k.value) : null;
  const env = k.key.startsWith(ENV_PREFIX);
  const name = settingLabel(k.key);
  let actions: ReactNode = null;
  if (!readOnly && k.editable) {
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
    meta: <span className="flex min-w-0 flex-wrap items-center gap-x-2"><SettingValue k={k} />{hint && <span className="text-xs text-muted-foreground">{hint}</span>}</span>,
    description: entry?.exact ? entry.description : null,
    status: <>{k.source !== null && <SourceBadge scope={k.source} />}<Overrides k={k} /></>,
    actions,
  };
}

/** A folded row: label (raw key on hover), the value on one line, and why it can't change here (not on a read-only dashboard). */
function LockedRow({ k, readOnly }: { k: EffectiveKey; readOnly: boolean }) {
  const why = k.why ?? catalogEntry(k.key)?.readOnly ?? READ_ONLY_FALLBACK;
  return (
    <li className="flex min-w-0 flex-col gap-1 py-2">
      <span title={k.key} className="block max-w-full truncate text-sm font-medium">{settingLabel(k.key)}</span>
      <span className="flex min-w-0 flex-wrap items-center gap-2"><SettingValue k={k} />{k.source !== null && <SourceBadge scope={k.source} />}</span>
      {!readOnly && (k.lockedBy ? <LockReason by={k.lockedBy} k={k.key} /> : <span className="text-xs text-muted-foreground">{upperFirst(why)}</span>)}
    </li>
  );
}

/** The group's one quiet line for rows the owner can't change here; "Show" unfolds them. */
function LockedFold({ locked, more, readOnly }: { locked: EffectiveKey[]; more: boolean; readOnly: boolean }) {
  return (
    <details className="group/fold">
      <summary className="flex min-h-11 cursor-pointer list-none flex-wrap items-center gap-x-1 text-xs text-muted-foreground sm:min-h-8">
        <span className="min-w-0">{foldLine(locked, more)}</span>
        <span aria-hidden>·</span>
        <span className="underline underline-offset-2 group-open/fold:hidden">Show</span>
        <span className="hidden underline underline-offset-2 group-open/fold:inline">Hide</span>
      </summary>
      <ul className="flex flex-col divide-y">{locked.map((k) => <LockedRow key={k.key} k={k} readOnly={readOnly} />)}</ul>
    </details>
  );
}

/**
 * Effective settings in collapsible groups (catalog order, unknown keys in Other). Only rows the owner can change are
 * listed; the rest fold into one line per group, and keys another tab manages become a link there. Any pending write
 * disables every control: a second write would carry the etag the first one just changed (412). `envAdd` renders inside Environment.
 */
export function SettingsGroups({ view, readOnly, pending, onSave, envAdd, onChanged }: { view: SettingsView; readOnly: boolean; pending: string | null; onSave: SaveFn; envAdd?: ReactNode; onChanged?: () => void }) {
  if (!view.effective.length && !envAdd) return <p className="py-4 text-sm text-muted-foreground">No settings are set here yet.</p>;
  const busy = pending !== null;
  return (
    <div className="flex flex-col gap-3">
      {groupSettings(view.effective).map(({ group, items }) => {
        const add = group === "Environment" ? envAdd : null;
        const { shown, locked, elsewhere } = splitGroup(items);
        if (!items.length && !add) return null;
        return (
          <details key={group} open className="group rounded-md border">
            <summary className="flex min-h-11 cursor-pointer items-center gap-2 px-3 sm:min-h-9">
              <h3 className="text-sm font-semibold">{group}</h3>
            </summary>
            <div className="flex min-w-0 flex-col gap-2 border-t px-3 py-2">
              {shown.length > 0 && <ClaudeList label={group} heading="h4" items={shown.map((k) => rowOf(k, view, readOnly, busy, onSave, onChanged))} />}
              {elsewhere.map((e) => (
                <p key={e.prefix} className="text-xs text-muted-foreground">
                  {e.line(e.rows)} ·<a href={claudeHref(e.tab, view.project ?? undefined)} className="underline underline-offset-2 max-sm:inline-flex max-sm:min-h-11 max-sm:items-center">{e.link}</a>
                </p>
              ))}
              {locked.length > 0 && <LockedFold locked={locked} more={shown.length > 0} readOnly={readOnly} />}
              {add}
            </div>
          </details>
        );
      })}
    </div>
  );
}
