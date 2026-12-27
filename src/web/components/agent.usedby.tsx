import { Users } from "lucide-react";
import type { AgentUseResponse, AgentUseRow } from "../../server/agents.types.ts";
import { BotIdentity } from "@/components/bot.identity.tsx";
import { Panel } from "@/components/panel.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { useApi } from "@/lib/api.client.ts";
import { managerPersona } from "@/lib/bot.persona.ts";
import { COULDNT } from "@/lib/error.copy.ts";
import { fmtInt, fmtProject, fmtTime, plural } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";
import { hashHref } from "@/lib/hash.route.ts";

/** Sessions shown on a card before "and n more". */
const CARD_USES = 2;
const LINK = "block min-w-0 truncate rounded-sm underline-offset-2 outline-hidden hover:underline focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:flex max-sm:min-h-11 max-sm:items-center";

const SAY = words(
  {
    asMain: "as the main agent", byPlain: "by a plain session", by: "by", teamManager: (team: string) => `(${team} manager)`, untitled: "Untitled", noProject: "Project not recorded",
    runs: (n: number) => plural(n, "run"), load: "load the sessions", loading: "Loading…", notAmong: "Not among the 200 newest uses.", noSession: "No session found.", noneMonth: "No session in 30 days.",
    more: (n: number) => `and ${plural(n, "more session", "more sessions")}`, panel: "Used by, last 30 days",
  },
  {
    asMain: "sebagai agent utama", byPlain: "oleh sesi biasa", by: "oleh", teamManager: (team) => `(manager ${team})`, untitled: "Tanpa judul", noProject: "Proyek tidak tercatat",
    runs: (n) => `${fmtInt(n)} kali jalan`, load: "memuat sesinya", loading: "Memuat…", notAmong: "Tidak ada di 200 pemakaian terbaru.", noSession: "Sesi tidak ditemukan.", noneMonth: "Tidak ada sesi dalam 30 hari.",
    more: (n) => `dan ${fmtInt(n)} sesi lagi`, panel: "Dipakai oleh, 30 hari terakhir",
  },
);

/** Recent uses: undefined while loading, or the error. */
export interface UsesState { rows?: AgentUseRow[]; truncated?: boolean; error?: Error }

/** Who started the agent: the session's main agent (its face and nickname), or a plain session. */
function By({ use }: { use: AgentUseRow }) {
  const t = SAY();
  if (use.main_agent === use.agent) return <>{t.asMain}</>;
  if (!use.main_agent) return <>{t.byPlain}</>;
  const mgr = use.main_agent === "manager" || use.main_agent.endsWith("-manager");
  const team = mgr ? managerPersona(use.main_agent).division : null;
  return <span className="inline-flex items-center gap-1 align-middle">{t.by} <BotIdentity name={mgr ? "manager" : use.main_agent} manager={mgr} size="sm" />{team && <span>{t.teamManager(team)}</span>}</span>;
}

/** A session without a title, in words: "Untitled · shop-web · Nov 25". */
export const untitled = (u: Pick<AgentUseRow, "project_cwd" | "last_ts">): string =>
  [SAY().untitled, u.project_cwd ? fmtProject(u.project_cwd) : null, fmtTime(u.last_ts).split(",")[0]].filter(Boolean).join(" · ");

function Use({ use }: { use: AgentUseRow }) {
  return (
    <li className="min-w-0">
      <a href={hashHref(`/sessions/${encodeURIComponent(use.session_id)}`)} className={LINK} title={use.title ?? untitled(use)}>{use.title ?? untitled(use)}</a>
      <span className="block text-xs break-words text-muted-foreground">
        {use.project_cwd ? <span title={use.project_cwd}>{fmtProject(use.project_cwd)}</span> : SAY().noProject} · <By use={use} /> · {SAY().runs(use.runs)} · <RelativeTime iso={use.last_ts} />
      </span>
    </li>
  );
}

/** "Used by" in words: the newest sessions of one agent. */
export function UsedBy({ uses, max = CARD_USES, requests }: { uses: UsesState; max?: number; requests: number }) {
  const t = SAY();
  if (uses.error && !uses.rows) return <p role="alert">{COULDNT()(t.load, uses.error.message)}</p>;
  if (!uses.rows) return <p role="status">{t.loading}</p>;
  if (!uses.rows.length) return <p>{requests > 0 && uses.truncated ? t.notAmong : requests > 0 ? t.noSession : t.noneMonth}</p>;
  const more = uses.rows.length - max;
  return (
    <>
      <ul className="flex flex-col gap-1.5">{uses.rows.slice(0, max).map((u) => <Use key={u.session_id} use={u} />)}</ul>
      {more > 0 && <p className="mt-1 text-xs text-muted-foreground">{t.more(more)}</p>}
    </>
  );
}

/** Sessions shown on the agent's own page. */
const PANEL_USES = 20;

/** Used-by panel of the agent page, last 30 days. */
export function UsedByPanel({ name, requests, tick }: { name: string; requests: number; tick: number }) {
  const { data, error } = useApi<AgentUseResponse>("/api/agent-use", {}, tick);
  return (
    <Panel icon={Users} title={SAY().panel}>
      <div className="text-[13px]"><UsedBy uses={{ rows: data?.items.filter((u) => u.agent === name), truncated: data?.truncated, error }} max={PANEL_USES} requests={requests} /></div>
    </Panel>
  );
}
