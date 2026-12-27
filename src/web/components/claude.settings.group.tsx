import type { ReactNode } from "react";
import { SlidersHorizontal } from "lucide-react";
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
import { catalogEntry, COMMON_KEYS, defaultHint, DEPRECATED, groupSettings, hostNote, optionLabel, settingLabel, unsetText } from "@/lib/claude.settings.catalog.ts";
import { SETTINGS_SAY } from "@/lib/claude.settings.words.ts";
import { UI_ICON } from "@/lib/icon.map.ts";
import { hookCount } from "@/components/claude.hooks.group.tsx";
/** Env values never reach the browser; the row says so instead of showing a placeholder. */
export const VALUE_HIDDEN = SETTINGS_SAY("en").valueHidden;
const scopeName = (scope: string): string | undefined => (SETTINGS_SAY().scope as Readonly<Record<string, string>>)[scope];
/** Most topics the fold line names before "…". */
const FOLD_TOPICS = 3;

/** What a row's writes call back with: a value (null deletes) and the file to save to. */
export type SaveFn = (key: string, value: unknown, scope: WritableScope) => void;

const lowerFirst = (s: string) => (/^[A-Z][a-z]/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s);
const upperFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Keys another tab manages: one line with a link to that tab instead of a row each. */
const ELSEWHERE: { prefix: string; tab: ClaudeTab; link: () => string; line: (rows: EffectiveKey[]) => string }[] = [
  { prefix: "hooks.", tab: "hooks", link: () => SETTINGS_SAY().openHooks, line: (rows) => {
    const n = rows.reduce((sum, k) => sum + hooksIn(k.value), 0);
    return n ? hookCount(n) : SETTINGS_SAY().hooksOn(rows.length); // a fully masked value can't be counted
  } },
  { prefix: "enabledPlugins.", tab: "plugins", link: () => SETTINGS_SAY().openPlugins, line: (rows) => SETTINGS_SAY().pluginsSet(rows.length) },
  { prefix: "extraKnownMarketplaces.", tab: "plugins", link: () => SETTINGS_SAY().openPlugins, line: (rows) => SETTINGS_SAY().sources(new Set(rows.map((k) => k.key.split(".")[1])).size) },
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

/** Title of the closed fold that holds every unset, non-common row. */
export const moreSettingsTitle = (n: number): string => SETTINGS_SAY().moreTitle(n);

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
  const t = SETTINGS_SAY();
  const who = by.size === 1 && by.has("managed") ? t.byManaged : by.size === 1 && by.has("claude-manager") ? t.byOurs : t.byNobody;
  const topics = [...new Set(locked.map((k) => lowerFirst(settingLabel(k.key.startsWith(ENV_PREFIX) ? k.key : k.key.split(".")[0]!))))];
  const list = topics.slice(0, FOLD_TOPICS).join(", ") + (topics.length > FOLD_TOPICS ? ", …" : "");
  return t.foldLine(locked.length, more, who, list);
}

/**
 * The value of one row: what applies while unset ("Off by default"), the env placeholder, a plain option label (raw
 * value on hover), or a ValueView (one line; long values open in Show).
 */
function SettingValue({ k }: { k: EffectiveKey }) {
  const spec = specFor(k.key);
  const t = SETTINGS_SAY();
  // A switch with no documented default reads Off while unset, so the text must not claim otherwise.
  if (k.source === null) return <span className="text-xs text-muted-foreground">{spec?.type === "boolean" && spec.default === null ? t.notOn : unsetText(k.key, spec)}</span>;
  if (k.key.startsWith(ENV_PREFIX)) return <span className="inline-flex items-center gap-1 text-xs text-muted-foreground"><UI_ICON.lock aria-hidden className="size-3.5" />{t.valueHidden}</span>;
  const label = optionLabel(k.key, k.value);
  if (label) return <span title={String(k.value)} className="text-xs">{label}</span>;
  return <ValueView name={settingLabel(k.key)} value={k.value} />;
}

/** "Overrides user, project", with a tooltip saying this file's value wins. */
function Overrides({ k }: { k: EffectiveKey }) {
  if (!k.overridden.length) return null;
  const t = SETTINGS_SAY();
  const names = k.overridden.map((o) => scopeName(o.scope) ?? o.scope).join(", ");
  return (
    <Tooltip content={t.alsoSet(names, scopeName(k.source ?? "") ?? t.highest)} focusable>
      <span className="text-xs text-muted-foreground">{t.overrides(names)}</span>
    </Tooltip>
  );
}

