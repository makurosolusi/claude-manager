import { useState, type FormEvent } from "react";
import { ExternalLink, Pause, Pencil, Play, TriangleAlert, X } from "lucide-react";
import { CopyButton } from "@/components/agent.copy.tsx";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { DEFAULT_REMOTE_HOST, ForwardEditForm, LABEL_MAX, ForwardStatsPanel } from "@/components/remote.forward.stats.tsx";
import type { Notify } from "@/components/remote.toasts.tsx";
import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { forwardIcon } from "@/components/remote.marks.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { COULDNT } from "@/lib/error.copy.ts";
import { PORT_MAX, PORT_MIN } from "@/lib/remotes.edit.ts";
import { addForward, forwardState, forwardUrl, mergeForwards, parsePortText, patchForward, removeForward, useStoredForwards, usePortCheck, type PortCheckState } from "@/lib/remotes.forwards.ts";
import type { ForwardView } from "@/lib/remotes.client.ts";
import { REMOTES_SAY } from "@/lib/remotes.words.ts";

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

function ForwardRow({ f, stale, notify, onChanged }: { f: ForwardView; stale: boolean; notify: Notify; onChanged: () => void }) {
  const [running, setBusy] = useState(false);
  const busy = running || stale;
  const [editing, setEditing] = useState(false);
  const [confirmPause, setConfirmPause] = useState(false);
  const t = REMOTES_SAY();
  const st = forwardState(f);
  const StateIcon = forwardIcon(f);
  const url = forwardUrl(f.localPort);
  const run = async (what: string, done: string, fn: () => Promise<unknown>) => {
    setBusy(true);
    try { await fn(); notify("success", done); onChanged(); } catch (e) { notify("danger", COULDNT()(what, msg(e))); } finally { setBusy(false); }
  };
  const suggested = f.suggested;
  const open = f.stats?.active ?? 0;
  const togglePause = () => run(f.paused ? t.resumeWhat : t.pauseWhat, f.paused ? t.resumed(f.localPort) : t.pausedDone(f.localPort), () => patchForward(f.node, f.localPort, { paused: !f.paused }));
  return (
    <li className="flex flex-col gap-1 rounded-md bg-foreground/[0.04] px-2 py-1.5 text-sm">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <a href={url} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-6 items-center gap-1 font-mono text-primary hover:underline max-sm:min-h-11">{url}<ExternalLink aria-hidden className="size-3" /></a>
        <CopyButton text={url} label={t.copy(url)} />
        <span className="text-xs text-muted-foreground">{t.to(`${f.remoteHost}:${f.remotePort}`)}</span>
        {f.label && <span className="max-w-40 truncate text-xs text-muted-foreground">{f.label}</span>}
        <Badge variant="outline" className={TONE_CLASSES[st.tone].badge}><StateIcon aria-hidden />{st.text}</Badge>
        <span className="ml-auto flex flex-wrap items-center gap-1">
          {f.blocked === "port-in-use" && suggested !== null && (
            <Button size="xs" variant="outline" disabled={busy} onClick={() => void run(t.moveWhat, t.movedTo(forwardUrl(suggested)), () => patchForward(f.node, f.localPort, { localPort: suggested }))}>{t.useSuggested(suggested)}</Button>
          )}
          <Button size="xs" variant="outline" disabled={busy} aria-label={f.paused ? t.resumeAria(f.localPort) : t.pauseAria(f.localPort)} onClick={() => (!f.paused && open > 0 ? setConfirmPause(true) : void togglePause())}>{f.paused ? <Play aria-hidden /> : <Pause aria-hidden />}{f.paused ? t.resume : t.pause}</Button>
          <Button size="xs" variant="outline" disabled={busy} aria-label={t.editAria(f.localPort)} aria-expanded={editing} onClick={() => setEditing(!editing)}><Pencil aria-hidden />{t.edit}</Button>
          <Button size="icon-xs" variant="ghost" disabled={busy} aria-label={t.removeAria(f.localPort)} onClick={() => void run(t.removeForwardWhat, t.removedForward(f.localPort), () => removeForward(f.node, f.localPort))}><X aria-hidden /></Button>
        </span>
      </div>
      {f.state === "connected" && f.listening === false && <p className="flex items-start gap-1 text-xs text-tone-warning-fg"><TriangleAlert aria-hidden className="mt-0.5 size-3.5 flex-none" />{t.notListeningHint}</p>}
      {f.state !== "connected" && f.reason && <p className="break-words text-xs text-muted-foreground">{f.reason}</p>}
      {f.stats && <ForwardStatsPanel stats={f.stats} />}
      <ConfirmDialog open={confirmPause} busy={busy} title={t.pauseTitle(f.localPort)} body={t.pauseBody(open)} confirmLabel={t.pause} onCancel={() => setConfirmPause(false)} onConfirm={() => void togglePause().then(() => setConfirmPause(false))} />
      {editing && <ForwardEditForm f={f} onCancel={() => setEditing(false)} onSave={async (patch) => {
        await patchForward(f.node, f.localPort, patch);
        notify("success", t.savedForward(patch.localPort ?? f.localPort));
        setEditing(false); onChanged();
      }} />}
    </li>
  );
}

