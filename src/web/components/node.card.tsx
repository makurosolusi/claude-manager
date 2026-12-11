import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { NodeReportsList } from "@/components/node.reports.tsx";
import { RemoteTunnel } from "@/components/remote.tunnel.tsx";
import { FieldHint } from "@/components/field.hint.tsx";
import { REMOTE_HELP } from "@/lib/remotes.help.ts";
import { couldnt } from "@/lib/error.copy.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import type { TunnelView } from "@/lib/remotes.client.ts";
import { diskText, fetchNodeStatus, seenText, setAttended, signInView, statusOf, type NodeLive, type NodeSummary } from "@/lib/nodes.client.ts";

/** One node: state, version, sign-in, disk, last seen, the Attended toggle, Remove and its reports. Live status is fetched on mount and again on Refresh and after this node's own attended toggle (acks and adds never re-ask over ssh); no timers. */
export function NodeCard({ node, tunnel, hostRunning, tick, liveTick, onChanged, onRemove, onEdit }: { node: NodeSummary; /** Live tunnel state from the stream; undefined until it has said something. */ tunnel?: TunnelView; hostRunning?: boolean; tick: number; /** Bumped by Refresh only: the one reason, besides this card's own toggle, to ask the node over ssh again. */ liveTick: number; onChanged: () => void; onRemove: (n: NodeSummary) => void; onEdit: (n: NodeSummary) => void }) {
  const [live, setLive] = useState<NodeLive | null>(null);
  const [busy, setBusy] = useState(false);
  const [toggled, setToggled] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    fetchNodeStatus(node.name).then((l) => alive && setLive(l), (e: unknown) => alive && setProblem(couldnt("read the node's live status", e instanceof Error ? e.message : String(e))));
    return () => { alive = false; };
  }, [node.name, liveTick, toggled]);

  const st = statusOf(node, live);
  const attended = live?.unattended == null ? null : !live.unattended;
  const toggle = async () => {
    if (attended === null) return;
    setBusy(true);
    setProblem(null);
    try {
      // The toggle's label says the mode it switches to, so "on" means attended.
      await setAttended(node.name, !attended);
      setToggled((n) => n + 1);
      onChanged();
    } catch (e) {
      setProblem(couldnt("change the attended mode", e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(false);
    }
  };
  const version = live?.version ?? node.version;
  const error = live?.error ?? (node.online ? null : node.lastError);
  return (
    <li className="flex flex-col gap-3 rounded-lg border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h3 className="font-medium">{node.name}</h3>
          <span className="font-mono text-xs text-muted-foreground">{node.alias}</span>
          <Badge variant="outline" className={TONE_CLASSES[st.tone].badge}>{st.text}</Badge>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" className="max-sm:min-h-11" onClick={() => onEdit(node)}>Edit</Button>
          <Button size="sm" variant="outline" className="max-sm:min-h-11" disabled={busy || attended === null} onClick={() => void toggle()}>{attended === null ? "Attended: —" : attended ? "Unattended" : "Attended"}</Button>
          <FieldHint text={REMOTE_HELP.attended} label="Attended and Unattended" />
          <Button size="sm" variant="outline" className="max-sm:min-h-11" onClick={() => onRemove(node)}>Remove</Button>
        </div>
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-4">
        <Fact label="Version" value={version ? `v${version}` : "—"} />
        <Fact label="Protocol" help={REMOTE_HELP.protocol} value={(live?.protocol ?? node.protocol)?.toString() ?? "—"} />
        <Fact label="Claude" help={REMOTE_HELP.signedIn} value={signInView(live?.signedIn).text} />
        <Fact label="Free disk" value={diskText(live?.freeDiskBytes)} />
        <Fact label="Last seen" value={seenText(node.lastSeenAt, Date.now())} />
        <Fact label="Mode" help={REMOTE_HELP.mode} value={attended === null ? "—" : attended ? "attended" : "unattended"} />
      </dl>
      <RemoteTunnel node={node} tunnel={tunnel} hostRunning={hostRunning} onChanged={onChanged} />
      {error && <p className="break-words text-sm text-muted-foreground">{error}</p>}
      {problem && <p role="alert" className="text-sm text-tone-danger-fg">{problem}</p>}
      {node.unacked > 0 && (
        <div className="flex flex-col gap-2">
          <h4 className="text-[13px] font-medium text-muted-foreground">Reports ({node.unacked}{node.blockers + node.asks > 0 ? `, ${node.blockers} blockers, ${node.asks} asks` : ""})</h4>
          <NodeReportsList name={node.name} tick={tick} onChanged={onChanged} />
        </div>
      )}
    </li>
  );
}

const Fact = ({ label, value, help }: { label: string; value: string; help?: string }) => (
  <div className="min-w-0"><dt className="flex items-center gap-1 text-xs text-muted-foreground">{label}{help && <FieldHint text={help} label={label} />}</dt><dd className="truncate tabular-nums">{value}</dd></div>
);
