import type { ReactNode } from "react";
import { BadgeCheck, Ban, Code, Compass, Download, ExternalLink, FileCheck2, KeyRound, ShieldCheck, Sparkles, Store, TriangleAlert, FileCode2, UserRound, Wrench, type LucideIcon } from "lucide-react";
import type { DetailResponse, MarketView } from "../../server/market.types.ts";
import { InstallChips, Rating, RiskBadge } from "@/components/market.card.tsx";
import { CodeFiles } from "@/components/market.code.consent.tsx";
import { MarketIcon } from "@/components/market.icon.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { fmtInt, fmtTime } from "@/lib/format.ts";
import { DETAIL_TABS, sparkPoints, toolRiskOf, toolText, type DetailTab } from "@/lib/market.view.ts";
import { SAY } from "@/lib/market.hire.words.ts";

/** Red banner for a revoked agent or version; the market's reason is shown as plain text. */
export function RevokedBanner({ reason, at, what }: { reason: string; at: string; what: string }) {
  return (
    <div role="alert" className="flex items-start gap-2 rounded-md bg-tone-danger-bg p-3 text-sm text-tone-danger-fg">
      <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
      <div className="min-w-0">
        <p className="font-semibold">{SAY().revokedTitle(what)}</p>
        <p className="break-words">{SAY().reason(reason)}</p>
        <p className="text-xs opacity-80">{fmtTime(at)}</p>
      </div>
    </div>
  );
}

/** Downloads per day as a tiny line; the numbers are in the label for screen readers. */
export function Sparkline({ daily }: { daily: { day: string; installs: number }[] }) {
  const pts = sparkPoints(daily.map((d) => d.installs), 120, 28);
  if (!pts) return null;
  return (
    <svg role="img" aria-label={SAY().sparkline(daily.length)} viewBox="0 0 120 28" width={120} height={28} className="text-foreground">
      <polyline points={pts} fill="none" stroke="currentColor" strokeWidth={1.5} />
    </svg>
  );
}

const Section = ({ title, icon: Icon, children }: { title: string; icon: LucideIcon; children: ReactNode }) => (
  <section className="flex flex-col gap-2"><h2 className="flex items-center gap-1.5 text-sm font-semibold"><Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />{title}</h2>{children}</section>
);

/** Every tool with its risk explained; an agent that names none gets every tool, which is said plainly. */
export function Permissions({ tools }: { tools: readonly string[] }) {
  if (tools.length === 0) return <p role="note" className="rounded-md bg-tone-danger-bg p-3 text-sm text-tone-danger-fg">{SAY().noTools}</p>;
  return (
    <ul aria-label={SAY().permissions} className="flex flex-col gap-1 rounded-lg bg-foreground/[0.04]">
      {tools.map(toolRiskOf).map((t) => (
        <li key={t.name} className="flex flex-wrap items-start gap-x-3 gap-y-1 p-3 text-sm">
          <code className="min-w-28 font-mono font-medium">{t.name}</code>
          <span className="min-w-0 flex-1 text-muted-foreground">{toolText(t.name)}</span>
          <ToneBadge tone={t.risk === "high" ? "danger" : "neutral"} icon={t.risk === "high" ? TriangleAlert : ShieldCheck}>{t.risk === "high" ? SAY().highRisk : SAY().lowRisk}</ToneBadge>
        </li>
      ))}
    </ul>
  );
}

