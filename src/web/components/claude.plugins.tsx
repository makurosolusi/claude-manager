import { useState } from "react";
import type { PluginsView } from "../../server/claude.types.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { Async, ClaudeNotice, Empty, Scroll, Switch, TABLE, TAP, TD, TH } from "@/components/claude.ui.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { MarketplaceList } from "@/components/claude.marketplaces.tsx";
import { pluginAction, refreshPlugins, updateMarketplace, useClaude, useClaudeWrite, type PluginAction } from "@/lib/claude.api.ts";
import { couldnt } from "@/lib/error.copy.ts";
import { UI_ICON } from "@/lib/icon.map.ts";

export const CLI_MISSING = "Claude Code CLI not found on PATH";
export const RELOAD_HINT = "Run /reload-plugins in a running session, or start a new one.";
export const UNINSTALL_BODY = "The plugin is removed, but its data is kept.";
const SELECT = "h-11 rounded-md border border-input bg-background px-2 text-sm outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring sm:h-8";

export const OTHER_PROJECT_HINT = "open that project to change it";
type BusyAction = PluginAction["action"] | "marketplace-update";
const BUSY_VERB: Record<BusyAction, string> = { install: "Installing", uninstall: "Uninstalling", enable: "Enabling", disable: "Disabling", update: "Updating", "marketplace-update": "Updating marketplace" };
type Act = (a: PluginAction["action"], id: string, scope: string, projectPath?: string | null) => void;
type PluginsData = PluginsView & { message?: string; busy?: { action: BusyAction; id: string } | null };
interface PanelProps {
  view: PluginsData; project?: string; readOnly: boolean; pending: string | null; onAction: Act;
  onAskUninstall: (id: string, scope: string, projectPath: string | null) => void; onUpdateMarketplace?: (name: string) => void;
}

const projectName = (path: string) => path.split("/").filter(Boolean).pop() ?? path;
/** True when the selected project (a cwd) is the row's project or lives inside it. */
const isSelected = (project: string | undefined, path: string) => project === path || (project?.startsWith(`${path}/`) ?? false);