/** The one-line verdict under the local port field. */
export function portHint(s: PortCheckState): { text: string; bad: boolean } | null {
  const t = REMOTES_SAY();
  switch (s.kind) {
    case "invalid": return { text: t.portRange(PORT_MIN, PORT_MAX), bad: true };
    case "checking": return { text: t.checkingPort, bad: false };
    case "error": return { text: COULDNT()(t.checkPortWhat, s.message), bad: true };
    case "done": return s.check.free ? { text: t.portFree, bad: false } : { text: t.portTaken(s.check.port, s.check.suggested), bad: true };
    default: return null;
  }
}

function AddForward({ node, stale, notify, onChanged }: { node: string; stale: boolean; notify: Notify; onChanged: () => void }) {
  const [local, setLocal] = useState("");
  const [remote, setRemote] = useState("");
  const [host, setHost] = useState("");
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const t = REMOTES_SAY();
  const check = usePortCheck(local);
  const hint = portHint(check);
  const lp = parsePortText(local), rp = parsePortText(remote);
  const can = lp !== null && rp !== null && !busy && !stale && !(check.kind === "done" && !check.check.free);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (lp === null || rp === null) return;
    setBusy(true);
    try {
      const remoteHost = host.trim(), tag = label.trim();
      await addForward(node, { localPort: lp, remotePort: rp, ...(remoteHost ? { remoteHost } : {}), ...(tag ? { label: tag } : {}) });
      notify("success", t.forwardingTo(forwardUrl(lp), rp));
      setLocal(""); setRemote(""); setHost(""); setLabel("");
      onChanged();
    } catch (err) { notify("danger", COULDNT()(t.addForwardWhat, msg(err))); } finally { setBusy(false); }
  };
  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-1">
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-xs">{t.onLaptop}<Input value={local} onChange={(e) => setLocal(e.target.value)} inputMode="numeric" autoComplete="off" placeholder="3000" className="w-28 font-mono max-sm:min-h-11" aria-invalid={hint?.bad || undefined} aria-describedby={`pc-${node}`} /></label>
        <label className="flex flex-col gap-1 text-xs">{t.onNode(node)}<Input value={remote} onChange={(e) => setRemote(e.target.value)} inputMode="numeric" autoComplete="off" placeholder="3000" className="w-28 font-mono max-sm:min-h-11" /></label>
        <label className="flex flex-col gap-1 text-xs">{t.hostOptional}<Input value={host} onChange={(e) => setHost(e.target.value)} autoComplete="off" spellCheck={false} placeholder={DEFAULT_REMOTE_HOST} className="w-36 font-mono max-sm:min-h-11" /></label>
        <label className="flex flex-col gap-1 text-xs">{t.labelOptional}<Input value={label} onChange={(e) => setLabel(e.target.value)} autoComplete="off" maxLength={LABEL_MAX} placeholder={t.labelHint} className="w-36 max-sm:min-h-11" /></label>
        <Button type="submit" size="sm" variant="outline" busy={busy && "write"} disabled={!can}>{busy ? t.adding : t.addForward}</Button>
      </div>
      <p id={`pc-${node}`} role="status" className={`min-h-4 text-xs ${hint?.bad ? "text-tone-danger-fg" : "text-muted-foreground"}`}>{hint?.text ?? ""}</p>
    </form>
  );
}

/** A remote's port forwards: stored rows merged with the live ones (so they show while the host is stopped), each with link, copy, state, warnings and a move to a free port, and a row to add one with the laptop port checked as you type. */
export function RemoteForwards({ node, stale = false, forwards, notify }: { node: string; stale?: boolean; /** null = the engine is older and says nothing about forwards. */ forwards: ForwardView[] | null; notify: Notify }) {
  const t = REMOTES_SAY();
  const key = forwards ? forwards.map((f) => `${f.localPort}:${f.state}:${f.paused ? "p" : ""}`).join(",") : "none";
  const { stored, reload } = useStoredForwards(node, key, (e) => notify("danger", COULDNT()(t.readForwards, msg(e))));
  const rows = mergeForwards(forwards, stored);
  return (
    <section aria-label={t.portsOf(node)} className="flex flex-col gap-2">
      <h4 className="text-[13px] font-medium text-muted-foreground">{t.ports(forwards || rows.length ? rows.length : null)}</h4>
      {forwards === null && <p role="status" className="text-sm text-muted-foreground">{t.restart}</p>}
      {(forwards !== null || rows.length > 0) && (
        <>
          {rows.length === 0 && <p className="text-sm text-muted-foreground">{t.none(node)}</p>}
          <ul className="flex flex-col gap-1">{rows.map((f) => <ForwardRow key={f.localPort} f={f} stale={stale} notify={notify} onChanged={reload} />)}</ul>
        </>
      )}
      {forwards !== null && <AddForward node={node} stale={stale} notify={notify} onChanged={reload} />}
    </section>
  );
}
