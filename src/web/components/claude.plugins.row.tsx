import type { PluginRow, PluginsView } from "../../server/claude.types.ts";
import { ShortHash } from "@/components/claude.flag.badge.tsx";
import type { ClaudeListItem } from "@/components/claude.list.tsx";
import { ClaudeRowMenu, type RowMenuItem } from "@/components/claude.row.menu.tsx";
import { Switch, TAP } from "@/components/claude.ui.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { UI_ICON } from "@/lib/icon.map.ts";

export const OTHER_PROJECT_HINT = "open that project to change it";
export type PluginActionName = "install" | "uninstall" | "enable" | "disable" | "update";
export type Act = (a: PluginActionName, id: string, scope: string, projectPath?: string | null) => void;
type Available = PluginsView["available"][number];

const SEMVER = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;
const projectName = (path: string) => path.split("/").filter(Boolean).pop() ?? path;

/** `name@marketplace` split on the last `@`; a bare name has no marketplace. */
export function splitId(id: string): { name: string; market: string } {
  const at = id.lastIndexOf("@");
  return at > 0 ? { name: id.slice(0, at), market: id.slice(at + 1) } : { name: id, market: "" };
}

const core = (v: string) => v.split(/[-+]/)[0]!.split(".").map(Number);

/** True when both versions are semver and the marketplace's is newer than the installed one; build metadata is ignored, a hash or an older one never says "update". */
export function updateKnown(installed: string, available: string | null | undefined): boolean {
  if (!available || !SEMVER.test(installed) || !SEMVER.test(available)) return false;
  const [a, b] = [core(available), core(installed)];
  const i = a.findIndex((n, k) => n !== b[k]);
  return i >= 0 ? a[i]! > b[i]! : available.includes("-") ? false : installed.includes("-");
}

/** The marketplace name Claude Code gives the plugins it ships with. */
export const BUILTIN_MARKET = "builtin";
export const BUILTIN_NOTE = "Come with Claude Code. Nothing to set up.";
/** True for a plugin that ships with Claude Code (no version or description of its own). */
export const isBuiltin = (id: string): boolean => splitId(id).market === BUILTIN_MARKET;
export const builtinTitle = (n: number): string => `${n} built-in plugin${n === 1 ? "" : "s"}`;

/** Installed rows grouped by marketplace (first-seen order); a plugin without one goes under "Other". */
export const groupByMarket = (rows: PluginRow[]): [string, PluginRow[]][] => [...Map.groupBy(rows, (p) => splitId(p.id).market || "Other")];

/** True when the selected project (a cwd) is the row's project or lives inside it. */
export const isSelected = (project: string | undefined, path: string) => project === path || (project?.startsWith(`${path}/`) ?? false);

interface Ctx {
  available: Available[]; project: string | undefined; readOnly: boolean; locked: boolean; pending: string | null;
  onAction: Act; onAskUninstall: (id: string, scope: string, projectPath: string | null) => void;
}

/** Overflow entries: Update only when no update is known (else it is the primary button), and Uninstall always. */
export function pluginMenu(p: PluginRow, c: Pick<Ctx, "locked" | "onAction" | "onAskUninstall">, hasUpdate: boolean): RowMenuItem[] {
  return [
    ...(hasUpdate ? [] : [{ id: "update", label: "Update", disabled: c.locked, onSelect: () => c.onAction("update", p.id, p.scope, p.projectPath) }]),
    { id: "uninstall", label: "Uninstall", destructive: true, disabled: c.locked, onSelect: () => c.onAskUninstall(p.id, p.scope, p.projectPath) },
  ];
}

/** One installed plugin as a list row: switch with a label, version, update badge, errors and notes; actions for writers. */
export function pluginItem(p: PluginRow, c: Ctx): ClaudeListItem {
  const { name, market } = splitId(p.id);
  const avail = c.available.find((a) => a.id === p.id);
  const other = p.projectPath !== null && !isSelected(c.project, p.projectPath); // only reachable under "All projects"
  const ro = c.readOnly || other;
  const hasUpdate = updateKnown(p.version, avail?.version);
  const label = p.enabled ? "Enabled" : "Disabled";
  return {
    id: `${p.id}:${p.scope}:${p.projectPath ?? ""}`,
    name,
    meta: <>{market && `${market} · `}{p.scope}{p.projectPath && <span title={p.projectPath}> · {projectName(p.projectPath)}</span>}</>,
    description: avail?.description,
    status: (
      <>
        {ro ? <span className="text-xs">{label}</span> : (
          <span className="inline-flex items-center gap-2 text-xs">
            <Switch on={p.enabled} label={`${name} ${label.toLowerCase()}`} busy={c.locked} onToggle={() => c.onAction(p.enabled ? "disable" : "enable", p.id, p.scope, p.projectPath)} />
            {label}
          </span>
        )}
        {p.version && <ShortHash value={p.version} />}
        {hasUpdate && <ToneBadge tone="info">Update available</ToneBadge>}
        {p.errors.map((m) => <ToneBadge key={m} tone="danger" icon={UI_ICON.error}>{m}</ToneBadge>)}
        {p.notes.map((m) => <ToneBadge key={m} tone="info" icon={UI_ICON.prompt}>{m}</ToneBadge>)}
      </>
    ),
    actions: c.readOnly ? undefined : other ? <span className="text-xs text-muted-foreground">{OTHER_PROJECT_HINT}</span> : (
      <>
        {hasUpdate && <Button size="xs" disabled={c.locked} onClick={() => c.onAction("update", p.id, p.scope, p.projectPath)} className={TAP}>{c.pending === `update:${p.id}` ? "Updating…" : "Update"}</Button>}
        <ClaudeRowMenu name={name} items={pluginMenu(p, c, hasUpdate)} />
      </>
    ),
  };
}
