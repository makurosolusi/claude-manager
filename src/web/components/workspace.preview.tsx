import { useEffect, useMemo, useRef, useState } from "react";
import { ExternalLink, RefreshCw, Trash2 } from "lucide-react";
import { IconButton } from "@/components/workspace.panel.ui.tsx";
import { fileFromUrl, parsePreviewMessage, previewOrigin, pushLog, type PreviewInfo, type PreviewMsg, type PreviewsApi } from "@/lib/workspace.preview.ts";

/** The plan's iframe sandbox: the previewed page may run, but it stays on its own origin. */
export const PREVIEW_SANDBOX = "allow-scripts allow-same-origin allow-forms allow-modals allow-popups allow-downloads";
/** Frame widths: Fill follows the panel, the rest are phone, tablet and desktop. */
const WIDTHS = [{ label: "Fill", px: 0 }, { label: "390", px: 390 }, { label: "768", px: 768 }, { label: "1280", px: 1280 }];
const FOCUS = "outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
const LEVEL: Record<string, string> = { error: "text-tone-danger-fg", warn: "text-tone-warning-fg" };

export interface LogLine extends PreviewMsg { n: number }
const label = (p: PreviewInfo) => (p.kind === "static" ? "Static files" : `localhost:${p.target}`);

/** The Preview tab: pick a target, see it in a sandboxed iframe at a chosen width, and read its console and errors. It stays mounted while another tab shows. */
export function PreviewTab({ pv, entry, onError, onOpenFile, onAsk }: {
  pv: PreviewsApi; entry: string | null;
  /** A page error arrived (the panel marks the tab and toasts). */
  onError: (msg: PreviewMsg, file: string | null) => void;
  onOpenFile: (file: string, line: number) => void;
  onAsk: (text: string) => void;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const [width, setWidth] = useState(0);
  const [nonce, setNonce] = useState(0);
  const [log, setLog] = useState<LogLine[]>([]);
  const frame = useRef<HTMLIFrameElement>(null);
  const seq = useRef(0);
  const info = pv.items.find((p) => p.id === selected) ?? pv.items[0];
  const origin = info ? previewOrigin(info) : "";
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  useEffect(() => {
    if (!info) return;
    const on = (e: MessageEvent) => {
      const m = parsePreviewMessage(e, frame.current?.contentWindow, origin);
      if (!m) return;
      if (m.kind === "nav") { setLog([]); return; } // a new page starts a fresh console; lines logged while it loads come after this
      setLog((l) => pushLog(l, { ...m, n: seq.current++ }));
      if (m.kind === "error") onErrorRef.current(m, m.source ? fileFromUrl(m.source.url, entry) : null);
    };
    window.addEventListener("message", on);
    return () => window.removeEventListener("message", on);
  }, [origin, info?.id, entry]);

  const url = info ? `${origin}/` : "";
  const up = info?.state === "up";
  const errors = useMemo(() => log.filter((l) => l.kind === "error" || l.level === "error").length, [log]);
  return (
    <>
      <div className="flex flex-none flex-wrap items-center gap-1.5 border-b px-2 py-1">
        <span role="img" aria-label={info ? (up ? "Preview is up" : "Preview is down") : "No preview"} data-marker="status" className={`size-2 flex-none rounded-full ${!info ? "bg-muted-foreground/40" : up ? "bg-tone-success-fg" : "bg-tone-danger-fg"}`} />
        <select aria-label="Preview target" value={info?.id ?? ""} onChange={(e) => setSelected(e.target.value)} disabled={pv.items.length === 0} className={`h-7 max-w-48 rounded-md border bg-background px-1.5 text-[13px] max-sm:min-h-11 ${FOCUS}`}>
          {pv.items.length === 0 && <option value="">Nothing to preview yet</option>}
          {pv.items.map((p) => <option key={p.id} value={p.id}>{label(p)}{p.state === "down" ? " (down)" : ""}</option>)}
        </select>
        <div role="group" aria-label="Width" className="flex rounded-md bg-muted p-0.5">
          {WIDTHS.map((w) => <button key={w.label} type="button" aria-pressed={width === w.px} onClick={() => setWidth(w.px)} className={`h-6 rounded px-2 text-xs max-sm:min-h-11 ${FOCUS} ${width === w.px ? "bg-background font-medium shadow-xs" : "text-muted-foreground hover:text-foreground"}`}>{w.label}</button>)}
        </div>
        <span className="flex-1" />
        <IconButton label="Reload" disabled={!up} onClick={() => { setLog([]); setNonce((n) => n + 1); }}><RefreshCw aria-hidden /></IconButton>
        {info ? <a href={url} target="_blank" rel="noopener noreferrer" aria-label="Open in new tab" title="Open in new tab" className={`inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:text-foreground max-sm:size-11 ${FOCUS}`}><ExternalLink aria-hidden className="size-4" /></a> : null}
        <IconButton label="Close preview" disabled={!info} onClick={() => info && void pv.remove(info.id)}><Trash2 aria-hidden /></IconButton>
      </div>
      {pv.error && <p role="alert" className="px-3 py-2 text-sm text-destructive">{pv.error}</p>}
      <div className="flex min-h-0 flex-1 justify-center overflow-auto bg-muted/30">
        {info && up ? (
          <iframe key={`${info.id}:${nonce}`} ref={frame} src={url} title={`Preview of ${label(info)}`} sandbox={PREVIEW_SANDBOX} style={width ? { width } : undefined} className={`h-full border-0 bg-white ${width ? "flex-none" : "w-full"}`} />
        ) : (
          <p className="m-auto max-w-xs p-4 text-center text-sm text-muted-foreground">{info ? "This preview is down. Start the server again, or close it and pick another." : "Start a dev server in the Terminal tab, or preview static files, and it shows up here."}</p>
        )}
      </div>
      <Console log={log} errors={errors} entry={entry} onClear={() => setLog([])} onOpenFile={onOpenFile} onAsk={onAsk} />
    </>
  );
}

function Console({ log, errors, entry, onClear, onOpenFile, onAsk }: { log: LogLine[]; errors: number; entry: string | null; onClear: () => void; onOpenFile: (f: string, l: number) => void; onAsk: (t: string) => void }) {
  return (
    <details className="flex-none border-t" open={errors > 0 || undefined}>
      <summary className={`flex h-8 cursor-pointer items-center gap-2 px-3 text-[13px] ${FOCUS}`}>Console<span className="text-xs text-muted-foreground tabular-nums">{log.length}</span>{errors > 0 && <span data-marker="errors" className="rounded-full bg-tone-danger-bg px-1.5 text-[11px] text-tone-danger-fg">{errors} error{errors === 1 ? "" : "s"}</span>}</summary>
      <div className="max-h-48 overflow-auto px-3 pb-2 font-mono text-xs">
        {log.length === 0 ? <p className="text-muted-foreground">Nothing logged yet.</p> : <button type="button" onClick={onClear} className={`mb-1 rounded text-muted-foreground underline ${FOCUS}`}>Clear</button>}
        {log.map((l) => {
          const file = l.source ? fileFromUrl(l.source.url, entry) : null;
          return (
            <div key={l.n} className={`flex flex-wrap gap-x-2 border-b border-border/40 py-0.5 ${LEVEL[l.kind === "error" ? "error" : (l.level ?? "")] ?? ""}`}>
              <span className="min-w-0 flex-1 whitespace-pre-wrap [overflow-wrap:anywhere]">{l.text}</span>
              {file && l.source && <button type="button" onClick={() => onOpenFile(file, l.source!.line)} className={`rounded underline ${FOCUS}`}>{file}:{l.source.line}</button>}
              {l.kind === "error" && <button type="button" onClick={() => onAsk(`The preview threw: ${l.text}${file && l.source ? ` (${file}:${l.source.line})` : ""}. Please find the cause and fix it.`)} className={`rounded underline ${FOCUS}`}>Ask Claude to fix</button>}
            </div>
          );
        })}
      </div>
    </details>
  );
}
