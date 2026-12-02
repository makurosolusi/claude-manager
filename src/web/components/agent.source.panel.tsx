import type { ReactNode } from "react";
import { ExternalLink, Flame, Power, Trash2 } from "lucide-react";
import type { AgentDetail } from "../../server/agents.types.ts";
import { FactList } from "@/components/agent.card.tsx";
import { CopyButton } from "@/components/agent.copy.tsx";
import type { AgentOps } from "@/components/agent.ops.tsx";
import { Panel } from "@/components/panel.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button, buttonVariants } from "@/components/ui/button.tsx";
import { removeKind, sourceBadge, sourceKey, type MarketByName } from "@/lib/agents.facets.ts";
import { ownerLink } from "@/lib/agents.owner.ts";
import { cn } from "@/lib/cn.ts";
import { hashHref } from "@/lib/hash.route.ts";

/** Upstream state of a hired copy in words. */
function upstreamText(a: AgentDetail, market: MarketByName): ReactNode {
  const m = market.get(a.name);
  if (m?.revoked) return <ToneBadge tone="danger">Revoked by the market: {m.revoked.reason}</ToneBadge>;
  if (m) return m.update ? <ToneBadge tone="info">v{m.latest} is available</ToneBadge> : "Up to date";
  if (a.upstream_gone) return "Source removed. Your copy keeps working.";
  return a.upstream_changed ? <ToneBadge tone="warning">Changed since you hired it</ToneBadge> : "Same as when you hired it";
}

interface SourceProps { agent: AgentDetail; market: MarketByName }

/** Where the agent comes from: preset, yours, market (version, sha256, upstream status) or a plugin/file, with the actions that fit. */
export function SourcePanel({ agent: a, market }: SourceProps) {
  const h = a.hired_from;
  const m = market.get(a.name);
  const owner = ownerLink(a);
  const facts: [string, ReactNode][] = [["Source", sourceBadge(a)]];
  if (h) {
    facts.push(
      [h.source === "market" ? "Market agent" : h.source === "plugin" ? "Plugin agent" : "File", <code className="font-mono text-xs break-all">{h.ref}</code>],
      ...(h.version ? [["Version", `v${h.version}`] as [string, ReactNode]] : []),
      ...(h.sha256 ? [["sha256", <span className="flex items-center gap-1"><code className="font-mono text-xs break-all">{h.sha256}</code><CopyButton text={h.sha256} label="Copy sha256" /></span>] as [string, ReactNode]] : []),
      ["Hired", <RelativeTime iso={h.hired_at} />],
      ["Upstream", upstreamText(a, market)],
      ...(m?.edited ? [["Your edits", "Changed after hiring; an update asks Keep mine or Take update."] as [string, ReactNode]] : []),
    );
  } else if (sourceKey(a) === "preset") facts.push(["Ships with", "the claude-manager install. Your edits are kept over updates; reset any field to its default in the editor."]);
  else if (a.kind === "custom") facts.push(["Made by", "you, in claude-manager"]);
  const action = m ? <a href={hashHref("/market", { agent: m.id })} className={cn(buttonVariants({ variant: m.update ? "default" : "outline", size: "sm" }))}><ExternalLink aria-hidden />{m.update ? `Update to v${m.latest}` : "View in market"}</a>
    : owner ? <a href={owner.href} className={buttonVariants({ variant: "outline", size: "sm" })}><ExternalLink aria-hidden />{owner.label}</a> : undefined;
  return (
    <Panel title="Source" action={action}>
      <FactList facts={facts} />
    </Panel>
  );
}

/** Remove or fire (typed confirm for hired agents), or turn a preset off; built-ins and plugin agents can't be removed here. */
export function DangerPanel({ agent: a, write, ops }: { agent: AgentDetail; write: boolean; ops: AgentOps }) {
  const kind = removeKind(a);
  const body = !write ? "The dashboard is read-only." : kind === "fire"
    ? "Fire this market agent: it leaves your team and every division roster, and its file is deleted. You'll type its name to confirm."
    : kind === "delete" ? `Remove this agent: it leaves your team and every division roster, and its file is deleted.${a.hired_from ? " You'll type its name to confirm." : ""}`
    : a.kind === "preset" ? "Presets are part of claude-manager; they can't be removed. Turn it off to stop managers handing it work."
    : "This agent belongs to someone else (Claude Code, a plugin or a project), so it can't be removed here.";
  return (
    <Panel title="Danger zone" className="border-tone-danger-border">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <p className="min-w-0 flex-1 text-sm text-muted-foreground">{body}</p>
        {write && kind && <Button variant="outline" className="border-tone-danger-border text-tone-danger-fg" onClick={() => ops.askRemove([a])}>{kind === "fire" ? <Flame aria-hidden /> : <Trash2 aria-hidden />}{kind === "fire" ? "Fire agent…" : "Remove agent…"}</Button>}
        {write && a.kind === "preset" && <Button variant="outline" onClick={() => ops.setEnabled([a], a.status !== "enabled")}><Power aria-hidden />{a.status === "enabled" ? "Disable" : "Enable"}</Button>}
      </div>
    </Panel>
  );
}
