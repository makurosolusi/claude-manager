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
import { ActMark } from "@/components/act.mark.tsx";
import { signInIcon } from "@/components/remote.marks.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { COULDNT } from "@/lib/error.copy.ts";
import { fetchNodeStatus, removeNode, setAttended, type NodeLive, type NodeSummary } from "@/lib/nodes.client.ts";
import { diskText, signInView } from "@/lib/nodes.text.ts";
import type { ForwardView, TunnelView } from "@/lib/remotes.client.ts";
import { REMOTES_SAY } from "@/lib/remotes.words.ts";

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** What an expanded remote shows: Claude sign-in (asked over ssh when the card opens and on Check now), the tunnel, port forwards, reports, and Edit, Attended and Remove. */
export function RemoteDetail(p: { node: NodeSummary; /** `node` was not read again on this visit yet: what changes something waits. */ stale?: boolean; tunnel: TunnelView | undefined; hostRunning: boolean; forwards: ForwardView[] | null; now: number; notify: Notify; onChanged: () => void }) {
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
      (e: unknown) => alive && notify("danger", COULDNT()(REMOTES_SAY().statusWhat, msg(e))),
    ).finally(() => alive && setChecking(false));
    return () => { alive = false; };
  }, [node.name, checks, notify]);

  const t = REMOTES_SAY();
  const attended = live?.unattended == null ? null : !live.unattended;
  const signIn = signInView(live?.signedIn);
  const SignInIcon = signInIcon(live?.signedIn);
  const error = live?.error ?? (node.online ? null : node.lastError);
  const act = async (fn: () => Promise<unknown>, done: string, what: string) => {
    setBusy(true);
    try { await fn(); notify("success", done); onChanged(); } catch (e) { notify("danger", COULDNT()(what, msg(e))); } finally { setBusy(false); setRemoving(false); }
  };
  const remove = () => act(async () => { const r = await removeNode(node.name); if (r.warning) notify("warning", r.warning); }, t.removed(node.name), t.removeWhat);
  const toggle = () => attended !== null && act(async () => { await setAttended(node.name, !attended); setChecks((n) => n + 1); }, attended ? t.nowUnattended : t.nowAttended, t.attendedWhat);

  return (
    <div className="flex flex-col gap-4">
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-4">
        <div><dt className="flex items-center gap-1 text-xs text-muted-foreground">{t.signIn}<FieldHint text={t.help.signedIn} label={t.signIn} /></dt>
          <dd><Badge variant="outline" className={TONE_CLASSES[checking && !live ? "neutral" : signIn.tone].badge}>{checking && !live ? <ActMark act="look" size={12} still className="text-current" /> : <SignInIcon aria-hidden />}{checking && !live ? t.checking : signIn.text}</Badge></dd></div>
        <div><dt className="text-xs text-muted-foreground">{t.freeDisk}</dt><dd className="tabular-nums">{diskText(live?.freeDiskBytes)}</dd></div>
        <div><dt className="flex items-center gap-1 text-xs text-muted-foreground">{t.protocol}<FieldHint text={t.help.protocol} label={t.protocol} /></dt><dd className="tabular-nums">{(live?.protocol ?? node.protocol)?.toString() ?? t.notSaid}</dd></div>
        <div><dt className="flex items-center gap-1 text-xs text-muted-foreground">{t.sshAddress}</dt><dd className="truncate font-mono text-xs">{node.alias}</dd></div>
      </dl>
      {error && <p className="break-words text-sm text-muted-foreground">{error}</p>}
      <RemoteTunnelPanel node={node} stale={p.stale} tunnel={p.tunnel} hostRunning={p.hostRunning} notify={notify} onChanged={onChanged} />
      <RemoteForwards node={node.name} stale={p.stale} forwards={p.forwards} notify={notify} />
      <RemoteReports stale={p.stale} name={node.name} unread={node.unacked} now={p.now} notify={notify} onChanged={onChanged} />
      <NodeThreadView name={node.name} unread={node.unacked} now={p.now} />
      {editing && <RemoteEditInline node={node} notify={notify} onCancel={() => setEditing(false)} onSaved={() => { setEditing(false); onChanged(); }} />}
      <div className="flex flex-wrap items-center gap-2 border-t pt-3">
        <Button size="sm" variant="outline" busy={checking && "look"} disabled={checking} onClick={() => setChecks((n) => n + 1)}>{checking ? t.checking : t.checkNow}</Button>
        <Button size="sm" variant="outline" disabled={p.stale} aria-expanded={editing} onClick={() => setEditing((e) => !e)}>{t.edit}</Button>
        <Button size="sm" variant="outline" disabled={busy || p.stale || attended === null} onClick={() => void toggle()}>{attended === null ? t.attendedUnknown : attended ? t.setUnattended : t.setAttended}</Button>
        <FieldHint text={t.help.attended} label={t.attendedHelp} />
        <Button size="sm" variant="outline" disabled={p.stale} className="ml-auto text-tone-danger-fg" onClick={() => setRemoving(true)}>{t.remove}</Button>
      </div>
      <ConfirmDialog open={removing} title={t.removeTitle(node.name)} destructive busy={busy} confirmLabel={t.remove}
        body={t.removeBody(node.name)}
        onConfirm={() => void remove()} onCancel={() => setRemoving(false)} />
    </div>
  );
}
