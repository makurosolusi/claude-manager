import { useState } from "react";
import type { PluginsView } from "../../server/claude.types.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { ClaudeList, type ClaudeListItem } from "@/components/claude.list.tsx";
import { ClaudeListToolbar } from "@/components/claude.list.toolbar.tsx";
import { BrowseMarketplaces } from "@/components/claude.marketplaces.tsx";
import { BUILTIN_NOTE, builtinTitle, groupByMarket, isBuiltin, isSelected, pluginItem, splitId, type Act, type PluginActionName } from "@/components/claude.plugins.row.tsx";
import { Async, ClaudeNotice, Empty, TAP } from "@/components/claude.ui.tsx";
import { Button } from "@/components/ui/button.tsx";
import { pluginAction, refreshPlugins, updateMarketplace, useClaude, useClaudeWrite, type PluginAction } from "@/lib/claude.api.ts";
import { matchesQuery } from "@/lib/claude.params.ts";
import { couldnt } from "@/lib/error.copy.ts";

export { OTHER_PROJECT_HINT } from "@/components/claude.plugins.row.tsx";
export const CLI_MISSING = "Claude Code CLI not found on PATH";
export const RELOAD_HINT = "Open chats take changes by themselves once they are idle. A chat in a terminal takes them at its next start.";
export const UNINSTALL_BODY = "The plugin is removed, but its data is kept.";
export const NO_PLUGINS = "No plugins installed yet. Open Browse marketplaces below to install one.";
export const NO_MATCHES = "No matches. Clear the search.";

type BusyAction = PluginActionName | "marketplace-update";
const BUSY_VERB: Record<BusyAction, string> = { install: "Installing", uninstall: "Uninstalling", enable: "Enabling", disable: "Disabling", update: "Updating", "marketplace-update": "Updating marketplace" };
type PluginsData = PluginsView & { message?: string; busy?: { action: BusyAction; id: string } | null };
interface PanelProps {
  view: PluginsData; project?: string; readOnly: boolean; pending: string | null; q?: string; onAction: Act;
  onAskUninstall: (id: string, scope: string, projectPath: string | null) => void; onUpdateMarketplace?: (name: string) => void;
}

/** Built-in plugins folded into one quiet "N built-in plugins" line; open it to see or switch them. Nothing when there are none. */
export function BuiltinPlugins({ rows, items }: { rows: PluginsView["installed"]; items: (p: PluginsView["installed"][number]) => ClaudeListItem }) {
  if (!rows.length) return null;
  return (
    <details className="min-w-0 rounded-md border p-3">
      <summary className="flex min-h-11 cursor-pointer flex-wrap items-center gap-x-2 text-sm md:min-h-0">
        <span className="font-medium">{builtinTitle(rows.length)}</span>
        <span className="text-xs text-muted-foreground">{BUILTIN_NOTE}</span>
      </summary>
      <div className="mt-2"><ClaudeList heading="h4" label="Built-in plugins" items={rows.map(items)} /></div>
    </details>
  );
}

/** Installed plugins grouped by marketplace, then the collapsed browse section. Hook-free; the tab owns state and the toolbar. */
export function PluginsPanel({ view, project, readOnly, pending, q = "", onAction, onAskUninstall, onUpdateMarketplace = () => {} }: PanelProps) {
  if (view.cli !== "ok") return <Empty>{view.cli === "missing" ? CLI_MISSING : couldnt("list plugins", view.message ?? "The Claude Code CLI returned an error")}</Empty>;
  const running = view.busy ?? null;
  const locked = pending !== null || running !== null;
  // Project/local rows of other projects stay hidden while a project is selected; under "All projects" they show read-only.
  const visible = view.installed.filter((p) => !p.projectPath || project === undefined || isSelected(project, p.projectPath));
  const describe = (id: string) => view.available.find((a) => a.id === id)?.description;
  const rows = visible.filter((p) => matchesQuery(q, p.id, describe(p.id), p.scope, splitId(p.id).market));
  const ctx = { available: view.available, project, readOnly, locked, pending, onAction, onAskUninstall };
  return (
    <div className="flex flex-col gap-4">
      {pending && <p role="status" className="text-sm text-muted-foreground">Working on {pending.split(":")[1]}… this can take a few seconds.</p>}
      {running && !pending && <p role="status" className="text-sm text-muted-foreground">{BUSY_VERB[running.action]} {running.id}… other Claude settings saves wait until it finishes.</p>}
      {!visible.length ? <Empty>{NO_PLUGINS}</Empty> : !rows.length ? <Empty>{NO_MATCHES}</Empty> : groupByMarket(rows.filter((p) => !isBuiltin(p.id))).map(([market, items]) => (
        <section key={market} className="flex flex-col gap-1" aria-label={`Installed from ${market}`}>
          <h3 className="text-xs font-medium text-muted-foreground">{market}</h3>
          <ClaudeList heading="h4" label={`${market} plugins`} items={items.map((p) => pluginItem(p, ctx))} />
        </section>
      ))}
      <BuiltinPlugins rows={rows.filter((p) => isBuiltin(p.id))} items={(p) => pluginItem(p, ctx)} />
      <BrowseMarketplaces
        available={view.available.filter((a) => matchesQuery(q, a.id, a.description))} marketplaces={view.marketplaces} readOnly={readOnly} locked={locked} pending={pending}
        onInstall={(id, scope) => onAction("install", id, scope)} onUpdate={onUpdateMarketplace}
      />
      <p className="text-xs text-muted-foreground">{RELOAD_HINT}</p>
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
  return (
    <div className="flex flex-col gap-3">
      <ClaudeNotice notice={w.notice} onClose={w.clear} onReload={reload} />
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-start sm:justify-between">
        <ClaudeListToolbar tab="plugins" project={project} q={q} placeholder="Search plugins" />
        <Button size="xs" variant="outline" disabled={w.pending !== null} onClick={() => void w.run("refresh", async () => { await refreshPlugins(project); })} className={TAP}>{w.pending === "refresh" ? "Refreshing…" : "Refresh"}</Button>
      </div>
      <Async state={state} what="plugins" reload={reload}>
        {(view) => (
          <PluginsPanel
            view={view} project={project} readOnly={readOnly} pending={w.pending} q={q} onAction={act} onAskUninstall={(id, scope, projectPath) => setAsk({ id, scope, projectPath })}
            onUpdateMarketplace={(name) => void w.run(`marketplace:${name}`, async () => (await updateMarketplace(project, name)).message)}
          />
        )}
      </Async>
      <ConfirmDialog
        open={ask !== null} title={`Uninstall ${ask?.id ?? "plugin"}?`} body={UNINSTALL_BODY} confirmLabel="Uninstall" destructive busy={w.pending !== null}
        onCancel={() => setAsk(null)} onConfirm={() => { const a = ask; setAsk(null); if (a) act("uninstall", a.id, a.scope, a.projectPath); }}
      />
    </div>
  );
}