/** Installed plugins (switch, badges, Uninstall) and the marketplace list (Install). Hook-free; the tab owns state. */
export function PluginsPanel({ view, project, readOnly, pending, onAction, onAskUninstall, onUpdateMarketplace = () => {} }: PanelProps) {
  if (view.cli !== "ok") return <Empty>{view.cli === "missing" ? CLI_MISSING : couldnt("list plugins", view.message ?? "The Claude Code CLI returned an error")}</Empty>;
  const groups = Map.groupBy(view.available, (a) => a.marketplace);
  const running = view.busy ?? null;
  const locked = pending !== null || running !== null;
  // Project/local rows of other projects stay hidden while a project is selected; under "All projects" they show read-only.
  const rows = view.installed.filter((p) => !p.projectPath || project === undefined || isSelected(project, p.projectPath));
  return (
    <div className="flex flex-col gap-5">
      {pending && <p role="status" className="text-sm text-muted-foreground">Working on {pending.split(":")[1]}… this can take a few seconds.</p>}
      {running && !pending && <p role="status" className="text-sm text-muted-foreground">{BUSY_VERB[running.action]} {running.id}… other Claude settings saves wait until it finishes.</p>}
      <section className="flex flex-col gap-2" aria-label="Installed plugins">
        <h3 className="text-sm font-medium">Installed</h3>
        {!rows.length ? <Empty>No plugins installed.</Empty> : (
          <Scroll>
            <table className={TABLE}>
              <thead><tr><th className={TH}>Plugin</th><th className={TH}>Version</th><th className={TH}>Scope</th><th className={TH}>Status</th>{!readOnly && <th className={TH}>Actions</th>}</tr></thead>
              <tbody className="divide-y">
                {rows.map((p) => {
                  const other = p.projectPath !== null && !isSelected(project, p.projectPath); // only reachable under "All projects"
                  const ro = readOnly || other;
                  return (
                    <tr key={`${p.id}:${p.scope}:${p.projectPath ?? ""}`}>
                      <td className={`${TD} font-mono text-xs break-all`}>{p.id}</td>
                      <td className={`${TD} text-xs`}>{p.version}</td>
                      <td className={`${TD} text-xs`}>{p.scope}{p.projectPath && <span className="block text-muted-foreground" title={p.projectPath}>{projectName(p.projectPath)}</span>}</td>
                      <td className={TD}>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {ro ? <span className="text-xs">{p.enabled ? "Enabled" : "Disabled"}</span> : (
                            <Switch on={p.enabled} label={`${p.id} ${p.enabled ? "enabled" : "disabled"}`} busy={locked} onToggle={() => onAction(p.enabled ? "disable" : "enable", p.id, p.scope, p.projectPath)} />
                          )}
                          {p.errors.map((m) => <ToneBadge key={m} tone="danger" icon={UI_ICON.error}>{m}</ToneBadge>)}
                          {p.notes.map((m) => <ToneBadge key={m} tone="info" icon={UI_ICON.prompt}>{m}</ToneBadge>)}
                        </div>
                      </td>
                      {!readOnly && (
                        <td className={TD}>
                          {other ? <span className="text-xs text-muted-foreground">{OTHER_PROJECT_HINT}</span> : (
                            <span className="flex flex-wrap gap-1.5">
                              <Button size="xs" variant="outline" disabled={locked} onClick={() => onAction("update", p.id, p.scope, p.projectPath)} className={TAP}>{pending === `update:${p.id}` ? "Updating…" : "Update"}</Button>
                              <Button size="xs" variant="outline" disabled={locked} onClick={() => onAskUninstall(p.id, p.scope, p.projectPath)} className={TAP}>{pending === `uninstall:${p.id}` ? "Uninstalling…" : "Uninstall"}</Button>
                            </span>
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </Scroll>
        )}
      </section>
      <section className="flex flex-col gap-2" aria-label="Browse plugins">
        <h3 className="text-sm font-medium">Browse</h3>
        {!view.available.length && <Empty>No marketplace plugins available.</Empty>}
        {[...groups].map(([market, items]) => (
          <div key={market} className="flex flex-col gap-1">
            <h4 className="text-xs font-medium text-muted-foreground">{market}</h4>
            <ul className="divide-y rounded-md border">
              {items.map((a) => (
                <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                  <div className="min-w-0"><div className="font-mono text-xs break-all">{a.id}{a.version && <span className="ml-1.5 text-fg-subtle">{a.version}</span>}</div>{a.description && <p className="text-xs text-muted-foreground">{a.description}</p>}</div>
                  {!readOnly && (
                    <form className="flex items-center gap-1.5" onSubmit={(e) => { e.preventDefault(); onAction("install", a.id, String(new FormData(e.currentTarget).get("scope"))); }}>
                      <select name="scope" aria-label={`Scope for ${a.id}`} defaultValue="user" className={SELECT}><option value="user">User</option><option value="project">Project</option><option value="local">Local</option></select>
                      <Button type="submit" size="xs" disabled={locked} className={TAP}>{pending === `install:${a.id}` ? "Installing…" : "Install"}</Button>
                    </form>
                  )}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </section>
      <MarketplaceList marketplaces={view.marketplaces} readOnly={readOnly} locked={locked} pending={pending} onUpdate={onUpdateMarketplace} />
      <p className="text-xs text-muted-foreground">{RELOAD_HINT}</p>
    </div>
  );
}

/** Plugins tab: fetches `/plugins` only. Actions run through the CLI (seconds), so they show a pending state; uninstall asks first. */
export function PluginsTab({ project, readOnly }: { project: string | undefined; readOnly: boolean }) {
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
      <div><Button size="xs" variant="outline" disabled={w.pending !== null} onClick={() => void w.run("refresh", async () => { await refreshPlugins(project); })} className={TAP}>{w.pending === "refresh" ? "Refreshing…" : "Refresh"}</Button></div>
      <Async state={state} what="plugins" reload={reload}>
        {(view) => (
          <PluginsPanel
            view={view} project={project} readOnly={readOnly} pending={w.pending} onAction={act} onAskUninstall={(id, scope, projectPath) => setAsk({ id, scope, projectPath })}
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
