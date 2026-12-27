import { useState, type ReactNode } from "react";
import { ArrowUpCircle, Ban, CircleCheck, CircleHelp, Download, GitPullRequestArrow, PanelRightOpen, Pencil, Plus, ShieldAlert, Unplug } from "lucide-react";
import { ROLE_ICON, SOURCE_ICON, UI_ICON } from "@/lib/icon.map.ts";
import type { AgentRow } from "../../server/agents.types.ts";
import { ActFace } from "@/components/act.mark.tsx";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { actOfPresence } from "@/lib/act.ts";
import { AgentMenu, inPool, type MenuProps } from "@/components/agent.menu.tsx";
import { AgentPeek } from "@/components/agent.peek.tsx";
import { StatusPill } from "@/components/status.pill.tsx";
import { CostCell } from "@/components/cost.cell.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { sourceBadge, sourceKey } from "@/lib/agents.facets.ts";
import { answerText, deleteAnswer, editAnswer, modelText, ownerLabel, purposeText, statusLabel, statusText } from "@/lib/agents.owner.ts";
import { personaText } from "@/lib/persona.text.ts";
import { words } from "../../lang/lang.ts";
import { cn } from "@/lib/cn.ts";
import { CHIP_FILL } from "@/lib/chip.style.ts";
import { fmtInt, plural } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { Truncate } from "@/components/ui/truncate.tsx";
import { liveLine, type LiveBot } from "@/lib/agents.live.ts";
import { personaFor } from "@/lib/bot.persona.ts";

const SAY = words(
  {
    model: "Model", status: "Status", edit: "Edit", del: "Delete", file: "File", month: "30 days", lastUsed: "Last used",
    requests: (n: number) => plural(n, "request"), est: "est.", notUsed: "Not used", notInMonth: "Not in the last 30 days",
    update: (version: string) => `Update v${version}`, revoked: "Revoked", editedByYou: "Edited by you", newDefault: "New default available", upstreamChanged: "Upstream changed", sourceRemoved: "Source removed",
    lastWorked: "Last worked", ready: "Ready, not used in 30 days",
    select: (name: string) => `Select ${name}`, mainAgent: "Main agent", hiredAs: (name: string) => `Hired as ${name}`, teamsOf: (name: string) => `Teams of ${name}`,
    team: "Team", addTeam: "Add to a team", forName: (name: string) => `for ${name}`, inMonth: "in 30 days", unusedMonth: "Not used in 30 days", peekAt: (name: string) => `Peek at ${name}`, peek: "Peek",
    presence: { idle: "Idle", working: "Working", waiting: "Needs you", offline: "Offline" },
  },
  {
    model: "Model", status: "Status", edit: "Ubah", del: "Hapus", file: "File", month: "30 hari", lastUsed: "Terakhir dipakai",
    requests: (n) => `${fmtInt(n)} permintaan`, est: "perkiraan", notUsed: "Belum dipakai", notInMonth: "Tidak dipakai dalam 30 hari terakhir",
    update: (version) => `Pembaruan v${version}`, revoked: "Dicabut", editedByYou: "Anda ubah", newDefault: "Ada bawaan baru", upstreamChanged: "Sumber berubah", sourceRemoved: "Sumber dihapus",
    lastWorked: "Terakhir bekerja", ready: "Siap, belum dipakai dalam 30 hari",
    select: (name) => `Pilih ${name}`, mainAgent: "Agent utama", hiredAs: (name) => `Direkrut sebagai ${name}`, teamsOf: (name) => `Tim ${name}`,
    team: "Tim", addTeam: "Tambah ke tim", forName: (name) => `untuk ${name}`, inMonth: "dalam 30 hari", unusedMonth: "Belum dipakai dalam 30 hari", peekAt: (name) => `Intip ${name}`, peek: "Intip",
    presence: { idle: "Menganggur", working: "Bekerja", waiting: "Menunggu Anda", offline: "Offline" },
  },
);
/** The words of the "Working / Idle" pill. */
export const presenceLabel = (presence: LiveBot["presence"]): string => SAY().presence[presence];

/** Owner badge: whose agent this is. */
export const OwnerBadge = ({ row }: { row: Parameters<typeof ownerLabel>[0] }) => <ToneBadge icon={SOURCE_ICON[sourceKey(row)]}>{ownerLabel(row)}</ToneBadge>;

const STATUS = { Active: { tone: "success", icon: CircleCheck }, Off: { tone: "neutral", icon: Ban }, Unknown: { tone: "warning", icon: CircleHelp } } as const;

/** Active, Off or Unknown, in words and with an icon. */
export function AgentStatus({ row }: { row: Parameters<typeof statusText>[0] }) {
  const s = statusText(row);
  return <ToneBadge tone={STATUS[s.word].tone} icon={STATUS[s.word].icon}>{statusLabel(s.word)}</ToneBadge>;
}