/** What backs this agent: the market, its pinned key and the file hash Hire checks. */
export function TrustPanel({ detail, market }: { detail: DetailResponse; market: MarketView | undefined }) {
  const v = detail.agent.versions.find((x) => x.version === detail.agent.latestVersion) ?? detail.agent.versions[0];
  const row = (icon: ReactNode, label: string, value: ReactNode) => (
    <div className="flex flex-col gap-0.5"><dt className="flex items-center gap-1.5 text-xs text-muted-foreground">{icon}{label}</dt><dd className="min-w-0 text-sm break-words">{value}</dd></div>
  );
  return (
    <aside aria-label={SAY().trustPanel} className="flex flex-col gap-3 rounded-xl bg-card p-4">
      <h2 className="flex items-center gap-2 text-sm font-semibold"><ShieldCheck aria-hidden className="size-4 text-tone-success-fg" />{SAY().signed}</h2>
      <p className="text-xs text-muted-foreground">{SAY().signedLine}</p>
      <dl className="flex flex-col gap-2.5">
        {row(<Store aria-hidden className="size-3.5" />, SAY().market, detail.market.name)}
        {market && row(<KeyRound aria-hidden className="size-3.5" />, SAY().pinnedKey, <code className="font-mono text-xs">{market.fingerprint}</code>)}
        {v && row(<FileCheck2 aria-hidden className="size-3.5" />, SAY().shaOf(v.version), <code className="font-mono text-xs break-all">{v.sha256}</code>)}
        {row(<BadgeCheck aria-hidden className="size-3.5" />, SAY().author, `${detail.agent.author.handle}${detail.agent.author.verified ? SAY().byMarket : SAY().notVerified}`)}
        {row(<FileCheck2 aria-hidden className="size-3.5" />, SAY().license, detail.agent.license)}
      </dl>
    </aside>
  );
}

