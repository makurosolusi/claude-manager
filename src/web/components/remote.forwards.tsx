import { useState, type FormEvent } from "react";
import { ExternalLink, Pause, Pencil, Play, TriangleAlert, X } from "lucide-react";
import { CopyButton } from "@/components/agent.copy.tsx";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { plural } from "@/lib/format.ts";
import { DEFAULT_REMOTE_HOST, ForwardEditForm, LABEL_MAX, ForwardStatsPanel } from "@/components/remote.forward.stats.tsx";
import type { Notify } from "@/components/remote.toasts.tsx";
import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { couldnt } from "@/lib/error.copy.ts";
import { addForward, forwardState, forwardUrl, mergeForwards, NOT_LISTENING_HINT, parsePortText, patchForward, removeForward, useStoredForwards, usePortCheck, type PortCheckState } from "@/lib/remotes.forwards.ts";
import type { ForwardView } from "@/lib/remotes.client.ts";

/** Shown instead of the forwards when the push from the engine has no `forwards` field: an older engine is still running. */
export const RESTART_NOTICE = "Restart the engine to turn on port forwards.";
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

function ForwardRow({ f, notify, onChanged }: { f: ForwardView; notify: Notify; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [confirmPause, setConfirmPause] = useState(false);
  const st = forwardState(f);
  const url = forwardUrl(f.localPort);
  const run = async (what: string, done: string, fn: () => Promise<unknown>) => {
    setBusy(true);
    try { await fn(); notify("success", done); onChanged(); } catch (e) { notify("danger", couldnt(what, msg(e))); } finally { setBusy(false); }
  };
  const suggested = f.suggested;
  const open = f.stats?.active ?? 0;
  const togglePause = () => run(f.paused ? "resume the forward" : "pause the forward", `${f.paused ? "Resumed" : "Paused"} forward ${f.localPort}`, () => patchForward(f.node, f.localPort, { paused: !f.paused }));
  return (
    <li className="flex flex-col gap-1 rounded-md border px-2 py-1.5 text-sm">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <a href={url} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-6 items-center gap-1 font-mono text-primary hover:underline max-sm:min-h-11">{url}<ExternalLink aria-hidden className="size-3" /></a>
        <CopyButton text={url} label={`Copy ${url}`} />
        <span className="text-xs text-muted-foreground">to {f.remoteHost}:{f.remotePort}</span>
        {f.label && <span className="max-w-40 truncate text-xs text-muted-foreground">{f.label}</span>}
        <Badge variant="outline" className={TONE_CLASSES[st.tone].badge}>{st.text}</Badge>
        <span className="ml-auto flex flex-wrap items-center gap-1">
          {f.blocked === "port-in-use" && suggested !== null && (
            <Button size="xs" variant="outline" disabled={busy} onClick={() => void run("move the forward", `Forwarding on ${forwardUrl(suggested)} now`, () => patchForward(f.node, f.localPort, { localPort: suggested }))}>Port in use, use {suggested}</Button>
          )}
          <Button size="xs" variant="outline" disabled={busy} aria-label={`${f.paused ? "Resume" : "Pause"} forward ${f.localPort}`} onClick={() => (!f.paused && open > 0 ? setConfirmPause(true) : void togglePause())}>{f.paused ? <Play aria-hidden /> : <Pause aria-hidden />}{f.paused ? "Resume" : "Pause"}</Button>
          <Button size="xs" variant="outline" disabled={busy} aria-label={`Edit forward ${f.localPort}`} aria-expanded={editing} onClick={() => setEditing(!editing)}><Pencil aria-hidden />Edit</Button>
          <Button size="icon-xs" variant="ghost" disabled={busy} aria-label={`Remove forward ${f.localPort}`} onClick={() => void run("remove the forward", `Removed forward ${f.localPort}`, () => removeForward(f.node, f.localPort))}><X aria-hidden /></Button>
        </span>
      </div>
      {f.state === "connected" && f.listening === false && <p className="flex items-start gap-1 text-xs text-tone-warning-fg"><TriangleAlert aria-hidden className="mt-0.5 size-3.5 flex-none" />{NOT_LISTENING_HINT}</p>}
      {f.state !== "connected" && f.reason && <p className="break-words text-xs text-muted-foreground">{f.reason}</p>}
      {f.stats && <ForwardStatsPanel stats={f.stats} />}
      <ConfirmDialog open={confirmPause} busy={busy} title={`Pause forward ${f.localPort}?`} body={`${plural(open, "open connection")} will be closed.`} confirmLabel="Pause" onCancel={() => setConfirmPause(false)} onConfirm={() => void togglePause().then(() => setConfirmPause(false))} />
      {editing && <ForwardEditForm f={f} onCancel={() => setEditing(false)} onSave={async (patch) => {
        await patchForward(f.node, f.localPort, patch);
        notify("success", `Saved forward ${patch.localPort ?? f.localPort}`);
        setEditing(false); onChanged();
      }} />}
    </li>
  );
}

/** The one-line verdict under the local port field. */
export function portHint(s: PortCheckState): { text: string; bad: boolean } | null {
  switch (s.kind) {
    case "invalid": return { text: "Use a whole port from 1024 to 65535.", bad: true };
    case "checking": return { text: "Checking the port…", bad: false };
    case "error": return { text: couldnt("check the port", s.message), bad: true };
    case "done": return s.check.free ? { text: "Port is free.", bad: false } : { text: s.check.suggested ? `Port ${s.check.port} is in use here. ${s.check.suggested} is free.` : `Port ${s.check.port} is in use here.`, bad: true };
    default: return null;
  }
}

function AddForward({ node, notify, onChanged }: { node: string; notify: Notify; onChanged: () => void }) {
  const [local, setLocal] = useState("");
  const [remote, setRemote] = useState("");
  const [host, setHost] = useState("");
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const check = usePortCheck(local);
  const hint = portHint(check);
  const lp = parsePortText(local), rp = parsePortText(remote);
  const can = lp !== null && rp !== null && !busy && !(check.kind === "done" && !check.check.free);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (lp === null || rp === null) return;
    setBusy(true);
    try {
      const remoteHost = host.trim(), tag = label.trim();
      await addForward(node, { localPort: lp, remotePort: rp, ...(remoteHost ? { remoteHost } : {}), ...(tag ? { label: tag } : {}) });
      notify("success", `Forwarding ${forwardUrl(lp)} to port ${rp}`);
      setLocal(""); setRemote(""); setHost(""); setLabel("");
      onChanged();
    } catch (err) { notify("danger", couldnt("add the forward", msg(err))); } finally { setBusy(false); }
  };
  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-1">
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-xs">On this laptop<Input value={local} onChange={(e) => setLocal(e.target.value)} inputMode="numeric" autoComplete="off" placeholder="3000" className="w-28 font-mono max-sm:min-h-11" aria-invalid={hint?.bad || undefined} aria-describedby={`pc-${node}`} /></label>
        <label className="flex flex-col gap-1 text-xs">On {node}<Input value={remote} onChange={(e) => setRemote(e.target.value)} inputMode="numeric" autoComplete="off" placeholder="3000" className="w-28 font-mono max-sm:min-h-11" /></label>
        <label className="flex flex-col gap-1 text-xs">Remote host (optional)<Input value={host} onChange={(e) => setHost(e.target.value)} autoComplete="off" spellCheck={false} placeholder={DEFAULT_REMOTE_HOST} className="w-36 font-mono max-sm:min-h-11" /></label>
        <label className="flex flex-col gap-1 text-xs">Label (optional)<Input value={label} onChange={(e) => setLabel(e.target.value)} autoComplete="off" maxLength={LABEL_MAX} placeholder="web app" className="w-36 max-sm:min-h-11" /></label>
        <Button type="submit" size="sm" variant="outline" disabled={!can}>{busy ? "Adding…" : "Add forward"}</Button>
      </div>
      <p id={`pc-${node}`} role="status" className={`min-h-4 text-xs ${hint?.bad ? "text-tone-danger-fg" : "text-muted-foreground"}`}>{hint?.text ?? ""}</p>
    </form>
  );
}

