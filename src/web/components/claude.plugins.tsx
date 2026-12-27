import { useState } from "react";
import { Store } from "lucide-react";
import type { PluginsView } from "../../server/claude.types.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { ClaudeList, type ClaudeListItem } from "@/components/claude.list.tsx";
import { ClaudeListToolbar } from "@/components/claude.list.toolbar.tsx";
import { BrowseMarketplaces } from "@/components/claude.marketplaces.tsx";
import { builtinTitle, groupByMarket, isBuiltin, isSelected, pluginItem, splitId, type Act, type PluginActionName } from "@/components/claude.plugins.row.tsx";
import { Async, ClaudeNotice, Empty, LoadFailed, TAP } from "@/components/claude.ui.tsx";
import { Button } from "@/components/ui/button.tsx";
import { pluginAction, refreshPlugins, updateMarketplace, useClaude, useClaudeWrite, type PluginAction } from "@/lib/claude.api.ts";
import { matchesQuery } from "@/lib/claude.params.ts";
import { couldnt } from "@/lib/error.copy.ts";
import { PLUGIN_SAY } from "@/lib/claude.extras.words.ts";

export const CLI_MISSING = PLUGIN_SAY("en").cliMissing;
export const RELOAD_HINT = PLUGIN_SAY("en").reloadHint;
export const NO_PLUGINS = PLUGIN_SAY("en").none;

type BusyAction = PluginActionName | "marketplace-update";
type PluginsData = PluginsView & { message?: string; busy?: { action: BusyAction; id: string } | null };
interface PanelProps {
  view: PluginsData; project?: string; readOnly: boolean; pending: string | null; q?: string; onAction: Act;
  onAskUninstall: (id: string, scope: string, projectPath: string | null) => void; onUpdateMarketplace?: (name: string) => void;
  /** Lists the plugins again after the CLI failed to. */
  onRetry?: () => void;
}

/** Built-in plugins folded into one quiet "N built-in plugins" line; open it to see or switch them. Nothing when there are none. */
export function BuiltinPlugins({ rows, items }: { rows: PluginsView["installed"]; items: (p: PluginsView["installed"][number]) => ClaudeListItem }) {
  if (!rows.length) return null;
  const t = PLUGIN_SAY();
  return (
    <details className="min-w-0 rounded-md bg-foreground/[0.04] p-3">
      <summary className="flex min-h-11 cursor-pointer flex-wrap items-center gap-x-2 text-sm md:min-h-0">
        <span className="font-medium">{builtinTitle(rows.length)}</span>
        <span className="text-xs text-muted-foreground">{t.builtinNote}</span>
      </summary>
      <div className="mt-2"><ClaudeList heading="h4" label={t.builtinLabel} items={rows.map(items)} /></div>
    </details>
  );
}