/** Name and value pairs of one agent, in plain words; shared by the compare view and the agent page. */
export function agentFacts(row: AgentRow, write: boolean): [string, ReactNode][] {
  const { word, why } = statusText(row);
  const t = SAY();
  return [
    [t.model, modelText(row)],
    ...(why ? [[t.status, `${statusLabel(word)}, ${why}.`] as [string, ReactNode]] : []),
    [t.edit, answerText(editAnswer(row, write))],
    [t.del, answerText(deleteAnswer(row, write))],
    ...(row.origin ? [[t.file, <code className="font-mono text-xs break-all">{row.origin.path}</code>] as [string, ReactNode]] : []),
    [t.month, row.usage.requests ? <>{t.requests(row.usage.requests)}, {t.est} <CostCell usd={row.usage.cost_usd} unpriced={row.usage.unpriced} /></> : t.notUsed],
    [t.lastUsed, row.usage.last_ts ? <RelativeTime iso={row.usage.last_ts} /> : t.notInMonth],
  ];
}

/** Definition list of facts. */
export function FactList({ facts }: { facts: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-[13px]">
      {facts.map(([k, v]) => <div key={k} className="contents"><dt className="text-muted-foreground">{k}</dt><dd className="min-w-0 break-words">{v}</dd></div>)}
    </dl>
  );
}

/** Badges for what changed: market update or revocation, your edits, upstream and default changes. */
export function ChangeBadges({ row, market }: { row: AgentRow; market: MenuProps["market"] }) {
  const m = market.get(row.name);
  const t = SAY();
  return (
    <>
      {m?.update && <ToneBadge tone="info" icon={ArrowUpCircle}>{t.update(String(m.latest))}</ToneBadge>}
      {m?.revoked && <ToneBadge tone="danger" icon={ShieldAlert}>{t.revoked}</ToneBadge>}
      {(m?.edited || (row.kind === "preset" && row.customized.length > 0)) && <ToneBadge icon={Pencil}>{t.editedByYou}</ToneBadge>}
      {row.default_changed && <ToneBadge tone="info" icon={Download}>{t.newDefault}</ToneBadge>}
      {row.upstream_changed && !row.upstream_gone && <ToneBadge tone="warning" icon={GitPullRequestArrow}>{t.upstreamChanged}</ToneBadge>}
      {row.upstream_gone && <ToneBadge icon={Unplug}>{t.sourceRemoved}</ToneBadge>}
    </>
  );
}

export interface AgentCardProps extends Omit<MenuProps, "here"> {
  /** Explicit divisions this agent is in, shown as chips that open the division. */
  divisions: readonly { id: string; name: string }[];
  /** Bulk selection; omitted where rows can't be selected. */
  selected?: boolean;
  onSelect?: (on: boolean) => void;
  /** Something is selected, so every card shows its box. */
  selecting?: boolean;
  /** The line from `routedText`, when routing changes this agent's model. */
  routed?: string | null;
  /** Name of the pool copy hired from this (external) agent, for the "Hired as" badge. */
  hiredAs?: string;
  /** Extra action in the footer (Hire on Available). */
  action?: ReactNode;
  /** What it is doing right now (`useLiveBots`); absent = not live. */
  live?: LiveBot;
}

const CHIP = cn("relative z-10 inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-xs outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:h-11", CHIP_FILL);
const ICON_BTN = "relative z-10 inline-flex size-8 items-center justify-center rounded-md text-muted-foreground outline-hidden hover:bg-surface-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:size-11";

/** Presence line of a card: live work first ("Working for Max on shop-web"), else Off/Unknown when it can't run, else when it last worked. */
function StateLine({ row, live }: { row: AgentRow; live?: LiveBot }) {
  const s = statusText(row);
  const line = liveLine(row.name, live);
  if (line && live) return <p className="flex min-w-0 items-center gap-2 text-[13px]"><StatusPill status={live.presence} pending={presenceLabel(live.presence)} mark={live.presence === "offline"} /><Truncate className="min-w-0 text-muted-foreground">{line}</Truncate></p>;
  if (s.word !== "Active") return <p className="flex min-w-0 items-center gap-2 text-[13px]"><AgentStatus row={row} /><Truncate className="min-w-0 text-muted-foreground">{s.why ?? ""}</Truncate></p>;
  return <p className="text-[13px] text-muted-foreground">{row.usage.last_ts ? <>{SAY().lastWorked} <RelativeTime iso={row.usage.last_ts} /></> : SAY().ready}</p>;
}

/**
 * One agent as a bot: face with its activity badge, nickname, role, tagline, what it is doing now and its division chips. Model, cost
 * and permissions live in the peek panel. The name's link covers the card; the checkbox, chips, peek, "⋯" and the action sit above it.
 */
