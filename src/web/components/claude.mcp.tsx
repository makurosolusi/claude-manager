import { useState } from "react";
import type { McpServer } from "../../server/claude.types.ts";
import { Async, ClaudeNotice, Empty, Scroll, Switch, TABLE, TD, TH } from "@/components/claude.ui.tsx";
import { SourceBadge } from "@/components/claude.source.badge.tsx";
import { setMcpServer, useClaude, useClaudeWrite, type McpView } from "@/lib/claude.api.ts";

export const MCP_HINT = "toggle with /mcp in a session";
/** Under the switch of an approved .mcp.json server that /mcp turned off. */
export const SESSION_OFF_HINT = "approved, but turned off in a session; turn it back on with /mcp";

const pairs = (o: Record<string, string>) => Object.entries(o).map(([k, v]) => `${k}=${v}`);

/** Servers table. Only `toggle` rows (project .mcp.json) get a switch; every other row shows the /mcp hint. Hook-free. */
export function McpTable({ servers, readOnly, pending, onToggle }: { servers: McpServer[]; readOnly: boolean; pending: string | null; onToggle: (s: McpServer, enabled: boolean) => void }) {
  return (
    <Scroll>
      <table className={TABLE}>
        <thead><tr><th className={TH}>Name</th><th className={TH}>Scope</th><th className={TH}>Transport</th><th className={TH}>Target</th><th className={TH}>Status</th><th className={TH}>Enabled</th></tr></thead>
        <tbody className="divide-y">
          {servers.map((s) => {
            // The switch is the .mcp.json approval; a server turned off with /mcp is still approved, so it shows on plus the hint.
            const on = s.status === "configured" || s.status === "disabled";
            const offInSession = s.toggle && s.status === "disabled";
            const extra = [...pairs(s.env), ...pairs(s.headers)];
            return (
              <tr key={`${s.scope}:${s.name}`}>
                <td className={`${TD} font-mono text-xs break-all`}>{s.name}</td>
                <td className={TD}><SourceBadge scope={s.scope} /></td>
                <td className={`${TD} text-xs`}>{s.transport}</td>
                <td className={`${TD} max-w-72 text-xs break-all`}>
                  <code>{s.target}</code>
                  {extra.length > 0 && <ul className="mt-1 text-muted-foreground">{extra.map((x) => <li key={x}><code>{x}</code></li>)}</ul>}
                </td>
                <td className={`${TD} text-xs`}>{s.status}</td>
                <td className={TD}>
                  {s.toggle && !readOnly ? (
                    <Switch on={on} label={`${s.name} ${on ? "enabled" : "disabled"}`} busy={pending !== null} onToggle={() => onToggle(s, !on)} />
                  ) : s.toggle ? <span className="text-xs">{on ? "On" : "Off"}</span> : <span className="text-xs text-muted-foreground">{MCP_HINT}</span>}
                  {offInSession && <p className="mt-1 text-xs text-muted-foreground">{SESSION_OFF_HINT}</p>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </Scroll>
  );
}

/** MCP tab: fetches `/mcp` only. It never connects to a server; toggling approves or rejects a `.mcp.json` entry. */
export function McpTab({ project, readOnly }: { project: string | undefined; readOnly: boolean }) {
  const [tick, setTick] = useState(0);
  const reload = () => setTick((t) => t + 1);
  const state = useClaude<McpView>("/mcp", project, tick);
  const w = useClaudeWrite(reload);
  return (
    <div className="flex flex-col gap-3">
      <ClaudeNotice notice={w.notice} onClose={w.clear} onReload={reload} />
      <Async state={state} what="MCP servers" reload={reload}>
        {(view) => (
          <>
            {(view.warnings ?? []).map((m) => <p key={m} role="alert" className="rounded-md border border-destructive/40 px-3 py-2 text-sm text-destructive">{m}</p>)}
            {!view.servers.length ? <Empty>No MCP servers yet. Add one with <code className="font-mono">claude mcp add</code>.</Empty> : (
              <McpTable
                servers={view.servers} readOnly={readOnly} pending={w.pending}
                onToggle={(s, enabled) => void w.run(s.name, async () => { await setMcpServer(project, s.name, enabled, view.etag); })}
              />
            )}
          </>
        )}
      </Async>
      <p className="text-xs text-muted-foreground">Servers are read from config, never started here. User and local servers are managed in a session with /mcp.</p>
    </div>
  );
}
