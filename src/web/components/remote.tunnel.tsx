import { useState } from "react";
import { Badge } from "@/components/ui/badge.tsx";
import { Button, buttonVariants } from "@/components/ui/button.tsx";
import { FieldHint } from "@/components/field.hint.tsx";
import { REMOTE_HELP } from "@/lib/remotes.help.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { couldnt } from "@/lib/error.copy.ts";
import type { NodeSummary } from "@/lib/nodes.client.ts";
import { tunnelAddress, useNameProbe } from "@/lib/remotes.address.ts";
import { retryAtText, setTunnel, tunnelBadge, type TunnelView } from "@/lib/remotes.client.ts";

/** A node's managed dashboard tunnel: state, latency, local port, Start/Stop, "Add tunnel" when it has none, and the link to its dashboard. State comes from the stream; no timers. */
export function RemoteTunnel({ node, tunnel, hostRunning = true, onChanged }: { node: NodeSummary; tunnel: TunnelView | undefined; /** False while the background service is off: no tunnel runs then. */ hostRunning?: boolean; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const remote = node.remote;
  const connected = tunnel?.state === "connected";
  const localPort = tunnel?.localPort ?? remote?.localPort ?? 0;
  // The stream says when the host registered a label on connect; before its first push the stored row decides.
  const label = tunnel?.label !== undefined ? tunnel.label : remote?.localhostNames ? remote.label : null;
  const address = tunnelAddress(node.name, label, localPort, connected, useNameProbe(label, localPort, connected));
  const change = async (on: boolean) => {
    setBusy(true);
    setProblem(null);
    try {
      await setTunnel(node.name, on);
      onChanged();
    } catch (e) {
      setProblem(couldnt(on ? "start the tunnel" : "stop the tunnel", e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(false);
    }
  };

  if (!remote) {
    return (
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-muted-foreground">No dashboard tunnel.</span>
        <Button size="sm" variant="outline" className="max-sm:min-h-11" disabled={busy} onClick={() => void change(true)}>Add tunnel</Button>
        {problem && <p role="alert" className="w-full text-sm text-tone-danger-fg">{problem}</p>}
      </div>
    );
  }
  const full = tunnel;
  // Before the stream has said anything, the stored row decides the badge.
  const state = full?.state ?? (remote.tunnelOn ? "connecting" : "stopped");
  const badge = tunnelBadge({ state }, hostRunning);
  const running = state !== "stopped";
  return (
    <div className="flex flex-col gap-1 border-t pt-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[13px] font-medium text-muted-foreground">Dashboard tunnel</span>
        <Badge variant="outline" className={TONE_CLASSES[badge.tone].badge}>{badge.text}</Badge>
        {full?.state === "connected" && full.latencyMs != null && <span className="text-xs tabular-nums text-muted-foreground">{full.latencyMs} ms</span>}
        <span className="font-mono text-xs text-muted-foreground">{address.host}</span>
        <FieldHint text={REMOTE_HELP.localPort} label="the local port" />
        <span className="ml-auto flex flex-wrap gap-2">
          {connected && <a href={address.url} target="_blank" rel="noopener noreferrer" className={`${buttonVariants({ size: "sm", variant: "outline" })} max-sm:min-h-11`}>Open dashboard</a>}
          <Button size="sm" variant="outline" className="max-sm:min-h-11" disabled={busy} onClick={() => void change(!running)}>{running ? "Stop" : "Start"}</Button>
        </span>
      </div>
      {connected && address.note && <p className="text-xs text-muted-foreground">{address.note}</p>}
      {full && (full.state === "reconnecting" || full.state === "down") && (
        <p className="break-words text-sm text-muted-foreground">{full.reason ?? "The tunnel is not up."}{full.nextRetryAt != null ? ` (${retryAtText(full.nextRetryAt)})` : ""}</p>
      )}
      {problem && <p role="alert" className="text-sm text-tone-danger-fg">{problem}</p>}
    </div>
  );
}
