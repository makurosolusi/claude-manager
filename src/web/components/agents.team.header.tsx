import type { AgentRow } from "../../server/agents.types.ts";
import type { DivisionView } from "../../server/divisions.types.ts";
import { CopyButton } from "@/components/agent.copy.tsx";
import { BotIdentity } from "@/components/bot.identity.tsx";
import { CostCell } from "@/components/cost.cell.tsx";
import { EmptyState } from "@/components/empty.state.tsx";
import { FaceStack } from "@/components/face.stack.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import type { LiveBot } from "@/lib/agents.live.ts";
import { accentDot } from "@/lib/division.accent.ts";
import { cn } from "@/lib/cn.ts";
import { plural } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { statusText } from "@/lib/agents.owner.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    yourTeam: "Your team", managerLine: "Your manager · leads every team", notInstalled: "Not installed", teams: "Teams", team: (name: string) => `${name} team`,
    workers: (n: number) => plural(n, "helper"), active: (n: number) => `${n} active`, working: (n: number) => `${n} working now`, est: "est.", inDays: "in 30 days",
    emptyTitle: "No agents yet", emptyLine: "Install the team and Max gets coders, reviewers and testers to hand work to.", copy: "Copy install command",
  },
  {
    yourTeam: "Tim Anda", managerLine: "Manager Anda · memimpin semua tim", notInstalled: "Belum terpasang", teams: "Tim", team: (name) => `Tim ${name}`,
    workers: (n) => `${n} pembantu`, active: (n) => `${n} aktif`, working: (n) => `${n} sedang bekerja`, est: "perkiraan", inDays: "dalam 30 hari",
    emptyTitle: "Belum ada agent", emptyLine: "Pasang tim, lalu Max punya coder, reviewer, dan tester untuk diberi tugas.", copy: "Salin perintah pasang",
  },
);

export const INSTALL_COMMAND = "claude-manager install";
/** Faces per team before "+N". */
const TEAM_FACES = 5;
/** BotIdentity links get a 44 px tap target on phones (the primitive leaves the name link text-sized). */
export const TAP_LINKS = "max-sm:[&_a]:inline-flex max-sm:[&_a]:min-h-11 max-sm:[&_a]:min-w-11 max-sm:[&_a]:items-center";
const LINK = "rounded-sm text-sm font-medium outline-hidden hover:underline focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:inline-flex max-sm:min-h-11 max-sm:items-center";

/** Props of the org header on My team. */
export interface AgentsTeamHeaderProps {
  /** The pool (manager and workers). */
  rows: readonly AgentRow[];
  /** Teams, Default first; each shows its roster as faces. */
  divisions?: readonly DivisionView[];
  /** Live bots by agent name; drives rings and "working now". */
  live?: ReadonlyMap<string, LiveBot>;
}

/** The team as an org chart: Max (the manager) leads, each team's faces follow (working ones ringed), then the 30-day summary. */
export function AgentsTeamHeader({ rows, divisions = [], live = new Map() }: AgentsTeamHeaderProps) {
  const manager = rows.find((r) => r.name === "manager" && r.kind === "preset");
  const workers = rows.filter((r) => r !== manager);
  const active = workers.filter((r) => statusText(r).word === "Active").length;
  const working = workers.filter((r) => live.get(r.name)?.presence === "working").length;
  const cost = rows.reduce((a, r) => a + r.usage.cost_usd, 0);
  const unpriced = rows.reduce((a, r) => a + r.usage.unpriced, 0);
  const kind = new Map(rows.map((r) => [r.name, r]));
  const teams = divisions.filter((d) => d.roster.length > 0);
  const t = SAY();
  return (
    <section aria-label={t.yourTeam} className="flex flex-col gap-4 rounded-xl border bg-card p-4 sm:flex-row sm:items-center sm:gap-6">
      <div className="flex min-w-0 shrink-0 flex-col gap-2">
        <BotIdentity name="manager" manager size="lg" presence={live.get("manager")?.presence} href={manager ? hashHref("/agents/manager") : undefined} line={t.managerLine} className={TAP_LINKS} />
        {!manager && <ToneBadge tone="warning">{t.notInstalled}</ToneBadge>}
      </div>
      {teams.length > 0 && (
        <ul aria-label={t.teams} className="flex min-w-0 flex-1 flex-wrap gap-2 sm:border-l sm:pl-6">
          {teams.map((d) => {
            const bots = d.roster.map((name) => ({ name, icon: kind.get(name)?.icon, from: kind.get(name)?.kind, presence: live.get(name)?.presence }));
            return (
              <li key={d.id} className={cn("flex min-w-0 items-center gap-3 rounded-lg border py-2 pr-3 pl-2.5")}>
                <span aria-hidden className={cn("size-2 shrink-0 rounded-full", accentDot(d))} />
                <a href={hashHref(`/divisions/${encodeURIComponent(d.id)}`)} className={LINK}>{d.name}</a>
                <FaceStack bots={bots} label={t.team(d.name)} max={TEAM_FACES} size={24} />
              </li>
            );
          })}
        </ul>
      )}
      <p className="min-w-0 text-sm text-muted-foreground sm:max-w-48">
        {t.workers(workers.length)} · {t.active(active)}{working > 0 && <> · <span className="text-tone-info-fg">{t.working(working)}</span></>} · {t.est} <CostCell usd={cost} unpriced={unpriced} /> {t.inDays}
      </p>
    </section>
  );
}

/** Empty team: the manager's face and the command that installs the team. */
export function TeamEmpty() {
  return (
    <div className="flex flex-col items-center gap-3">
      <EmptyState bot="manager" title={SAY().emptyTitle} line={SAY().emptyLine} size="compact" />
      <div className="flex items-center gap-1 text-sm">
        <code className="rounded-md bg-muted px-2 py-1 font-mono text-foreground">{INSTALL_COMMAND}</code>
        <CopyButton text={INSTALL_COMMAND} label={SAY().copy} />
      </div>
    </div>
  );
}
