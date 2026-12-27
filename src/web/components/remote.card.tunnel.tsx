import { useState } from "react";
import { CopyButton } from "@/components/agent.copy.tsx";
import { FieldHint } from "@/components/field.hint.tsx";
import { linkIcon } from "@/components/remote.marks.ts";
import type { Notify } from "@/components/remote.toasts.tsx";
import { Badge } from "@/components/ui/badge.tsx";
import { Button, buttonVariants } from "@/components/ui/button.tsx";
import { notChecked } from "@/components/workspace.team.tsx";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { COULDNT } from "@/lib/error.copy.ts";
import type { NodeSummary } from "@/lib/nodes.client.ts";
import { tunnelAddress, useNameProbe, withHome } from "@/lib/remotes.address.ts";
import { retryAtText, setTunnel, tunnelBadge, type TunnelView } from "@/lib/remotes.client.ts";
import { latencySummary, tunnelLine } from "@/lib/remotes.view.ts";
import { REMOTES_SAY } from "@/lib/remotes.words.ts";

const SPARK_H = 28;

/** The last probes as bars (a miss is a red tick), with the median and misses as its accessible name. */
export function LatencySpark({ history }: { history: readonly (number | null)[] | undefined }) {
  const s = latencySummary(history);
  if (!history?.length) return null;
  const label = REMOTES_SAY().latency(history.length, s.median, s.missed);
  return (
    <span role="img" aria-label={label} title={label} className="flex items-end gap-px" style={{ height: SPARK_H }}>
      {history.map((v, i) => v === null
        ? <span key={i} className="w-1 rounded-sm bg-tone-danger" style={{ height: 3 }} />
        : <span key={i} className="w-1 rounded-sm bg-tone-info" style={{ height: Math.max(3, Math.round((v / (s.max || 1)) * SPARK_H)) }} />)}
    </span>
  );
}

/** A remote's dashboard tunnel: state, latency sparkline, address with Open and Copy, and On/Off. State comes from the stream. */
export function RemoteTunnelPanel({ node, stale, tunnel, hostRunning, notify, onChanged }: { node: NodeSummary; stale?: boolean; tunnel: TunnelView | undefined; hostRunning: boolean; notify: Notify; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const remote = node.remote;
  const connected = tunnel?.state === "connected";
  const localPort = tunnel?.localPort ?? remote?.localPort ?? 0;
  const label = tunnel?.label !== undefined ? tunnel.label : remote?.localhostNames ? remote.label : null;
  const address = tunnelAddress(node.name, label, localPort, connected, useNameProbe(label, localPort, connected));
  const state = tunnel?.state ?? (remote?.tunnelOn ? "connecting" : "stopped");
  const badge = stale && !tunnel ? { tone: "neutral" as const, text: notChecked() } : tunnelBadge({ state }, hostRunning);
  const LinkIcon = linkIcon(stale && !tunnel ? "unchecked" : state, hostRunning);
  const running = state !== "stopped";
  const t = REMOTES_SAY();
  const change = async (on: boolean) => {
    setBusy(true);
    try {
      await setTunnel(node.name, on);
      notify("success", on ? t.tunnelOnDone(node.name) : t.tunnelOffDone(node.name));
      onChanged();
    } catch (e) {
      notify("danger", COULDNT()(on ? t.startWhat : t.stopWhat, e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(false);
    }
  };
  if (!remote) {
    return (
      <div className="flex flex-wrap items-center gap-2 text-sm"><span className="text-muted-foreground">{t.noTunnel}</span>
        <Button size="sm" variant="outline" disabled={busy || stale} onClick={() => void change(true)}>{t.turnOn}</Button></div>
    );
  }
  const open = withHome(address.url, typeof location === "undefined" ? "" : location.port);
  const line = tunnelLine(tunnel, hostRunning);
  return (
    <section aria-label={t.dashboardTunnel} className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="text-[13px] font-medium text-muted-foreground">{t.dashboardTunnel}</h4>
        <Badge variant="outline" className={TONE_CLASSES[badge.tone].badge}><LinkIcon aria-hidden />{badge.text}</Badge>
        {connected && tunnel?.latencyMs != null && <span className="text-xs tabular-nums text-muted-foreground">{tunnel.latencyMs} ms</span>}
        <LatencySpark history={tunnel?.history} />
        <FieldHint text={t.help.localPort} label={t.theLocalPort} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-xs text-muted-foreground">{address.host}</span>
        {connected && <>
          <a href={open} target="_blank" rel="noopener noreferrer" className={buttonVariants({ size: "sm", variant: "outline" })}>{t.openDashboard}</a>
          <CopyButton text={address.url} label={t.copy(address.host)} />
        </>}
        <Button size="sm" variant="outline" disabled={busy || stale || !hostRunning} aria-pressed={running} onClick={() => void change(!running)}>{running ? t.tunnelOff : t.tunnelOn}</Button>
      </div>
      {connected && address.note && <p className="text-xs text-muted-foreground">{address.note}</p>}
      {line && <p className="break-words text-sm text-muted-foreground">{line}{tunnel?.nextRetryAt != null && tunnel.state !== "connected" ? ` (${retryAtText(tunnel.nextRetryAt)})` : ""}</p>}
    </section>
  );
}
