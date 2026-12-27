import { useState, type FormEvent } from "react";
import { ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { fmtBytes } from "@/lib/machine.ts";
import { fmtAgo, parsePortText } from "@/lib/remotes.forwards.ts";
import type { ForwardView } from "@/lib/remotes.client.ts";
import { REMOTES_SAY } from "@/lib/remotes.words.ts";
import type { ForwardPatch, ForwardStats } from "../../nodes/nodes.view.types.ts";

/** What an empty Remote host field means; the server applies the same default. */
export const DEFAULT_REMOTE_HOST = "127.0.0.1";
export const LABEL_MAX = 60;

/** The fields of an edit that differ from the forward, or the first thing wrong with them (shown under the form). */
export function buildForwardPatch(f: Pick<ForwardView, "localPort" | "remoteHost" | "remotePort" | "label">, local: string, host: string, remote: string, label = f.label ?? ""): { patch: ForwardPatch } | { error: string } {
  const lp = parsePortText(local), rp = parsePortText(remote);
  if (lp === null) return { error: REMOTES_SAY().badLocal };
  if (rp === null) return { error: REMOTES_SAY().badRemote };
  const h = host.trim() || DEFAULT_REMOTE_HOST;
  const patch: ForwardPatch = {};
  if (lp !== f.localPort) patch.localPort = lp;
  if (rp !== f.remotePort) patch.remotePort = rp;
  if (h !== f.remoteHost) patch.remoteHost = h;
  const tag = label.trim();
  if (tag !== (f.label ?? "")) patch.label = tag || null;
  return Object.keys(patch).length ? { patch } : { error: REMOTES_SAY().nothingChanged };
}

/** Inline edit form of one forward; `onSave` rejects with the server's message, which stays under the form. */
export function ForwardEditForm({ f, onSave, onCancel }: { f: ForwardView; onSave: (patch: ForwardPatch) => Promise<void>; onCancel: () => void }) {
  const [local, setLocal] = useState(String(f.localPort));
  const [host, setHost] = useState(f.remoteHost);
  const [remote, setRemote] = useState(String(f.remotePort));
  const [label, setLabel] = useState(f.label ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const t = REMOTES_SAY();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const r = buildForwardPatch(f, local, host, remote, label);
    if ("error" in r) { setError(r.error); return; }
    setBusy(true); setError(null);
    try { await onSave(r.patch); } catch (err) { setError(err instanceof Error ? err.message : String(err)); setBusy(false); }
  };
  return (
    <form onSubmit={(e) => void submit(e)} aria-label={t.editAria(f.localPort)} className="flex flex-col gap-1">
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-xs">{t.localPort}<Input value={local} onChange={(e) => setLocal(e.target.value)} inputMode="numeric" autoComplete="off" className="w-24 font-mono max-sm:min-h-11" /></label>
        <label className="flex flex-col gap-1 text-xs">{t.remoteHost}<Input value={host} onChange={(e) => setHost(e.target.value)} autoComplete="off" spellCheck={false} placeholder={DEFAULT_REMOTE_HOST} className="w-36 font-mono max-sm:min-h-11" /></label>
        <label className="flex flex-col gap-1 text-xs">{t.remotePort}<Input value={remote} onChange={(e) => setRemote(e.target.value)} inputMode="numeric" autoComplete="off" className="w-24 font-mono max-sm:min-h-11" /></label>
        <label className="flex flex-col gap-1 text-xs">{t.label}<Input value={label} onChange={(e) => setLabel(e.target.value)} autoComplete="off" maxLength={LABEL_MAX} placeholder={t.labelHint} className="w-36 max-sm:min-h-11" /></label>
        <Button type="submit" size="sm" variant="outline" busy={busy && "write"} disabled={busy}>{busy ? t.saving : t.save}</Button>
        <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={onCancel}>{t.cancel}</Button>
      </div>
      <p role="alert" className="min-h-4 break-words text-xs text-tone-danger-fg">{error ?? ""}</p>
    </form>
  );
}

const Stat = ({ label, value }: { label: string; value: string }) => <div className="flex min-w-0 items-baseline gap-1"><dt className="text-muted-foreground">{label}</dt><dd className="font-mono tabular-nums">{value}</dd></div>;

/** Traffic of one forward: connections, bytes, last access, errors and refused; the last clients open on demand. Stacks on a narrow screen. */
export function ForwardStatsPanel({ stats, now = Date.now() }: { stats: ForwardStats; now?: number }) {
  const [open, setOpen] = useState(false);
  const t = REMOTES_SAY();
  return (
    <div className="flex flex-col gap-1 text-xs">
      <dl className="grid grid-cols-1 gap-x-4 gap-y-0.5 sm:grid-cols-3 lg:grid-cols-6">
        <Stat label={t.connections} value={t.activeTotal(stats.active, stats.connections)} />
        <Stat label={t.bytesIn} value={fmtBytes(stats.bytesIn)} />
        <Stat label={t.bytesOut} value={fmtBytes(stats.bytesOut)} />
        <Stat label={t.lastAccess} value={fmtAgo(stats.lastAccessAt, now)} />
        <Stat label={t.errors} value={String(stats.errors)} />
        <Stat label={t.refused} value={String(stats.refused)} />
      </dl>
      {stats.lastError && <p className="break-words text-tone-danger-fg">{t.lastError(stats.lastError)}</p>}
      {stats.clients.length > 0 && (
        <>
          <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="inline-flex min-h-6 w-fit items-center gap-1 text-muted-foreground hover:text-foreground max-sm:min-h-11">
            <ChevronRight aria-hidden className={`size-3 transition-transform ${open ? "rotate-90" : ""}`} />{t.lastClients(stats.clients.length)}
          </button>
          {open && (
            <ul className="flex flex-col gap-0.5">
              {stats.clients.map((c) => (
                <li key={`${c.from}-${c.at}`} className="flex flex-wrap gap-x-3 rounded bg-muted/40 px-2 py-0.5 font-mono">
                  <span>{c.from}</span><span>{c.endedAt === null ? t.open : fmtAgo(c.at, now)}</span><span>{t.clientIn(fmtBytes(c.bytesIn))}</span><span>{t.clientOut(fmtBytes(c.bytesOut))}</span>
                  {c.error && <span className="break-words font-sans text-tone-danger-fg">{c.error}</span>}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
