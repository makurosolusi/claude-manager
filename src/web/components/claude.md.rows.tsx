import type { MdEntry } from "../../server/claude.types.ts";
import type { ClaudeListItem } from "@/components/claude.list.tsx";
import { FlagBadges } from "@/components/claude.flag.badge.tsx";
import { SourceBadge } from "@/components/claude.source.badge.tsx";
import { Switch, TAP } from "@/components/claude.ui.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { matchesQuery } from "@/lib/claude.params.ts";
import { humanize } from "@/lib/claude.text.ts";

export const NO_MATCHES = "No matches. Clear the search.";
/** Source filter chips of the Skills and Commands tabs. */
export const MD_CHIPS = [{ id: "user", label: "User" }, { id: "project", label: "Project" }, { id: "plugin", label: "Plugin" }];

/** Entries matching the search words and, when set, the source chip. */
export const filterMd = (entries: MdEntry[], q: string, source: string | null): MdEntry[] =>
  entries.filter((e) => matchesQuery(q, e.name, e.description, e.plugin, e.scope) && (!source || e.scope === source));

/** "Managed by plugin <name>" for plugin rows. */
export const managedBy = (e: MdEntry): string => `Managed by plugin ${e.plugin ?? ""}`.trim();

/** Switch label: Enabled / Disabled, or the humanized override ("name-only") when it is neither. */
export const stateLabel = (e: MdEntry): string => (!e.override || e.override === "on" ? "Enabled" : e.override === "off" ? "Disabled" : humanize(e.override));

/** True when the file can be opened: the server read nothing for an outside-project link. */
export const canOpen = (e: MdEntry): boolean => !e.flags.includes("outside-project");

interface Ctx { readOnly: boolean; busy: boolean; onOpen: (e: MdEntry) => void; onToggle?: (e: MdEntry, on: boolean) => void }

/** Switch with a visible label for user and project skills; read-only mode shows only a "Disabled" badge. */
function SkillSwitch({ e, ctx }: { e: MdEntry; ctx: Ctx }) {
  const on = e.override !== "off";
  if (ctx.readOnly || !ctx.onToggle) return on ? null : <ToneBadge tone="neutral">{stateLabel(e)}</ToneBadge>;
  const toggle = ctx.onToggle;
  return (
    <span className="inline-flex items-center gap-2 text-xs">
      <Switch on={on} label={`${e.name} ${stateLabel(e).toLowerCase()}`} busy={ctx.busy} onToggle={() => toggle(e, !on)} />
      {stateLabel(e)}
    </span>
  );
}

/** One skill or command as a list row: source and flags as badges, View (read-only sources) or Edit (user and project files). */
export function mdItem(e: MdEntry, ctx: Ctx): ClaudeListItem {
  const edit = e.editable && !ctx.readOnly;
  const plugin = e.scope === "plugin";
  return {
    id: e.id,
    name: e.name,
    meta: <span className="break-all">{e.path_display}</span>,
    description: e.description,
    status: (
      <>
        <SourceBadge scope={e.scope} />
        <FlagBadges flags={e.flags} />
        {plugin ? <span className="text-xs text-muted-foreground">{managedBy(e)}</span> : e.kind === "skill" && <SkillSwitch e={e} ctx={ctx} />}
      </>
    ),
    actions: canOpen(e) ? <Button size="xs" variant="outline" aria-label={`${edit ? "Edit" : "View"} ${e.name}`} onClick={() => ctx.onOpen(e)} className={TAP}>{edit ? "Edit" : "View"}</Button> : undefined,
  };
}
