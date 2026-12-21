import { useState } from "react";
import { mcpWhyReadOnly, type McpServer } from "../../server/claude.types.ts";
import { ClaudeList, type ClaudeListItem } from "@/components/claude.list.tsx";
import { NO_MATCHES } from "@/components/claude.hooks.group.tsx";
import { ClaudeListToolbar } from "@/components/claude.list.toolbar.tsx";
import { matchesQuery } from "@/lib/claude.params.ts";
import { Async, ClaudeNotice, Empty, Switch } from "@/components/claude.ui.tsx";
import { SourceBadge } from "@/components/claude.source.badge.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { setMcpServer, useClaude, useClaudeWrite, type McpView } from "@/lib/claude.api.ts";

/** Empty state: what an MCP server gives and how to get one, without command-line jargon. */
export const MCP_EMPTY = "No MCP servers yet. An MCP server gives Claude extra tools, like reading your calendar or a database. To add one, follow its maker's setup steps, or install a plugin that includes one on the Plugins tab.";
export const MCP_FOOTER = "This list only reads your settings; nothing is started here. To turn a personal server on or off, type /mcp in a chat.";

/** Under the row of an approved .mcp.json server that /mcp turned off. */
export const SESSION_OFF_HINT = "Approved, but turned off in a session. Turn it back on with /mcp.";

/** Plain-text status badge of a server; nothing for a plain configured one. `by` is the scope that shadows it. */
export function StatusBadge({ s, by }: { s: McpServer; by?: string }) {
  if (s.status === "pending-approval") return <ToneBadge tone="warning">Needs approval</ToneBadge>;
  if (s.status === "rejected") return <ToneBadge tone="danger">Rejected</ToneBadge>;
  if (s.status === "shadowed") return <ToneBadge tone="neutral">Shadowed by {by ?? "another scope"}</ToneBadge>;
  if (s.status === "disabled") return <ToneBadge tone="neutral">Off in a session</ToneBadge>;
  return null;
}

const namesOf = (label: string, o: Record<string, string>) => (Object.keys(o).length ? <p>{label}: {Object.keys(o).join(", ")}</p> : null);

/** Servers as list rows. Only `.mcp.json` rows (`toggle`) get the approve/reject switch, and not in read-only mode. Names only, never values. */
export function mcpItems(servers: McpServer[], o: { readOnly: boolean; pending: string | null; onToggle: (s: McpServer, enabled: boolean) => void }): ClaudeListItem[] {
  const first = new Map<string, string>(); // precedence order: the first row with a name wins
  for (const s of servers) if (s.status !== "shadowed" && !first.has(s.name)) first.set(s.name, s.scope);
  return servers.map((s) => {
    const on = s.status === "configured" || s.status === "disabled"; // /mcp-off is still approved
    const why = mcpWhyReadOnly(s);
    return {
      id: `${s.scope}:${s.name}`,
      name: s.name,
      nameExtra: <ToneBadge tone="neutral">{s.transport}</ToneBadge>,
      meta: (
        <>
          <code className="break-all">{s.target}</code>
          {namesOf("Env", s.env)}
          {namesOf("Headers", s.headers)}
          {s.toggle && s.status === "disabled" && <p>{SESSION_OFF_HINT}</p>}
        </>
      ),
      status: <><SourceBadge scope={s.scope} /><StatusBadge s={s} by={first.get(s.name)} /></>,
      actions: s.toggle && !o.readOnly
        ? <Switch on={on} label={`${s.name} ${on ? "enabled" : "disabled"}`} busy={o.pending !== null} onToggle={() => o.onToggle(s, !on)} />
        : <span className="text-xs text-muted-foreground">Read-only: {s.toggle ? "this dashboard was started read-only." : why ?? "this server has no switch here."}</span>,
    };
  });
}

/** Servers whose name, transport, target or scope contain every word of `q`. */
export const filterServers = (servers: McpServer[], q: string): McpServer[] =>
  servers.filter((s) => matchesQuery(q, s.name, s.transport, s.target, s.scope));

/** MCP tab: fetches `/mcp` only. It never connects to a server; toggling approves or rejects a `.mcp.json` entry. */
export function McpTab({ project, readOnly, q = "" }: { project: string | undefined; readOnly: boolean; q?: string }) {
  const [tick, setTick] = useState(0);
  const reload = () => setTick((t) => t + 1);
  const state = useClaude<McpView>("/mcp", project, tick);
  const w = useClaudeWrite(reload);
  return (
    <div className="flex flex-col gap-3">
      <ClaudeNotice notice={w.notice} onClose={w.clear} onReload={reload} />
      <ClaudeListToolbar tab="mcp" project={project} q={q} placeholder="Search MCP servers" />
      <Async state={state} what="MCP servers" reload={reload}>
        {(view) => {
          const shown = filterServers(view.servers, q);
          return (
          <>
            {(view.warnings ?? []).map((m) => <p key={m} role="alert" className="rounded-md border border-destructive/40 px-3 py-2 text-sm text-destructive">{m}</p>)}
            {!view.servers.length ? <Empty>{MCP_EMPTY}</Empty> :!shown.length ? <Empty>{NO_MATCHES}</Empty> : (
              <ClaudeList
                label="MCP servers"
                items={mcpItems(shown, { readOnly, pending: w.pending, onToggle: (s, enabled) => void w.run(s.name, async () => { await setMcpServer(project, s.name, enabled, view.etag); }) })}
              />
            )}
          </>
          );
        }}
      </Async>
      <p className="text-xs text-muted-foreground">{MCP_FOOTER}</p>
    </div>
  );
}
