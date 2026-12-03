import { ArrowLeft, BadgeCheck, CircleCheck, Layers, UserPlus } from "lucide-react";
import type { PackDetailView, PackMemberDetail } from "../../server/market.types.ts";
import { Err } from "@/components/market.browse.tsx";
import { RiskBadge } from "@/components/market.card.tsx";
import { MarketIcon } from "@/components/market.icon.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useApi } from "@/lib/api.client.ts";
import { hashHref, withParams } from "@/lib/hash.route.ts";
import { MARKET_PATH } from "@/lib/market.view.ts";
import { packApiPath } from "@/lib/market.packs.ts";

/** One roster entry: icon, title, author, pinned version, tools with risk, and whether the pool already has it. */
export function PackMember({ m, market }: { m: PackMemberDetail; market: string }) {
  return (
    <li className="flex flex-wrap items-start gap-3 p-3">
      <MarketIcon id={m.id} icon={m.icon} market={market} size={40} />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="flex flex-wrap items-center gap-x-2 text-sm">
          <a href={hashHref(MARKET_PATH, { market, agent: m.id })} className="font-medium underline-offset-2 hover:underline">{m.title}</a>
          <span className="text-xs text-muted-foreground">{m.author} · v{m.version}</span>
        </p>
        <div className="flex flex-wrap gap-1">
          <RiskBadge tools={m.tools} />
          {m.installed
            ? <ToneBadge tone="success" icon={CircleCheck}>Installed as {m.installed.name} v{m.installed.version}: will be reused</ToneBadge>
            : <ToneBadge icon={UserPlus}>Will be hired{m.localName ? ` as ${m.localName}` : ""}</ToneBadge>}
          {m.status !== "ok" && <ToneBadge tone="warning">{m.status === "archived" ? "Archived" : "Withdrawn"}</ToneBadge>}
        </div>
      </div>
    </li>
  );
}

interface Props { market: string; id: string; params: URLSearchParams; dataVersion: number; write: boolean; onHire: (id: string, name: string) => void }

/** A pack's page: purpose, the rules the division will get (plain text), every member, and Hire. */
export function PackDetail({ market, id, params, dataVersion, write, onHire }: Props) {
  const { data, error, loading } = useApi<PackDetailView>(packApiPath(id), { market }, dataVersion);
  return (
    <div className="flex flex-col gap-4">
      <a href={withParams({ path: MARKET_PATH, params }, { pack: undefined })} className="inline-flex min-h-11 items-center gap-1 self-start text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft aria-hidden className="size-4" />Back to divisions
      </a>
      {loading && !data && <p role="status" className="text-sm text-muted-foreground">Loading…</p>}
      {error && !data && <Err what="this division" error={error} />}
      {data && <PackBody data={data} market={market} write={write} onHire={onHire} />}
    </div>
  );
}

export function PackBody({ data, market, write, onHire }: { data: PackDetailView; market: string; write: boolean; onHire: Props["onHire"] }) {
  const p = data.pack;
  return (
    <div className="flex flex-col gap-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <span aria-hidden className="flex size-13 shrink-0 items-center justify-center rounded-xl bg-muted text-muted-foreground"><Layers className="size-6" /></span>
          <div className="min-w-0">
            <h2 className="text-xl font-semibold break-words">{p.name}</h2>
            <p className="flex items-center gap-1 text-sm text-muted-foreground">{p.author.handle}{p.author.verified && <BadgeCheck aria-label="verified author" className="size-4 text-tone-info-fg" />} · v{p.latestVersion} · {p.members} agent{p.members === 1 ? "" : "s"}</p>
          </div>
        </div>
        {write && <Button className="max-sm:min-h-11" onClick={() => onHire(p.id, p.name)}><UserPlus aria-hidden />Hire division</Button>}
      </header>
      <p className="text-sm break-words whitespace-pre-wrap">{p.purpose}</p>
      {data.divisions.length > 0 && (
        <p role="status" className="text-sm text-muted-foreground">
          Already in your team as {data.divisions.map((d, i) => <span key={d.id}>{i > 0 && ", "}<a className="underline" href={`#/divisions/${encodeURIComponent(d.id)}`}>{d.id}</a> (v{d.version})</span>)}.
        </p>
      )}
      <section className="flex flex-col gap-2" aria-labelledby="pack-rules">
        <h3 id="pack-rules" className="text-sm font-semibold">Division rules</h3>
        <pre tabIndex={0} aria-label="Division rules text" className="max-h-72 overflow-auto rounded-md border bg-muted/30 p-3 font-sans text-sm break-words whitespace-pre-wrap">{p.rules || "No rules written."}</pre>
      </section>
      <section className="flex flex-col gap-2" aria-labelledby="pack-members">
        <h3 id="pack-members" className="text-sm font-semibold">Agents ({data.members.length})</h3>
        <ul aria-label="Agents" className="flex flex-col divide-y rounded-lg border">{data.members.map((m) => <PackMember key={m.id} m={m} market={market} />)}</ul>
      </section>
    </div>
  );
}
