import { useEffect, useState } from "react";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { FieldHint } from "@/components/field.hint.tsx";
import { RemoteEditInline } from "@/components/remote.edit.inline.tsx";
import { RemoteForwards } from "@/components/remote.forwards.tsx";
import { RemoteTunnelPanel } from "@/components/remote.card.tunnel.tsx";
import { NodeThreadView } from "@/components/nodes.thread.tsx";
import { RemoteReports } from "@/components/remote.reports.tsx";
import type { Notify } from "@/components/remote.toasts.tsx";
import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { couldnt } from "@/lib/error.copy.ts";
import { diskText, fetchNodeStatus, removeNode, setAttended, signInView, type NodeLive, type NodeSummary } from "@/lib/nodes.client.ts";
import type { ForwardView, TunnelView } from "@/lib/remotes.client.ts";
import { REMOTE_HELP } from "@/lib/remotes.help.ts";

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** What an expanded remote shows: Claude sign-in (asked over ssh when the card opens and on Check now), the tunnel, port forwards, reports, and Edit, Attended and Remove. */
export function RemoteDetail(p: { node: NodeSummary; tunnel: TunnelView | undefined; hostRunning: boolean; forwards: ForwardView[] | null; now: number; notify: Notify; onChanged: () => void }) {
  const { node, notify, onChanged } = p;
  const [live, setLive] = useState<NodeLive | null>(null);
  const [checks, setChecks] = useState(0);
  const [checking, setChecking] = useState(false);
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    setChecking(true);
    fetchNodeStatus(node.name).then(
      (l) => alive && setLive(l),
      (e: unknown) => alive && notify("danger", couldnt("read the live status", msg(e))),
    ).finally(() => alive && setChecking(false));
    return () => { alive = false; };
  }, [node.name, checks, notify]);

  const attended = live?.unattended == null ? null : !live.unattended;
  const signIn = signInView(live?.signedIn);
  const error = live?.error ?? (node.online ? null : node.lastError);
  const act = async (fn: () => Promise<unknown>, done: string, what: string) => {
    setBusy(true);
    try { await fn(); notify("success", done); onChanged(); } catch (e) { notify("danger", couldnt(what, msg(e))); } finally { setBusy(false); setRemoving(false); }
  };
  const remove = () => act(async () => { const r = await removeNode(node.name); if (r.warning) notify("warning", r.warning); }, `Removed ${node.name}`, "remove the remote");
  const toggle = () => attended !== null && act(async () => { await setAttended(node.name, !attended); setChecks((n) => n + 1); }, attended ? "Now unattended: prompts are denied there" : "Now attended: a person answers there", "change the attended mode");

  return (
    <div className="flex flex-col gap-4">
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-4">
        <div><dt className="flex items-center gap-1 text-xs text-muted-foreground">Claude sign-in<FieldHint text={REMOTE_HELP.signedIn} label="Claude sign-in" /></dt>
          <dd><Badge variant="outline" className={TONE_CLASSES[checking && !live ? "neutral" : signIn.tone].badge}>{checking && !live ? "Checking…" : signIn.text}</Badge></dd></div>
        <div><dt className="text-xs text-muted-foreground">Free disk</dt><dd className="tabular-nums">{diskText(live?.freeDiskBytes)}</dd></div>
        <div><dt className="flex items-center gap-1 text-xs text-muted-foreground">Protocol<FieldHint text={REMOTE_HELP.protocol} label="Protocol" /></dt><dd className="tabular-nums">{(live?.protocol ?? node.protocol)?.toString() ?? "—"}</dd></div>
        <div><dt className="flex items-center gap-1 text-xs text-muted-foreground">SSH address</dt><dd className="truncate font-mono text-xs">{node.alias}</dd></div>
      </dl>
      {error && <p className="break-words text-sm text-muted-foreground">{error}</p>}
      <RemoteTunnelPanel node={node} tunnel={p.tunnel} hostRunning={p.hostRunning} notify={notify} onChanged={onChanged} />
      <RemoteForwards node={node.name} forwards={p.forwards} notify={notify} />
      <RemoteReports name={node.name} unread={node.unacked} now={p.now} notify={notify} onChanged={onChanged} />
      <NodeThreadView name={node.name} unread={node.unacked} now={p.now} />
      {editing && <RemoteEditInline node={node} notify={notify} onCancel={() => setEditing(false)} onSaved={() => { setEditing(false); onChanged(); }} />}
      <div className="flex flex-wrap items-center gap-2 border-t pt-3">
        <Button size="sm" variant="outline" disabled={checking} onClick={() => setChecks((n) => n + 1)}>{checking ? "Checking…" : "Check now"}</Button>
        <Button size="sm" variant="outline" aria-expanded={editing} onClick={() => setEditing((e) => !e)}>Edit</Button>
        <Button size="sm" variant="outline" disabled={busy || attended === null} onClick={() => void toggle()}>{attended === null ? "Attended: —" : attended ? "Set unattended" : "Set attended"}</Button>
        <FieldHint text={REMOTE_HELP.attended} label="Attended and Unattended" />
        <Button size="sm" variant="outline" className="ml-auto text-tone-danger-fg" onClick={() => setRemoving(true)}>Remove</Button>
      </div>
      <ConfirmDialog open={removing} title={`Remove ${node.name}?`} destructive busy={busy} confirmLabel="Remove"
        body={<>{node.name} leaves the list and its unacknowledged reports are dropped. The remote machine is told to stop reporting if it can be reached.</>}
        onConfirm={() => void remove()} onCancel={() => setRemoving(false)} />
    </div>
  );
}
