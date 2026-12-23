import { useEffect, useMemo, useRef, useState } from "react";
import { ExternalLink, RefreshCw, Trash2 } from "lucide-react";
import { IconButton } from "@/components/workspace.panel.ui.tsx";
import { fileFromUrl, parsePreviewMessage, previewOrigin, pushLog, type PreviewInfo, type PreviewMsg, type PreviewsApi } from "@/lib/workspace.preview.ts";
import { fmtInt } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";

/** The plan's iframe sandbox: the previewed page may run, but it stays on its own origin. */
export const PREVIEW_SANDBOX = "allow-scripts allow-same-origin allow-forms allow-modals allow-popups allow-downloads";
const SAY = words(
  {
    fill: "Fill",
    staticFiles: "Static files",
    up: "Preview is up", isDown: "Preview is down", none: "No preview",
    target: "Preview target",
    nothing: "Nothing to preview yet",
    down: (name: string) => `${name} (down)`,
    width: "Width",
    reload: "Reload",
    newTab: "Open in new tab",
    close: "Close preview",
    frame: (name: string) => `Preview of ${name}`,
    downBody: "This preview is down. Start the server again, or close it and pick another.",
    emptyBody: "Start a dev server in the Terminal tab, or preview static files, and it shows up here.",
    console: "Console",
    errors: (n: number) => `${n} error${n === 1 ? "" : "s"}`,
    nothingLogged: "Nothing logged yet.",
    clear: "Clear",
    fix: "Ask Claude to fix",
    fixText: (text: string, at: string) => `The preview threw: ${text}${at ? ` (${at})` : ""}. Please find the cause and fix it.`,
  },
  {
    fill: "Penuh",
    staticFiles: "File statis",
    up: "Pratinjau aktif", isDown: "Pratinjau mati", none: "Belum ada pratinjau",
    target: "Sumber pratinjau",
    nothing: "Belum ada pratinjau",
    down: (name) => `${name} (mati)`,
    width: "Lebar",
    reload: "Muat ulang",
    newTab: "Buka di tab baru",
    close: "Tutup pratinjau",
    frame: (name) => `Pratinjau ${name}`,
    downBody: "Pratinjau ini mati. Jalankan lagi servernya, atau tutup dan pilih yang lain.",
    emptyBody: "Jalankan dev server di tab Terminal, atau pratinjau file statis, lalu hasilnya muncul di sini.",
    console: "Console",
    errors: (n) => `${fmtInt(n)} error`,
    nothingLogged: "Belum ada log.",
    clear: "Bersihkan",
    fix: "Minta Claude memperbaiki",
    fixText: (text, at) => `Pratinjau melempar error: ${text}${at ? ` (${at})` : ""}. Tolong cari penyebabnya dan perbaiki.`,
  },
);
/** Frame widths: Fill (0) follows the panel, the rest are phone, tablet and desktop. */
const WIDTHS = [0, 390, 768, 1280];
const FOCUS = "focus-ring";
const LEVEL: Record<string, string> = { error: "text-tone-danger-fg", warn: "text-tone-warning-fg" };

