import { useState } from "react";
import { CopyButton } from "@/components/agent.copy.tsx";
import { FieldHint } from "@/components/field.hint.tsx";
import type { Notify } from "@/components/remote.toasts.tsx";
import { Badge } from "@/components/ui/badge.tsx";
import { Button, buttonVariants } from "@/components/ui/button.tsx";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { couldnt } from "@/lib/error.copy.ts";
import type { NodeSummary } from "@/lib/nodes.client.ts";
import { tunnelAddress, useNameProbe, withHome } from "@/lib/remotes.address.ts";
import { retryAtText, setTunnel, tunnelBadge, type TunnelView } from "@/lib/remotes.client.ts";
import { REMOTE_HELP } from "@/lib/remotes.help.ts";
import { latencySummary, tunnelLine } from "@/lib/remotes.view.ts";

const SPARK_H = 28;

/** The last probes as bars (a miss is a red tick), with the median and misses as its accessible name. */
export function LatencySpark({ history }: { history: readonly (number | null)[] | undefined }) {
  const s = latencySummary(history);
  if (!history?.length) return null;
  const label = `Latency of the last ${history.length} probes: ${s.median === null ? "no answer" : `median ${s.median} ms`}${s.missed ? `, ${s.missed} missed` : ""}`;
  return (
    <span role="img" aria-label={label} title={label} className="flex items-end gap-px" style={{ height: SPARK_H }}>
      {history.map((v, i) => v === null
        ? <span key={i} className="w-1 rounded-sm bg-tone-danger" style={{ height: 3 }} />
        : <span key={i} className="w-1 rounded-sm bg-tone-info" style={{ height: Math.max(3, Math.round((v / (s.max || 1)) * SPARK_H)) }} />)}
    </span>
  );
}

/** A remote's dashboard tunnel: state, latency sparkline, address with Open and Copy, and On/Off. State comes from the stream. */
export function RemoteTunnelPanel({ node, tunnel, hostRunning, notify, onChanged }: { node: NodeSummary; tunnel: TunnelView | undefined; hostRunning: boolean; notify: Notify; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const remote = node.remote;
  const connected = tunnel?.state === "connected";
  const localPort = tunnel?.localPort ?? remote?.localPort ?? 0;
  const label = tunnel?.label !== undefined ? tunnel.label : remote?.localhostNames ? remote.label : null;
  const address = tunnelAddress(node.name, label, localPort, connected, useNameProbe(label, localPort, connected));
  const state = tunnel?.state ?? (remote?.tunnelOn ? "connecting" : "stopped");
  const badge = tunnelBadge({ state }, hostRunning);
  const running = state !== "stopped";
  const change = async (on: boolean) => {
    setBusy(true);
    try {
      await setTunnel(node.name, on);
      notify("success", on ? `Tunnel to ${node.name} is on` : `Tunnel to ${node.name} is off`);
      onChanged();
    } catch (e) {
      notify("danger", couldnt(on ? "start the tunnel" : "stop the tunnel", e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(false);
    }
  };
  if (!remote) {
    return (
      <div className="flex flex-wrap items-center gap-2 text-sm"><span className="text-muted-foreground">No dashboard tunnel.</span>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void change(true)}>Turn tunnel on</Button></div>
    );
  }
  const open = withHome(address.url, typeof location === "undefined" ? "" : location.port);
  const line = tunnelLine(tunnel, hostRunning);
  return (
    <section aria-label="Dashboard tunnel" className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="text-[13px] font-medium text-muted-foreground">Dashboard tunnel</h4>
        <Badge variant="outline" className={TONE_CLASSES[badge.tone].badge}>{badge.text}</Badge>
        {connected && tunnel?.latencyMs != null && <span className="text-xs tabular-nums text-muted-foreground">{tunnel.latencyMs} ms</span>}
        <LatencySpark history={tunnel?.history} />
        <FieldHint text={REMOTE_HELP.localPort} label="the local port" />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-xs text-muted-foreground">{address.host}</span>
        {connected && <>
          <a href={open} target="_blank" rel="noopener noreferrer" className={buttonVariants({ size: "sm", variant: "outline" })}>Open dashboard</a>
          <CopyButton text={address.url} label={`Copy ${address.host}`} />
        </>}
        <Button size="sm" variant="outline" disabled={busy || !hostRunning} aria-pressed={running} onClick={() => void change(!running)}>{running ? "Tunnel off" : "Tunnel on"}</Button>
      </div>
      {connected && address.note && <p className="text-xs text-muted-foreground">{address.note}</p>}
      {line && <p className="break-words text-sm text-muted-foreground">{line}{tunnel?.nextRetryAt != null && tunnel.state !== "connected" ? ` (${retryAtText(tunnel.nextRetryAt)})` : ""}</p>}
    </section>
  );
}
