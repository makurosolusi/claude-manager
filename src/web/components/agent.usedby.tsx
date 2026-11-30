import type { AgentUseResponse, AgentUseRow } from "../../server/agents.types.ts";
import { Panel } from "@/components/panel.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { useApi } from "@/lib/api.client.ts";
import { couldnt } from "@/lib/error.copy.ts";
import { fmtProject, plural } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";

/** Sessions shown on a card before "and n more". */
const CARD_USES = 2;
const SHORT_ID = 8;
const LINK = "block min-w-0 truncate rounded-sm underline-offset-2 outline-hidden hover:underline focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:flex max-sm:min-h-11 max-sm:items-center";

/** Recent uses: undefined while loading, or the error. */
export interface UsesState { rows?: AgentUseRow[]; truncated?: boolean; error?: Error }

/** Who started the agent: the session's main agent, or a plain session. */
const by = (u: AgentUseRow) => (u.main_agent === u.agent ? "as the main agent" : u.main_agent ? `by ${u.main_agent}` : "by a plain session");

function Use({ use }: { use: AgentUseRow }) {
  return (
    <li className="min-w-0">
      <a href={hashHref(`/sessions/${encodeURIComponent(use.session_id)}`)} className={LINK} title={use.title ?? use.session_id}>{use.title ?? `Session ${use.session_id.slice(0, SHORT_ID)}`}</a>
      <span className="block text-xs break-words text-muted-foreground">
        {use.project_cwd ? <span title={use.project_cwd}>{fmtProject(use.project_cwd)}</span> : "Project not recorded"} · {by(use)} · {plural(use.runs, "run")} · <RelativeTime iso={use.last_ts} />
      </span>
    </li>
  );
}

/** "Used by" in words: the newest sessions of one agent. */
export function UsedBy({ uses, max = CARD_USES, requests }: { uses: UsesState; max?: number; requests: number }) {
  if (uses.error && !uses.rows) return <p role="alert">{couldnt("load the sessions", uses.error.message)}</p>;
  if (!uses.rows) return <p role="status">Loading…</p>;
  if (!uses.rows.length) return <p>{requests > 0 && uses.truncated ? "Not among the 200 newest uses." : requests > 0 ? "No session found." : "No session in 30 days."}</p>;
  const more = uses.rows.length - max;
  return (
    <>
      <ul className="flex flex-col gap-1.5">{uses.rows.slice(0, max).map((u) => <Use key={u.session_id} use={u} />)}</ul>
      {more > 0 && <p className="mt-1 text-xs text-muted-foreground">and {plural(more, "more session", "more sessions")}</p>}
    </>
  );
}

/** Sessions shown on the agent's own page. */
const PANEL_USES = 20;

/** Used-by panel of the agent page, last 30 days. */
export function UsedByPanel({ name, requests, tick }: { name: string; requests: number; tick: number }) {
  const { data, error } = useApi<AgentUseResponse>("/api/agent-use", {}, tick);
  return (
    <Panel title="Used by, last 30 days">
      <div className="text-[13px]"><UsedBy uses={{ rows: data?.items.filter((u) => u.agent === name), truncated: data?.truncated, error }} max={PANEL_USES} requests={requests} /></div>
    </Panel>
  );
}