export interface LogLine extends PreviewMsg { n: number }
const label = (p: PreviewInfo) => (p.kind === "static" ? SAY().staticFiles : `localhost:${p.target}`);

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
  const t = SAY();
  return (
    <>
      <div className="flex flex-none flex-wrap items-center gap-1.5 border-b px-2 py-1">
        <span role="img" aria-label={info ? (up ? t.up : t.isDown) : t.none} data-marker="status" className={`size-2 flex-none rounded-full ${!info ? "bg-muted-foreground/40" : up ? "bg-tone-success-fg" : "bg-tone-danger-fg"}`} />
        <select aria-label={t.target}value={info?.id ?? ""} onChange={(e) => setSelected(e.target.value)} disabled={pv.items.length === 0} className={`h-7 max-w-48 rounded-md border bg-background px-1.5 text-[13px] max-sm:min-h-11 ${FOCUS}`}>
          {pv.items.length === 0 && <option value="">{t.nothing}</option>}
          {pv.items.map((p) => <option key={p.id} value={p.id}>{p.state === "down" ? t.down(label(p)) : label(p)}</option>)}
        </select>
        <div role="group" aria-label={t.width} className="flex rounded-md bg-muted p-0.5">
          {WIDTHS.map((px) => <button key={px} type="button" aria-pressed={width === px} onClick={() => setWidth(px)} className={`h-6 rounded px-2 text-xs max-sm:min-h-11 ${FOCUS} ${width === px ? "bg-tone-info-bg font-medium text-tone-info-fg" : "text-muted-foreground hover:text-foreground"}`}>{px || t.fill}</button>)}
        </div>
        <span className="flex-1" />
        <IconButton label={t.reload}disabled={!up} onClick={() => { setLog([]); setNonce((n) => n + 1); }}><RefreshCw aria-hidden /></IconButton>
        {info ? <a href={url} target="_blank" rel="noopener noreferrer" aria-label={t.newTab} title={t.newTab}className={`inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:text-foreground max-sm:size-11 ${FOCUS}`}><ExternalLink aria-hidden className="size-4" /></a> : null}
        <IconButton label={t.close}disabled={!info} onClick={() => info && void pv.remove(info.id)}><Trash2 aria-hidden /></IconButton>
      </div>
      {pv.error && <p role="alert" className="px-3 py-2 text-sm text-destructive">{pv.error}</p>}
      <div className="flex min-h-0 flex-1 justify-center overflow-auto bg-muted/30">
        {info && up ? (
          <iframe key={`${info.id}:${nonce}`} ref={frame} src={url} title={t.frame(label(info))} sandbox={PREVIEW_SANDBOX} style={width ? { width } : undefined} className={`h-full border-0 bg-white ${width ? "flex-none" : "w-full"}`} />
        ) : (
          <p className="m-auto max-w-xs p-4 text-center text-sm text-muted-foreground">{info ? t.downBody : t.emptyBody}</p>
        )}
      </div>
      <Console log={log} errors={errors} entry={entry} onClear={() => setLog([])} onOpenFile={onOpenFile} onAsk={onAsk} />
    </>
  );
}

function Console({ log, errors, entry, onClear, onOpenFile, onAsk }: { log: LogLine[]; errors: number; entry: string | null; onClear: () => void; onOpenFile: (f: string, l: number) => void; onAsk: (t: string) => void }) {
  const t = SAY();
  return (
    <details className="flex-none border-t" open={errors > 0 || undefined}>
      <summary className={`flex h-8 cursor-pointer items-center gap-2 px-3 text-[13px] ${FOCUS}`}>{t.console}<span className="text-xs text-muted-foreground tabular-nums">{log.length}</span>{errors > 0 && <span data-marker="errors" className="rounded-full bg-tone-danger-bg px-1.5 text-[11px] text-tone-danger-fg">{t.errors(errors)}</span>}</summary>
      <div className="max-h-48 overflow-auto px-3 pb-2 font-mono text-xs">
        {log.length === 0 ? <p className="text-muted-foreground">{t.nothingLogged}</p> : <button type="button" onClick={onClear} className={`mb-1 rounded text-muted-foreground underline ${FOCUS}`}>{t.clear}</button>}
        {log.map((l) => {
          const file = l.source ? fileFromUrl(l.source.url, entry) : null;
          return (
            <div key={l.n} className={`flex flex-wrap gap-x-2 border-b border-border/40 py-0.5 ${LEVEL[l.kind === "error" ? "error" : (l.level ?? "")] ?? ""}`}>
              <span className="min-w-0 flex-1 whitespace-pre-wrap [overflow-wrap:anywhere]">{l.text}</span>
              {file && l.source && <button type="button" onClick={() => onOpenFile(file, l.source!.line)} className={`rounded underline ${FOCUS}`}>{file}:{l.source.line}</button>}
              {l.kind === "error" && <button type="button" onClick={() => onAsk(t.fixText(l.text, file && l.source ? `${file}:${l.source.line}` : ""))} className={`rounded underline ${FOCUS}`}>{t.fix}</button>}
            </div>
          );
        })}
      </div>
    </details>
  );
}