export function AgentCard({ row, write, ops, market, compare, divisions, selected, onSelect, selecting, routed, hiredAs, action, live }: AgentCardProps) {
  const [peek, setPeek] = useState(false);
  const persona = personaFor(row.name, row.kind);
  const said = personaText(row.name, persona);
  const t = SAY();
  const off = statusText(row).word === "Off";
  const href = hashHref(`/agents/${encodeURIComponent(row.name)}`);
  const u = row.usage;
  // The state line already says an agent was not used; the footer then says nothing.
  const saidUnused = !u.last_ts && statusText(row).word === "Active" && !liveLine(row.name, live);
  const hired = sourceKey(row) === "market" || sourceKey(row) === "plugin";
  const act = live && live.presence !== "offline" ? actOfPresence(live.presence) : undefined;
  return (
    <article aria-label={persona.nickname} data-off={off ? "" : undefined} data-selected={selected ? "" : undefined} data-live={live?.presence}
      className={cn("group relative flex min-w-0 flex-col gap-3 rounded-xl bg-card p-4 transition-colors hover:bg-surface-hover/40 focus-within:ring-2 focus-within:ring-ring/60", selected && "bg-accent ring-2 ring-ring/30")}>
      <header className="relative flex items-start gap-3">
        <span className={cn("relative flex shrink-0 rounded-[26%] bg-muted p-1", off && "opacity-70 grayscale")}>
          <ActFace act={act} size={64}>
            <span className="max-sm:hidden"><AgentAvatar role={row.name} icon={row.icon} size={72} decorative /></span>
            <span className="sm:hidden"><AgentAvatar role={row.name} icon={row.icon} size={56} decorative /></span>
          </ActFace>
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h3 className={cn("flex min-w-0 flex-wrap items-baseline gap-x-2 text-lg leading-snug font-semibold break-words", onSelect ? "pr-17 max-sm:pr-23" : "pr-9 max-sm:pr-12")}>
            <a href={href} className="rounded-sm outline-hidden after:absolute after:inset-0 after:rounded-xl after:content-[''] hover:underline focus-visible:underline max-sm:inline-flex max-sm:min-h-11 max-sm:items-center">{persona.nickname}</a>
            {persona.nickname !== row.name && <code className="font-mono text-xs font-normal text-muted-foreground">{row.name}</code>}
          </h3>
          <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted-foreground">
            {row.kind === "preset" && said.title && <span>{said.title}</span>}
            <span className={cn("max-w-full truncate rounded-sm bg-foreground/[0.06] px-1 text-[11px]", hired && "bg-tone-info-bg text-tone-info-fg")}>{sourceBadge(row)}</span>
          </p>
          <p className="mt-1 line-clamp-2 text-sm break-words text-muted-foreground">{row.kind === "preset" ? said.tagline : purposeText(row)}</p>
        </div>
        <div className="absolute -top-1 -right-1 flex items-center gap-0.5">
          {onSelect && (
            <label className={cn("relative z-10 flex size-8 cursor-pointer items-center justify-center rounded-md hover:bg-surface-hover max-sm:size-11",
              !selecting && "opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100")}>
              <input type="checkbox" className="size-4" checked={!!selected} onChange={(e) => onSelect(e.target.checked)} aria-label={t.select(row.name)} />
            </label>
          )}
          <AgentMenu row={row} write={write} ops={ops} market={market} compare={compare} />
        </div>
      </header>
      <StateLine row={row} live={live} />
      <div className="flex min-w-0 flex-wrap gap-1.5 empty:hidden">
        {row.main_agent && row.kind !== "external" && <ToneBadge tone="info" icon={ROLE_ICON.main!}>{t.mainAgent}</ToneBadge>}
        <ChangeBadges row={row} market={market} />
        {hiredAs && <ToneBadge tone="info" icon={UI_ICON.check}>{t.hiredAs(hiredAs)}</ToneBadge>}
      </div>
      {inPool(row) && (divisions.length > 0 || write) && (
        <ul aria-label={t.teamsOf(persona.nickname)} className="flex min-w-0 flex-wrap gap-1.5">
          {divisions.map((d) => <li key={d.id}><a href={hashHref(`/divisions/${encodeURIComponent(d.id)}`)} className={CHIP}>{d.name}</a></li>)}
          {write && (
            <li><button type="button" className={cn(CHIP, "text-muted-foreground")} onClick={() => ops.askDivisions([row.name])}>
              <Plus aria-hidden className="size-3" />{divisions.length ? t.team : t.addTeam}<span className="sr-only"> {t.forName(row.name)}</span>
            </button></li>
          )}
        </ul>
      )}
      <footer className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-1 pt-3 text-xs text-muted-foreground">
        <span>{u.requests ? <>{t.requests(u.requests)} · {t.est} <CostCell usd={u.cost_usd} unpriced={u.unpriced} /> {t.inMonth}</> : saidUnused ? null : t.unusedMonth}</span>
        <span className="ml-auto flex items-center gap-1">
          {action && <span className="relative z-10">{action}</span>}
          <button type="button" className={ICON_BTN} aria-label={t.peekAt(persona.nickname)} title={t.peek} onClick={() => setPeek(true)}><PanelRightOpen aria-hidden className="size-4" /></button>
        </span>
      </footer>
      <AgentPeek open={peek} onClose={() => setPeek(false)} row={row} write={write} live={live} divisions={divisions} routed={routed} href={href} />
    </article>
  );
}
