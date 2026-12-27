import type { MdEntry } from "../../server/claude.types.ts";
import type { ClaudeListItem } from "@/components/claude.list.tsx";
import { FlagBadges } from "@/components/claude.flag.badge.tsx";
import { SourceBadge } from "@/components/claude.source.badge.tsx";
import { Switch, TAP } from "@/components/claude.ui.tsx";
import { CircleSlash } from "lucide-react";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { matchesQuery } from "@/lib/claude.params.ts";
import { humanize } from "@/lib/claude.text.ts";

export const NO_MATCHES = "No matches. Clear the search.";
/** Source filter chips of the Skills and Commands tabs. */
export const MD_CHIPS = [{ id: "user", label: "User" }, { id: "project", label: "Project" }, { id: "plugin", label: "Plugin" }];
/** Why a row has no View or Edit: the file is a link to somewhere this page does not read. */
export const OUTSIDE_REASON = "Stored outside ~/.claude, so it opens only in your editor.";
/** Flags said in plain words elsewhere on the row (the usage line or the reason), so they get no badge. */
const FOLDED_FLAGS = new Set(["model-only", "manual-only", "outside-project"]);

/** Entries matching the search words and, when set, the source chip. */
export const filterMd = (entries: MdEntry[], q: string, source: string | null): MdEntry[] =>
  entries.filter((e) => matchesQuery(q, e.name, e.description, e.plugin, e.scope) && (!source || e.scope === source));

/** The name without its `plugin:` prefix (the plugin group already says where it comes from). */
export const shortName = (e: MdEntry): string => (e.plugin && e.name.startsWith(`${e.plugin}:`) ? e.name.slice(e.plugin.length + 1) : e.name);

/** How the entry gets used, in plain words. */
export function usageText(e: MdEntry): string {
  const slash = `/${shortName(e)}`;
  if (e.kind === "command" || e.flags.includes("manual-only")) return `Runs when you type ${slash}`;
  if (e.flags.includes("model-only")) return "Used by Claude when relevant";
  return `Used by Claude when relevant, or type ${slash}`;
}

/** Rows not from a plugin, then one group per plugin (first-seen order). */
export function groupMd(entries: MdEntry[]): { own: MdEntry[]; plugins: [string, MdEntry[]][] } {
  const own = entries.filter((e) => !e.plugin);
  return { own, plugins: [...Map.groupBy(entries.filter((e) => e.plugin), (e) => e.plugin!)] };
}

/** Switch label: Enabled / Disabled, or the humanized override ("name-only") when it is neither. */
export const stateLabel = (e: MdEntry): string => (!e.override || e.override === "on" ? "Enabled" : e.override === "off" ? "Disabled" : humanize(e.override));

/** True when the file can be opened: the server read nothing for an outside-project link. */
export const canOpen = (e: MdEntry): boolean => !e.flags.includes("outside-project");

interface Ctx { readOnly: boolean; busy: boolean; onOpen: (e: MdEntry) => void; onToggle?: (e: MdEntry, on: boolean) => void }

/** Switch with a visible label for user and project skills; read-only mode shows only a "Disabled" badge. */
function SkillSwitch({ e, ctx }: { e: MdEntry; ctx: Ctx }) {
  const on = e.override !== "off";
  if (ctx.readOnly || !ctx.onToggle) return on ? null : <ToneBadge tone="neutral" icon={CircleSlash}>{stateLabel(e)}</ToneBadge>;
  const toggle = ctx.onToggle;
  return (
    <span className="inline-flex items-center gap-2 text-xs">
      <Switch on={on} label={`${e.name} ${stateLabel(e).toLowerCase()}`} busy={ctx.busy} onToggle={() => toggle(e, !on)} />
      {stateLabel(e)}
    </span>
  );
}

/**
 * One skill or command as a list row: a plain usage line (the file path in its tooltip), source and flags as badges,
 * View (read-only sources) or Edit (user and project files), or the reason there is neither.
 */
export function mdItem(e: MdEntry, ctx: Ctx): ClaudeListItem {
  const edit = e.editable && !ctx.readOnly;
  const plugin = e.scope === "plugin";
  const name = shortName(e);
  return {
    id: e.id,
    name,
    meta: <Tooltip content={<span className="break-all">{e.path_display}</span>} focusable className="max-w-full"><span>{usageText(e)}</span></Tooltip>,
    description: e.description,
    status: (
      <>
        {!plugin && <SourceBadge scope={e.scope} />}
        <FlagBadges flags={e.flags.filter((f) => !FOLDED_FLAGS.has(f))} />
        {!plugin && e.kind === "skill" && <SkillSwitch e={e} ctx={ctx} />}
      </>
    ),
    actions: canOpen(e)
      ? <Button size="xs" variant="outline" aria-label={`${edit ? "Edit" : "View"} ${name}`} onClick={() => ctx.onOpen(e)} className={TAP}>{edit ? "Edit" : "View"}</Button>
      : <span className="text-xs text-muted-foreground">{OUTSIDE_REASON}</span>,
  };
}
