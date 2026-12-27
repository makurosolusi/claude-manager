import { useState } from "react";
import { mcpWhyReadOnly, type McpServer } from "../../server/claude.types.ts";
import { ClaudeList, type ClaudeListItem } from "@/components/claude.list.tsx";
import { HOOK_SAY, MCP_SAY } from "@/lib/claude.extras.words.ts";
import { ClaudeListToolbar } from "@/components/claude.list.toolbar.tsx";
import { matchesQuery } from "@/lib/claude.params.ts";
import { Async, ClaudeNotice, Empty, Switch } from "@/components/claude.ui.tsx";
import { SourceBadge } from "@/components/claude.source.badge.tsx";
import { Ban, Cable, CircleSlash, ShieldCheck } from "lucide-react";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { setMcpServer, useClaude, useClaudeWrite, type McpView } from "@/lib/claude.api.ts";

/** Empty state: what an MCP server gives and how to get one, without command-line jargon. */
export const MCP_EMPTY = MCP_SAY("en").empty;

/** Under the row of an approved .mcp.json server that /mcp turned off. */
export const SESSION_OFF_HINT = MCP_SAY("en").sessionOff;

/** Plain-text status badge of a server; nothing for a plain configured one. `by` is the scope that shadows it. */
export function StatusBadge({ s, by }: { s: McpServer; by?: string }) {
  const t = MCP_SAY();
  if (s.status === "pending-approval") return <ToneBadge tone="warning" icon={ShieldCheck}>{t.needsApproval}</ToneBadge>;
  if (s.status === "rejected") return <ToneBadge tone="danger" icon={Ban}>{t.rejected}</ToneBadge>;
  if (s.status === "shadowed") return <ToneBadge tone="neutral" icon={CircleSlash}>{t.shadowed(by ?? t.anotherScope)}</ToneBadge>;
  if (s.status === "disabled") return <ToneBadge tone="neutral" icon={CircleSlash}>{t.offInSession}</ToneBadge>;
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
    const t = MCP_SAY();
    return {
      id: `${s.scope}:${s.name}`,
      name: s.name,
      nameExtra: <ToneBadge tone="neutral" icon={Cable}>{s.transport}</ToneBadge>,
      meta: (
        <>
          <code className="break-all">{s.target}</code>
          {namesOf("Env", s.env)}
          {namesOf("Headers", s.headers)}
          {s.toggle && s.status === "disabled" && <p>{t.sessionOff}</p>}
        </>
      ),
      status: <><SourceBadge scope={s.scope} /><StatusBadge s={s} by={first.get(s.name)} /></>,
      actions: s.toggle && !o.readOnly
        ? <Switch on={on} label={t.switchAria(s.name, on)} busy={o.pending !== null} onToggle={() => o.onToggle(s, !on)} />
        : <span className="text-xs text-muted-foreground">{t.readOnly(s.toggle ? t.dashboardReadOnly : why ?? t.noSwitch)}</span>,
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
  const t = MCP_SAY();
  return (
    <div className="flex flex-col gap-3">
      <ClaudeNotice notice={w.notice} onClose={w.clear} onReload={reload} />
      <ClaudeListToolbar tab="mcp" project={project} q={q} placeholder={t.search} />
      <Async state={state} what={t.what} reload={reload}>
        {(view) => {
          const shown = filterServers(view.servers, q);
          return (
          <>
            {(view.warnings ?? []).map((m) => <p key={m} role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{m}</p>)}
            {!view.servers.length ? <Empty>{t.empty}</Empty> : !shown.length ? <Empty>{HOOK_SAY().noMatches}</Empty> : (
              <ClaudeList
                label={t.what}
                items={mcpItems(shown, { readOnly, pending: w.pending, onToggle: (s, enabled) => void w.run(s.name, async () => { await setMcpServer(project, s.name, enabled, view.etag); }) })}
              />
            )}
          </>
          );
        }}
      </Async>
      <p className="text-xs text-muted-foreground">{t.footer}</p>
    </div>
  );
}
