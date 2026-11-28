import { useState } from "react";
import type { PluginsView } from "../../server/claude.types.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { Async, ClaudeNotice, Empty, Scroll, Switch, TABLE, TAP, TD, TH } from "@/components/claude.ui.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { ApiRequestError } from "@/lib/api.client.ts";
import { pluginAction, useClaude, useClaudeWrite, type PluginAction } from "@/lib/claude.api.ts";
import { UI_ICON } from "@/lib/icon.map.ts";

export const CLI_MISSING = "Claude Code CLI not found on PATH";
export const RELOAD_HINT = "Run /reload-plugins in a running session, or start a new one.";
export const UNINSTALL_BODY = "The plugin is removed, but its data is kept.";
const SELECT = "h-11 rounded-md border border-input bg-background px-2 text-sm outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring sm:h-8";

type Act = (a: PluginAction["action"], id: string, scope: string) => void;
interface PanelProps { view: PluginsView; readOnly: boolean; pending: string | null; onAction: Act; onAskUninstall: (id: string, scope: string) => void }

/** Installed plugins (switch, badges, Uninstall) and the marketplace list (Install). Hook-free; the tab owns state. */
export function PluginsPanel({ view, readOnly, pending, onAction, onAskUninstall }: PanelProps) {
  if (view.cli !== "ok") return <Empty>{view.cli === "missing" ? CLI_MISSING : "The Claude Code CLI failed to list plugins. Try again."}</Empty>;
  const groups = Map.groupBy(view.available, (a) => a.marketplace);
  return (
    <div className="flex flex-col gap-5">
      {pending && <p role="status" className="text-sm text-muted-foreground">Working on {pending.split(":")[1]}… this can take a few seconds.</p>}
      <section className="flex flex-col gap-2" aria-label="Installed plugins">
        <h3 className="text-sm font-medium">Installed</h3>
        {!view.installed.length ? <Empty>No plugins installed.</Empty> : (
          <Scroll>
            <table className={TABLE}>
              <thead><tr><th className={TH}>Plugin</th><th className={TH}>Version</th><th className={TH}>Scope</th><th className={TH}>Status</th>{!readOnly && <th className={TH}>Actions</th>}</tr></thead>
              <tbody className="divide-y">
                {view.installed.map((p) => (
                  <tr key={`${p.id}:${p.scope}`}>
                    <td className={`${TD} font-mono text-xs break-all`}>{p.id}</td>
                    <td className={`${TD} text-xs`}>{p.version}</td>
                    <td className={`${TD} text-xs`}>{p.scope}</td>
                    <td className={TD}>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {readOnly ? <span className="text-xs">{p.enabled ? "Enabled" : "Disabled"}</span> : (
                          <Switch on={p.enabled} label={`${p.id} ${p.enabled ? "enabled" : "disabled"}`} busy={pending !== null} onToggle={() => onAction(p.enabled ? "disable" : "enable", p.id, p.scope)} />
                        )}
                        {p.errors.map((m) => <ToneBadge key={m} tone="danger" icon={UI_ICON.error}>{m}</ToneBadge>)}
                        {p.notes.map((m) => <ToneBadge key={m} tone="info" icon={UI_ICON.prompt}>{m}</ToneBadge>)}
                      </div>
                    </td>
                    {!readOnly && (
                      <td className={TD}><Button size="xs" variant="outline" disabled={pending !== null} onClick={() => onAskUninstall(p.id, p.scope)} className={TAP}>{pending === `uninstall:${p.id}` ? "Uninstalling…" : "Uninstall"}</Button></td>
                    )}
                  </tr>
                ))}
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
                      <Button type="submit" size="xs" disabled={pending !== null} className={TAP}>{pending === `install:${a.id}` ? "Installing…" : "Install"}</Button>
                    </form>
                  )}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </section>
      <p className="text-xs text-muted-foreground">{RELOAD_HINT}</p>
    </div>
  );
}

/** Plugins tab: fetches `/plugins` only. Actions run through the CLI (seconds), so they show a pending state; uninstall asks first. */
export function PluginsTab({ project, readOnly }: { project: string | undefined; readOnly: boolean }) {
  const [tick, setTick] = useState(0);
  const reload = () => setTick((t) => t + 1);
  const [ask, setAsk] = useState<{ id: string; scope: string } | null>(null);
  const state = useClaude<PluginsView>("/plugins", project, tick);
  const w = useClaudeWrite(reload);
  const noCli = state.error instanceof ApiRequestError && state.error.status === 503; // the route answers 503 install-claude
  const act = (action: PluginAction["action"], id: string, scope: string) =>
    w.run(`${action}:${id}`, async () => (await pluginAction(project, { action, id, scope, ...(action === "uninstall" ? { confirm: true } : {}) })).message);
  return (
    <div className="flex flex-col gap-3">
      <ClaudeNotice notice={w.notice} onClose={w.clear} onReload={reload} />
      {noCli ? <Empty>{CLI_MISSING}</Empty> : (
        <Async state={state} what="plugins" reload={reload}>
          {(view) => <PluginsPanel view={view} readOnly={readOnly} pending={w.pending} onAction={(a, id, s) => void act(a, id, s)} onAskUninstall={(id, scope) => setAsk({ id, scope })} />}
        </Async>
      )}
      <ConfirmDialog
        open={ask !== null} title={`Uninstall ${ask?.id ?? "plugin"}?`} body={UNINSTALL_BODY} confirmLabel="Uninstall" destructive busy={w.pending !== null}
        onCancel={() => setAsk(null)} onConfirm={() => { const a = ask; setAsk(null); if (a) void act("uninstall", a.id, a.scope); }}
      />
    </div>
  );
}
