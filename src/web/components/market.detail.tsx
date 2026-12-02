import type { ReactNode } from "react";
import { TriangleAlert } from "lucide-react";
import type { DetailResponse } from "../../server/market.types.ts";
import { InstallChips, Rating } from "@/components/market.card.tsx";
import { MarketIcon } from "@/components/market.icon.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { fmtInt, fmtTime } from "@/lib/format.ts";
import { sparkPoints, toolRiskOf } from "@/lib/market.view.ts";

/** Red banner for a revoked agent or version; the market's reason is shown as plain text. */
export function RevokedBanner({ reason, at, what }: { reason: string; at: string; what: string }) {
  return (
    <div role="alert" className="flex items-start gap-2 rounded-md border border-tone-danger-border bg-tone-danger-bg p-3 text-sm text-tone-danger-fg">
      <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
      <div className="min-w-0">
        <p className="font-semibold">{what} was revoked by the market</p>
        <p className="break-words">Reason: {reason || "none given"}</p>
        <p className="text-xs opacity-80">{fmtTime(at)}</p>
      </div>
    </div>
  );
}

export function ToolBadges({ tools }: { tools: readonly string[] }) {
  if (tools.length === 0) return <p className="text-sm text-muted-foreground">Names no tools: Claude Code gives it every tool.</p>;
  return <ul aria-label="Tools" className="flex flex-wrap gap-1.5">{tools.map(toolRiskOf).map((t) => <li key={t.name}><ToneBadge tone={t.risk === "high" ? "danger" : "neutral"}>{t.name}</ToneBadge></li>)}</ul>;
}

/** Downloads per day as a tiny line; the numbers are in the label for screen readers. */
export function Sparkline({ daily }: { daily: { day: string; installs: number }[] }) {
  const pts = sparkPoints(daily.map((d) => d.installs), 120, 28);
  if (!pts) return null;
  return (
    <svg role="img" aria-label={`Installs per day, last ${daily.length} days`} viewBox="0 0 120 28" width={120} height={28} className="text-foreground">
      <polyline points={pts} fill="none" stroke="currentColor" strokeWidth={1.5} />
    </svg>
  );
}

const Section = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="flex flex-col gap-2"><h2 className="text-sm font-semibold">{title}</h2>{children}</section>
);

/** One agent of a market: purpose, tools, versions, reviews. `actions` carries Hire / Update / Fire. */
export function MarketDetail({ detail, actions }: { detail: DetailResponse; actions: ReactNode }) {
  const a = detail.agent;
  return (
    <article className="flex flex-col gap-5">
      <header className="flex flex-wrap items-start gap-4">
        <MarketIcon id={a.id} icon={a.icon} market={detail.market.name} size={96} />
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <h1 className="text-xl font-semibold">{a.title}</h1>
          <p className="text-sm text-muted-foreground">by {a.author.handle}{a.author.verified ? " (verified author)" : ""} · {detail.market.name} · v{a.latestVersion} · {a.license}</p>
          <InstallChips installed={detail.installed} />
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm"><span>{fmtInt(a.downloads)} downloads</span><Rating rating={a.rating} /></div>
        </div>
        <div className="flex flex-wrap items-center gap-2">{actions}</div>
      </header>
      {detail.stale && <p role="status" className="text-sm text-tone-warning-fg">The market did not answer; this is the last copy we have.</p>}
      {detail.revoked.map((r) => <RevokedBanner key={r.version ?? "all"} reason={r.reason} at={r.at} what={r.version ? `Version ${r.version}` : "This agent"} />)}
      {detail.warnings.length > 0 && <ul className="text-xs text-muted-foreground">{detail.warnings.map((w) => <li key={w}>{w}</li>)}</ul>}
      <Section title="Purpose"><p className="whitespace-pre-wrap break-words text-sm">{a.summary}</p></Section>
      {a.persona && <Section title="Persona"><p className="whitespace-pre-wrap break-words text-sm text-muted-foreground">{a.persona}</p></Section>}
      <Section title="Tools it gets"><ToolBadges tools={a.tools} /></Section>
      <Section title="Skills and needs">
        <p className="text-sm text-muted-foreground">
          Category {a.category}{a.tags.length > 0 && <> · tags {a.tags.join(", ")}</>}
          {a.requires.mcpServers.length > 0 && <> · MCP servers {a.requires.mcpServers.join(", ")}</>}
          {a.requires.claudeCode && <> · Claude Code {a.requires.claudeCode}</>}
        </p>
      </Section>
      {detail.downloads && (
        <Section title="Downloads">
          <div className="flex items-center gap-3 text-sm"><span>{fmtInt(detail.downloads.total)} total</span><Sparkline daily={detail.downloads.daily} /></div>
        </Section>
      )}
      <Section title="Versions">
        <ul className="flex flex-col gap-1.5 text-sm">
          {a.versions.map((v) => (
            <li key={v.version} className="rounded-md border p-2">
              <span className="font-medium">v{v.version}</span> <span className="text-muted-foreground">{fmtTime(v.createdAt)}</span>
              {v.yanked && <> <ToneBadge tone="danger">Withdrawn</ToneBadge> <span className="text-tone-danger-fg">{v.yanked.reason}</span></>}
              {v.changelog && <p className="mt-1 whitespace-pre-wrap break-words text-muted-foreground">{v.changelog}</p>}
            </li>
          ))}
        </ul>
      </Section>
      <Section title="Reviews">
        {!detail.reviews || detail.reviews.items.length === 0
          ? <p className="text-sm text-muted-foreground">No reviews yet.</p>
          : <ul className="flex flex-col gap-2 text-sm">{detail.reviews.items.map((r) => (
              <li key={r.id} className="rounded-md border p-2"><span className="font-medium">{r.handle}</span> · {r.rating}/5 <span className="text-muted-foreground">{fmtTime(r.createdAt)}</span><p className="mt-1 whitespace-pre-wrap break-words">{r.body}</p></li>
            ))}</ul>}
      </Section>
      <p className="text-xs text-muted-foreground">Created {fmtTime(a.createdAt)} · updated {fmtTime(a.updatedAt)}{a.homepage && /^https?:\/\//i.test(a.homepage) && <> · <a className="underline" href={a.homepage} target="_blank" rel="noreferrer noopener">Homepage</a></>}</p>
    </article>
  );
}