/** Installed plugins grouped by marketplace, then the collapsed browse section. Hook-free; the tab owns state and the toolbar. */
export function PluginsPanel({ view, project, readOnly, pending, q = "", onAction, onAskUninstall, onUpdateMarketplace = () => {}, onRetry }: PanelProps) {
  const t = PLUGIN_SAY();
  if (view.cli === "missing") return <Empty>{t.cliMissing}</Empty>;
  if (view.cli !== "ok") return <LoadFailed message={couldnt(t.listPlugins, view.message ?? t.cliError)} onRetry={onRetry} busy={pending !== null} />;
  const running = view.busy ?? null;
  const locked = pending !== null || running !== null;
  // Project/local rows of other projects stay hidden while a project is selected; under "All projects" they show read-only.
  const visible = view.installed.filter((p) => !p.projectPath || project === undefined || isSelected(project, p.projectPath));
  const describe = (id: string) => view.available.find((a) => a.id === id)?.description;
  const rows = visible.filter((p) => matchesQuery(q, p.id, describe(p.id), p.scope, splitId(p.id).market));
  const ctx = { available: view.available, project, readOnly, locked, pending, onAction, onAskUninstall };
  return (
    <div className="flex flex-col gap-4">
      {pending && <p role="status" className="text-sm text-muted-foreground">{t.working(pending.split(":")[1]!)}</p>}
      {running && !pending && <p role="status" className="text-sm text-muted-foreground">{t.running(t.busy[running.action], running.id)}</p>}
      {!visible.length ? <Empty>{t.none}</Empty> : !rows.length ? <Empty>{t.noMatches}</Empty> : groupByMarket(rows.filter((p) => !isBuiltin(p.id))).map(([market, items]) => (
        <section key={market} className="flex flex-col gap-1" aria-label={t.installedFrom(market)}>
          <h3 className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground"><Store aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />{market}</h3>
          <ClaudeList heading="h4" label={t.marketPlugins(market)} items={items.map((p) => pluginItem(p, ctx))} />
        </section>
      ))}
      <BuiltinPlugins rows={rows.filter((p) => isBuiltin(p.id))} items={(p) => pluginItem(p, ctx)} />
      <BrowseMarketplaces
        available={view.available.filter((a) => matchesQuery(q, a.id, a.description))} marketplaces={view.marketplaces} readOnly={readOnly} locked={locked} pending={pending}
        onInstall={(id, scope) => onAction("install", id, scope)} onUpdate={onUpdateMarketplace}
      />
      <p className="text-xs text-muted-foreground">{t.reloadHint}</p>
    </div>
  );
}

/** Plugins tab: fetches `/plugins` only. Actions run through the CLI (seconds), so they show a pending state; uninstall asks first. */
export function PluginsTab({ project, readOnly, q = "" }: { project: string | undefined; readOnly: boolean; q?: string }) {
  const [tick, setTick] = useState(0);
  const reload = () => setTick((t) => t + 1);
  const [ask, setAsk] = useState<{ id: string; scope: string; projectPath: string | null } | null>(null);
  const state = useClaude<PluginsData>("/plugins", project, tick);
  const w = useClaudeWrite(reload);
  // projectPath only selects among the listed rows on the server; it never becomes a cwd there.
  const act: Act = (action, id, scope, projectPath) => {
    const body: PluginAction & { projectPath?: string } = { action, id, scope, ...(action === "uninstall" ? { confirm: true } : {}), ...(projectPath ? { projectPath } : {}) };
    void w.run(`${action}:${id}`, async () => (await pluginAction(project, body)).message);
  };
  const t = PLUGIN_SAY();
  const refresh = () => void w.run("refresh", async () => { await refreshPlugins(project); });
  return (
    <div className="flex flex-col gap-3">
      <ClaudeNotice notice={w.notice} onClose={w.clear} onReload={reload} />
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-start sm:justify-between">
        <ClaudeListToolbar tab="plugins" project={project} q={q} placeholder={t.search} />
        <Button size="xs" variant="outline" disabled={w.pending !== null} busy={w.pending === "refresh" && "look"} onClick={refresh} className={TAP}>{w.pending === "refresh" ? t.refreshing : t.refresh}</Button>
      </div>
      <Async state={state} what={t.what} reload={reload}>
        {(view) => (
          <PluginsPanel
            view={view} project={project} readOnly={readOnly} pending={w.pending} onRetry={refresh} q={q} onAction={act} onAskUninstall={(id, scope, projectPath) => setAsk({ id, scope, projectPath })}
            onUpdateMarketplace={(name) => void w.run(`marketplace:${name}`, async () => (await updateMarketplace(project, name)).message)}
          />
        )}
      </Async>
      <ConfirmDialog
        open={ask !== null} title={t.uninstallTitle(ask?.id ?? t.thisPlugin)} body={t.uninstallBody} confirmLabel={t.uninstall} destructive busy={w.pending !== null}
        onCancel={() => setAsk(null)} onConfirm={() => { const a = ask; setAsk(null); if (a) act("uninstall", a.id, a.scope, a.projectPath); }}
      />
    </div>
  );
}