/** One row the owner can change, as a list row; controls only when the viewer may write. */
function rowOf(k: EffectiveKey, view: SettingsView, readOnly: boolean, busy: boolean, onSave: SaveFn, onChanged?: () => void): ClaudeListItem {
  const entry = catalogEntry(k.key);
  const spec = specFor(k.key);
  // The default shows beside a set switch only; next to a set choice ("Dark") it would read as a second value.
  const hint = spec?.type === "boolean" && k.source !== null ? defaultHint(k.key, spec, k.value) : null;
  const env = k.key.startsWith(ENV_PREFIX);
  const name = settingLabel(k.key);
  const deprecated = DEPRECATED[k.key]?.();
  let actions: ReactNode = null;
  if (!readOnly && k.editable) {
    const hasProject = view.project !== null;
    actions = (
      <>
        {deprecated ? null : k.editable.type === "bool"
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
    meta: <span className="flex min-w-0 flex-wrap items-center gap-x-2">{deprecated ? <span className="text-xs text-muted-foreground">{deprecated}</span> : <SettingValue k={k} />}{hint && !deprecated && <span className="text-xs text-muted-foreground">{hint}</span>}</span>,
    description: entry?.exact ? entry.description : null,
    status: <>{k.source !== null && <SourceBadge scope={k.source} />}<Overrides k={k} /></>,
    actions,
  };
}

/** A folded row: label (raw key on hover), the value on one line, and why it can't change here (not on a read-only dashboard). */
function LockedRow({ k, readOnly }: { k: EffectiveKey; readOnly: boolean }) {
  const sent = k.why ?? catalogEntry(k.key)?.readOnly;
  // Only an older server sends no reason; the server's `why` is the real one.
  const why = sent ? hostNote(sent) : SETTINGS_SAY().fallbackWhy;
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
        <span className="underline underline-offset-2 group-open/fold:hidden">{SETTINGS_SAY().show}</span>
        <span className="hidden underline underline-offset-2 group-open/fold:inline">{SETTINGS_SAY().hide}</span>
      </summary>
      <ul className="flex flex-col gap-1">{locked.map((k) => <LockedRow key={k.key} k={k} readOnly={readOnly} />)}</ul>
    </details>
  );
}

/**
 * Effective settings in collapsible groups (catalog order, unknown keys in Other). Only rows the owner can change are
 * listed; the rest fold into one line per group, and keys another tab manages become a link there. Any pending write
 * disables every control: a second write would carry the etag the first one just changed (412). `envAdd` renders inside Environment.
 */
export function SettingsGroups({ view, readOnly, pending, onSave, envAdd, onChanged, searching = false }: { view: SettingsView; readOnly: boolean; pending: string | null; onSave: SaveFn; envAdd?: ReactNode; onChanged?: () => void; searching?: boolean }) {
  // A replaced key nobody set has nothing to show; a set one stays as a note.
  const effective = view.effective.filter((k) => !(k.key in DEPRECATED && k.source === null));
  const t = SETTINGS_SAY();
  if (!effective.length && !envAdd) return <p className="py-4 text-sm text-muted-foreground">{t.empty}</p>;
  const busy = pending !== null;
  const groups = groupSettings(effective).map(({ group, items }) => {
    const split = splitGroup(items);
    // Unset rows keep the main view only when they are one of the few an owner reaches for; the rest fold together.
    const quiet = split.shown.filter((k) => k.source === null && !COMMON_KEYS.includes(k.key));
    return { group, items, ...split, shown: split.shown.filter((k) => !quiet.includes(k)), locked: split.locked.filter((k) => k.source !== null), quiet };
  });
  const quiet = groups.flatMap((g) => g.quiet);
  return (
    <div className="flex flex-col gap-3">
      {groups.map(({ group, shown, locked, elsewhere }) => {
        const add = group === "Environment" ? envAdd : null;
        if (!shown.length && !locked.length && !elsewhere.length && !add) return null;
        return (
          <details key={group} open className="group rounded-md bg-card">
            <summary className="flex min-h-11 cursor-pointer items-center gap-2 px-3 sm:min-h-9">
              <h3 className="flex items-center gap-1.5 text-sm font-semibold"><SlidersHorizontal aria-hidden className="size-4 shrink-0 text-muted-foreground" />{t.groups[group]}</h3>
            </summary>
            <div className="flex min-w-0 flex-col gap-2 border-t px-3 py-2">
              {shown.length > 0 && <ClaudeList label={t.groups[group]} heading="h4" items={shown.map((k) => rowOf(k, view, readOnly, busy, onSave, onChanged))} />}
              {elsewhere.map((e) => (
                <p key={e.prefix} className="text-xs text-muted-foreground">
                  {e.line(e.rows)} ·<a href={claudeHref(e.tab, view.project ?? undefined)} className="underline underline-offset-2 max-sm:inline-flex max-sm:min-h-11 max-sm:items-center">{e.link()}</a>
                </p>
              ))}
              {locked.length > 0 && <LockedFold locked={locked} more={shown.length > 0} readOnly={readOnly} />}
              {add}
            </div>
          </details>
        );
      })}
      {quiet.length > 0 && (
        <details key={searching ? "found" : "idle"} open={searching} className="group rounded-md bg-card">
          <summary className="flex min-h-11 cursor-pointer items-center gap-2 px-3 sm:min-h-9">
            <UI_ICON.collapsed aria-hidden className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90" />
            <h3 className="flex items-center gap-1.5 text-sm font-semibold"><SlidersHorizontal aria-hidden className="size-4 shrink-0 text-muted-foreground" />{moreSettingsTitle(quiet.length)}</h3>
          </summary>
          <div className="flex min-w-0 flex-col gap-2 border-t px-3 py-2">
            <ClaudeList label={t.moreLabel} heading="h4" items={quiet.map((k) => rowOf(k, view, readOnly, busy, onSave, onChanged))} />
          </div>
        </details>
      )}
    </div>
  );
}
