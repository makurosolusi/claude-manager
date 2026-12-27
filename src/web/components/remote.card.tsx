import { Cable, Server, ServerOff, TriangleAlert } from "lucide-react";
import { CollapsibleCard } from "@/components/collapsible.card.tsx";
import { RemoteDetail } from "@/components/remote.card.detail.tsx";
import { linkIcon } from "@/components/remote.marks.ts";
import type { Notify } from "@/components/remote.toasts.tsx";
import { Badge } from "@/components/ui/badge.tsx";
import { notChecked } from "@/components/workspace.team.tsx";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { seenText, type NodeSummary } from "@/lib/nodes.client.ts";
import type { ForwardView, TunnelView } from "@/lib/remotes.client.ts";
import { tunnelBadge } from "@/lib/remotes.client.ts";
import { driftText, healthOf } from "@/lib/remotes.view.ts";
import { REMOTES_SAY } from "@/lib/remotes.words.ts";
import { useNow } from "@/lib/now.ts";

/** One remote: a compact row (health dot, name, version with a drift warning, last seen, tunnel, forwards, unread) that opens to the details. Collapsed by default; the choice is remembered per remote. */
export function RemoteCard(p: { node: NodeSummary; /** From an earlier visit, not read again yet: nothing is said to be up, and nothing can be changed. */ stale?: boolean; tunnel: TunnelView | undefined; hostRunning: boolean; forwards: ForwardView[] | null; notify: Notify; onChanged: () => void }) {
  const { node, tunnel } = p;
  const now = useNow();
  const t = REMOTES_SAY();
  const unchecked = { tone: "neutral" as const, label: notChecked(), text: notChecked() };
  const health = p.stale ? unchecked : healthOf(node, tunnel);
  const HealthIcon = !node.online ? ServerOff : health.tone === "success" ? Server : TriangleAlert;
  const drift = driftText(node.drift);
  const badge = !node.remote ? null : p.stale && !tunnel ? unchecked : tunnelBadge({ state: tunnel?.state ?? (node.remote.tunnelOn ? "connecting" : "stopped") }, p.hostRunning);
  const LinkIcon = linkIcon(p.stale && !tunnel ? "unchecked" : (tunnel?.state ?? (node.remote?.tunnelOn ? "connecting" : "stopped")), p.hostRunning);
  const count = p.forwards ? p.forwards.length : (node.forwards ?? 0);
  const summary = (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <span className="flex min-w-0 items-center gap-2">
        {p.stale ? <span role="img" aria-label={health.label} title={health.label} className={`size-2.5 flex-none rounded-full ${TONE_CLASSES[health.tone].dot}`} />
          : <span role="img" aria-label={health.label} title={health.label} className={`inline-flex flex-none ${TONE_CLASSES[health.tone].text}`}><HealthIcon aria-hidden className="size-3.5" /></span>}
        <span className="truncate font-medium">{node.name}</span>
        {node.version && <span className="flex-none text-xs tabular-nums text-muted-foreground">v{node.version}</span>}
        {drift && <span role="img" aria-label={drift} title={drift} className="flex-none text-tone-warning-fg"><TriangleAlert aria-hidden className="size-3.5" /></span>}
      </span>
      <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground sm:ml-auto">
        <span title={t.lastSeen}>{seenText(node.lastSeenAt, now)}</span>
        {badge && <Badge variant="outline" className={TONE_CLASSES[badge.tone].badge}><LinkIcon aria-hidden />{t.tunnelBadge(badge.text)}</Badge>}
        {count > 0 && <span className="inline-flex items-center gap-1"><Cable aria-hidden className="size-3.5" />{t.forwards(count)}</span>}
        {node.unacked > 0 && <Badge variant="outline" className={TONE_CLASSES[node.blockers > 0 ? "danger" : "info"].badge}>{t.unread(node.unacked)}</Badge>}
      </span>
    </span>
  );
  return (
    <li>
      <CollapsibleCard id={`remote.${node.name}`} summary={summary}>
        <RemoteDetail node={node} stale={p.stale} tunnel={tunnel} hostRunning={p.hostRunning} forwards={p.forwards} now={now} notify={p.notify} onChanged={p.onChanged} />
      </CollapsibleCard>
    </li>
  );
}
