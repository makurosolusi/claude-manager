import { useState } from "react";
import type { HookRow } from "../../server/claude.types.ts";
import { ClaudeList, type ClaudeListItem } from "@/components/claude.list.tsx";
import { ClaudeRowMenu } from "@/components/claude.row.menu.tsx";
import { SourceBadge } from "@/components/claude.source.badge.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { basenameArgs } from "@/lib/claude.text.ts";
import { matchesQuery } from "@/lib/claude.params.ts";
import { settingsHref } from "@/lib/settings.routes.ts";

export const MANAGED_TITLE = "Managed by claude-manager";
export const ALL_TOOLS = "All tools";
export const NO_MATCHES = "No matches. Clear the search.";

/** Hooks whose event, matcher, summary or source (scope and plugin) contain every word of `q`. */
export const filterHooks = (hooks: HookRow[], q: string): HookRow[] =>
  hooks.filter((h) => matchesQuery(q, h.event, h.matcher, h.summary, h.scope, h.plugin));

/** Chip text of a matcher: no matcher (or `*`) means every tool. */
export const matcherText = (m: string | null): string => (!m || m === "*" ? ALL_TOOLS : m);

/** Rows grouped by event, in first-seen order. */
export function groupByEvent(hooks: HookRow[]): [string, HookRow[]][] {
  const out = new Map<string, HookRow[]>();
  for (const h of hooks) out.set(h.event, [...(out.get(h.event) ?? []), h]);
  return [...out];
}

/** "Show command" toggle under a row name; opens the full masked command in a code block. */
function HookDetail({ detail }: { detail: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="min-w-0">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="min-h-11 text-xs text-foreground underline-offset-2 hover:underline md:min-h-0">
        {open ? "Hide command" : "Show command"}
      </button>
      {open && <pre className="max-h-60 overflow-auto rounded-sm bg-muted p-2 font-mono text-xs whitespace-pre-wrap break-all text-foreground">{detail}</pre>}
    </div>
  );
}

/** One hook as a list row; Remove sits in the overflow menu and only for removable rows when writing is allowed. */
export function hookItem(h: HookRow, o: { readOnly: boolean; busy: boolean; onAskRemove: (h: HookRow) => void }): ClaudeListItem {
  const name = basenameArgs(h.summary) || h.type;
  const canRemove = !o.readOnly && h.removable;
  return {
    id: `${h.scope}:${h.plugin ?? ""}:${h.event}:${h.group}:${h.index}`,
    name,
    meta: h.detail && h.detail !== name ? <HookDetail detail={h.detail} /> : null,
    status: (
      <>
        <ToneBadge tone="neutral"><span className="font-mono">{matcherText(h.matcher)}</span></ToneBadge>
        {h.type !== "command" && <ToneBadge tone="neutral">{h.type}</ToneBadge>}
        <SourceBadge scope={h.scope} ours={h.ours} />
        {h.plugin && <span className="text-xs text-muted-foreground">{h.plugin}</span>}
      </>
    ),
    actions: canRemove ? <ClaudeRowMenu name={name} items={[{ id: "remove", label: "Remove hook", destructive: true, disabled: o.busy, onSelect: () => o.onAskRemove(h) }]} /> : undefined,
  };
}

/** One event heading with its hooks. */
export function HookGroup({ event, hooks, ...o }: { event: string; hooks: HookRow[]; readOnly: boolean; busy: boolean; onAskRemove: (h: HookRow) => void }) {
  return (
    <section className="flex flex-col gap-1">
      <h3 className="font-mono text-xs font-medium text-muted-foreground">{event}</h3>
      <ClaudeList heading="h4" label={`${event} hooks`} items={hooks.map((h) => hookItem(h, o))} />
    </section>
  );
}

/** claude-manager's own hooks: collapsed, read-only, with the way to change them. */
export function ManagedHooks({ hooks }: { hooks: HookRow[] }) {
  const items = hooks.map((h) => hookItem(h, { readOnly: true, busy: false, onAskRemove: () => {} }));
  return (
    <details className="rounded-md border p-3">
      <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium md:min-h-0">{MANAGED_TITLE} ({hooks.length})</summary>
      <div className="mt-2 flex flex-col gap-2">
        <a href={settingsHref("protection")} className="w-fit rounded-sm text-sm underline outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:py-3">Change in Protection settings</a>
        <ClaudeList heading="h4" label={MANAGED_TITLE} items={items} />
      </div>
    </details>
  );
}

/** Hooks by event, then claude-manager's own group. Hook-free apart from the row toggles. */
export function HooksList({ hooks, readOnly, busy = false, onAskRemove }: { hooks: HookRow[]; readOnly: boolean; busy?: boolean; onAskRemove: (h: HookRow) => void }) {
  const mine = hooks.filter((h) => !h.ours);
  const ours = hooks.filter((h) => h.ours);
  return (
    <div className="flex flex-col gap-4">
      {groupByEvent(mine).map(([event, rows]) => <HookGroup key={event} event={event} hooks={rows} readOnly={readOnly} busy={busy} onAskRemove={onAskRemove} />)}
      {ours.length > 0 && <ManagedHooks hooks={ours} />}
    </div>
  );
}
