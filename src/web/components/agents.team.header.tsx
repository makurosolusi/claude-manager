import type { AgentRow } from "../../server/agents.types.ts";
import type { DivisionView } from "../../server/divisions.types.ts";
import { CopyButton } from "@/components/agent.copy.tsx";
import { BotIdentity } from "@/components/bot.identity.tsx";
import { EmptyState } from "@/components/empty.state.tsx";
import { FaceStack } from "@/components/face.stack.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import type { LiveBot } from "@/lib/agents.live.ts";
import { accentText } from "@/lib/division.accent.ts";
import { iconOf } from "@/lib/divisions.view.ts";
import { cn } from "@/lib/cn.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { UI_ICON } from "@/lib/icon.map.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    yourTeam: "Your team", managerLine: "Your manager · leads every team", notInstalled: "Not installed", teams: "Teams", team: (name: string) => `${name} team`,
    working: (n: number) => `${n} working now`,
    emptyTitle: "No agents yet", emptyLine: "Install the team and Max gets coders, reviewers and testers to hand work to.", copy: "Copy install command",
  },
  {
    yourTeam: "Tim Anda", managerLine: "Manager Anda · memimpin semua tim", notInstalled: "Belum terpasang", teams: "Tim", team: (name) => `Tim ${name}`,
    working: (n) => `${n} sedang bekerja`,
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

/** The team as an org chart: Max (the manager) leads, each team's faces follow (working ones ringed). */
export function AgentsTeamHeader({ rows, divisions = [], live = new Map() }: AgentsTeamHeaderProps) {
  const manager = rows.find((r) => r.name === "manager" && r.kind === "preset");
  const working = rows.filter((r) => r !== manager && live.get(r.name)?.presence === "working").length;
  const kind = new Map(rows.map((r) => [r.name, r]));
  const teams = divisions.filter((d) => d.roster.length > 0);
  const t = SAY();
  return (
    <section aria-label={t.yourTeam} className="flex flex-col gap-4 rounded-xl bg-card p-4 sm:flex-row sm:items-center sm:gap-6">
      <div className="flex min-w-0 shrink-0 flex-col gap-2">
        <BotIdentity name="manager" manager size="lg" presence={live.get("manager")?.presence} href={manager ? hashHref("/agents/manager") : undefined} line={t.managerLine} className={TAP_LINKS} />
        {!manager && <ToneBadge tone="warning" icon={UI_ICON.error}>{t.notInstalled}</ToneBadge>}
      </div>
      {teams.length > 0 && (
        <ul aria-label={t.teams} className="flex min-w-0 flex-1 flex-wrap gap-2">
          {teams.map((d) => {
            const bots = d.roster.map((name) => ({ name, icon: kind.get(name)?.icon, from: kind.get(name)?.kind, presence: live.get(name)?.presence }));
            const Icon = iconOf(d);
            return (
              <li key={d.id} className={cn("flex min-w-0 items-center gap-3 rounded-lg bg-foreground/[0.04] py-2 pr-3 pl-2.5")}>
                <Icon aria-hidden className={cn("size-3.5 shrink-0", accentText(d))} />
                <a href={hashHref(`/divisions/${encodeURIComponent(d.id)}`)} className={LINK}>{d.name}</a>
                <FaceStack bots={bots} label={t.team(d.name)} max={TEAM_FACES} size={24} />
              </li>
            );
          })}
        </ul>
      )}
      {working > 0 && <p className="text-sm text-tone-info-fg">{t.working(working)}</p>}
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