function Overview({ detail }: { detail: DetailResponse }) {
  const a = detail.agent;
  return (
    <div className="flex flex-col gap-5">
      <Section title={SAY().purpose} icon={Compass}><p className="whitespace-pre-wrap break-words text-sm">{a.summary}</p></Section>
      {a.persona && <Section title="Persona" icon={UserRound}><p className="whitespace-pre-wrap break-words text-sm text-muted-foreground">{a.persona}</p></Section>}
      <Section title="Skills" icon={Sparkles}>
        {a.tags.length > 0 ? <ul aria-label="Skills" className="flex flex-wrap gap-1.5">{a.tags.map((t) => <li key={t}><ToneBadge icon={null}>{t}</ToneBadge></li>)}</ul> : <p className="text-sm text-muted-foreground">{SAY().noSkills}</p>}
        <p className="text-xs text-muted-foreground">
          {SAY().category(a.category)}
          {a.requires.mcpServers.length > 0 && <> · {SAY().needsMcp(a.requires.mcpServers.join(", "))}</>}
          {a.requires.claudeCode && <> · Claude Code {a.requires.claudeCode}</>}
        </p>
      </Section>
      {detail.downloads && <Section title="Downloads" icon={Download}><div className="flex items-center gap-3 text-sm"><span>{SAY().total(fmtInt(detail.downloads.total))}</span><Sparkline daily={detail.downloads.daily} /></div></Section>}
      <p className="text-xs text-muted-foreground">{SAY().created(fmtTime(a.createdAt))} · {SAY().updatedAt(fmtTime(a.updatedAt))}{a.homepage && /^https?:\/\//i.test(a.homepage) && <> · <a className="inline-flex items-center gap-1 underline" href={a.homepage} target="_blank" rel="noreferrer noopener">Homepage<ExternalLink aria-hidden className="size-3" /></a></>}</p>
    </div>
  );
}

const Versions = ({ detail }: { detail: DetailResponse }) => (
  <ol aria-label="Versions" className="flex flex-col gap-2 text-sm">
    {detail.agent.versions.map((v) => (
      <li key={v.version} className="rounded-lg bg-foreground/[0.04] p-3">
        <p className="flex flex-wrap items-center gap-2"><span className="font-semibold">v{v.version}</span><span className="text-muted-foreground">{fmtTime(v.createdAt)}</span>
          {v.version === detail.agent.latestVersion && <ToneBadge tone="info" icon={null}>{SAY().latest}</ToneBadge>}
          {v.yanked && <><ToneBadge tone="danger" icon={Ban}>{SAY().withdrawn}</ToneBadge><span className="text-tone-danger-fg">{v.yanked.reason}</span></>}</p>
        <p className="mt-1 whitespace-pre-wrap break-words text-muted-foreground">{v.changelog || SAY().noChangelog}</p>
      </li>
    ))}
  </ol>
);

const Reviews = ({ detail }: { detail: DetailResponse }) => !detail.reviews || detail.reviews.items.length === 0
  ? <p className="text-sm text-muted-foreground">{SAY().noReviews}</p>
  : (
      <ul aria-label="Reviews" className="flex flex-col gap-2 text-sm">{detail.reviews.items.map((r) => (
        <li key={r.id} className="rounded-lg bg-foreground/[0.04] p-3">
          <p className="flex flex-wrap items-center gap-2"><span className="font-medium">{r.handle}</span><span aria-label={SAY().outOf(r.rating)}>{"★".repeat(Math.round(r.rating))}<span className="text-muted-foreground">{"★".repeat(5 - Math.round(r.rating))}</span></span><span className="text-xs text-muted-foreground">{fmtTime(r.createdAt)}{r.version && ` · v${r.version}`}</span></p>
          <p className="mt-1 whitespace-pre-wrap break-words">{r.body}</p>
        </li>
      ))}</ul>
    );

interface Props { detail: DetailResponse; actions: ReactNode; tab: DetailTab; tabHref: (t: DetailTab) => string; market?: MarketView }

/** One agent of a market: header with the primary action, tabs (Overview, Permissions, Versions, Reviews) and the trust panel. */
export function MarketDetail({ detail, actions, tab, tabHref, market }: Props) {
  const a = detail.agent;
  const codeFiles = (a.versions.find((v) => v.version === a.latestVersion) ?? a.versions[0])?.files ?? a.files;
  const count = (t: DetailTab) => (t === "permissions" ? a.tools.length || null : t === "versions" ? a.versions.length : t === "reviews" ? detail.reviews?.items.length ?? null : null);
  return (
    <article className="flex flex-col gap-5">
      <header className="flex flex-wrap items-start gap-4">
        <MarketIcon id={a.id} icon={a.icon} market={detail.market.name} size={88} />
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <h1 className="text-2xl font-semibold tracking-[-0.01em]">{a.title}</h1>
          <p className="flex flex-wrap items-center gap-x-1.5 text-sm text-muted-foreground">
            <span>{a.author.handle}</span>{a.author.verified && <BadgeCheck aria-label={SAY().verified} className="size-4 text-tone-info-fg" />}
            <span aria-hidden>·</span><span>v{a.latestVersion}</span><span aria-hidden>·</span><span>{detail.market.name}</span>
          </p>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
            <Rating rating={a.rating} />
            <span className="inline-flex items-center gap-1"><Download aria-hidden className="size-3.5" />{SAY().downloads(fmtInt(a.downloads))}</span>
          </div>
          <div className="flex flex-wrap gap-1"><RiskBadge tools={a.tools} />{codeFiles?.length ? <ToneBadge tone="danger" icon={FileCode2}>Code</ToneBadge> : null}<InstallChips installed={detail.installed} /></div>
        </div>
        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">{actions}</div>
      </header>
      {detail.stale && <p role="status" className="text-sm text-tone-warning-fg">{SAY().stale}</p>}
      {detail.revoked.map((r) => <RevokedBanner key={r.version ?? "all"} reason={r.reason} at={r.at} what={r.version ? SAY().version(r.version) : SAY().thisAgent} />)}
      {detail.warnings.length > 0 && <ul className="text-xs text-muted-foreground">{detail.warnings.map((w) => <li key={w}>{w}</li>)}</ul>}
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="flex min-w-0 flex-col gap-4">
          <nav aria-label={SAY().agentSections} className="-mx-4 flex overflow-x-auto border-b px-4 sm:mx-0 sm:px-0">
            {DETAIL_TABS.map((t) => (
              <a key={t.id} href={tabHref(t.id)} aria-current={t.id === tab ? "page" : undefined}
                className={`flex min-h-11 shrink-0 items-center gap-1.5 border-b-2 px-3 text-sm outline-hidden focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring ${t.id === tab ? "border-foreground font-medium text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"}`}>
                {t.label}{count(t.id) !== null && <span className="rounded-full bg-muted px-1.5 text-xs tabular-nums">{count(t.id)}</span>}
              </a>
            ))}
          </nav>
          {tab === "overview" && <><Overview detail={detail} />{codeFiles?.length ? <Section title="Code" icon={Code}><CodeFiles code={{ files: codeFiles, totalBytes: codeFiles.reduce((n, f) => n + f.size, 0) }} /></Section> : null}</>}
          {tab === "permissions" && <Section title={SAY().tools} icon={Wrench}><Permissions tools={a.tools} /></Section>}
          {tab === "versions" && <Versions detail={detail} />}
          {tab === "reviews" && <Reviews detail={detail} />}
        </div>
        <TrustPanel detail={detail} market={market} />
      </div>
    </article>
  );
}