/** A remote's port forwards: stored rows merged with the live ones (so they show while the host is stopped), each with link, copy, state, warnings and a move to a free port, and a row to add one with the laptop port checked as you type. */
export function RemoteForwards({ node, forwards, notify }: { node: string; /** null = the engine is older and says nothing about forwards. */ forwards: ForwardView[] | null; notify: Notify }) {
  const key = forwards ? forwards.map((f) => `${f.localPort}:${f.state}:${f.paused ? "p" : ""}`).join(",") : "none";
  const { stored, reload } = useStoredForwards(node, key, (e) => notify("danger", couldnt("read the saved forwards", msg(e))));
  const rows = mergeForwards(forwards, stored);
  return (
    <section aria-label={`Port forwards of ${node}`} className="flex flex-col gap-2">
      <h4 className="text-[13px] font-medium text-muted-foreground">Port forwards{forwards || rows.length ? ` (${rows.length})` : ""}</h4>
      {forwards === null && <p role="status" className="text-sm text-muted-foreground">{RESTART_NOTICE}</p>}
      {(forwards !== null || rows.length > 0) && (
        <>
          {rows.length === 0 && <p className="text-sm text-muted-foreground">None yet. Forward a port of {node} to this laptop and open it as http://localhost:port.</p>}
          <ul className="flex flex-col gap-1">{rows.map((f) => <ForwardRow key={f.localPort} f={f} notify={notify} onChanged={reload} />)}</ul>
        </>
      )}
      {forwards !== null && <AddForward node={node} notify={notify} onChanged={reload} />}
    </section>
  );
}
