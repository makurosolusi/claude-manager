import { useEffect, useState } from "react";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";
import { getSession, loadSession } from "@/lib/api.write.ts";
import type { BrowserDownload } from "@/lib/browser.view.ts";
import type { BrowserFeed } from "@/lib/use.browser.feed.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    unreachable: (why: string) => `Could not reach the server (${why}).`, failed: (status: number) => `The download failed (${status}).`,
    kb: (n: string) => `${n} KB`, mb: (n: string) => `${n} MB`, time: (ms: number) => new Date(ms).toLocaleTimeString(),
    list: "Downloaded files", button: (count: number) => `Downloads (${count})`,
  },
  {
    unreachable: (why) => `Server tidak bisa dihubungi (${why}).`, failed: (status) => `Download gagal (${status}).`,
    kb: (n) => `${n.replace(".", ",")} KB`, mb: (n) => `${n.replace(".", ",")} MB`, time: (ms) => new Date(ms).toLocaleTimeString("en-GB"),
    list: "File yang di-download", button: (count) => `Download (${count})`,
  },
);

const KB = 1024;

/** The route of the list, or (with a name) of one file. */
export const downloadsPath = (id: string, name?: string): string =>
  `/api/browser/sessions/${encodeURIComponent(id)}/downloads${name === undefined ? "" : `/${encodeURIComponent(name)}`}`;

/** A size in plain units: "12 B", "3.4 KB", "1.2 MB". */
export function sizeText(bytes: number): string {
  if (bytes < KB) return `${bytes} B`;
  if (bytes < KB * KB) return SAY().kb((bytes / KB).toFixed(1));
  return SAY().mb((bytes / KB / KB).toFixed(1));
}

/** GETs an owner route with the dashboard token; throws a plain message when it did not work. */
async function authedGet(path: string, doFetch: typeof fetch): Promise<Response> {
  const token = (getSession() ?? (await loadSession())).token;
  let res: Response;
  try {
    res = await doFetch(path, { headers: token ? { "X-CM-Token": token } : {} });
  } catch (err) {
    throw new Error(SAY().unreachable((err as Error).message), { cause: err });
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error || SAY().failed(res.status));
  }
  return res;
}

/** The list of downloaded files, newest first. */
export async function fetchDownloadList(id: string, doFetch: typeof fetch = fetch): Promise<BrowserDownload[]> {
  return (await (await authedGet(downloadsPath(id), doFetch)).json()) as BrowserDownload[];
}

/** Fetches one downloaded file with the token and saves it through a temporary blob link. */
export async function saveDownload(id: string, name: string, doFetch: typeof fetch = fetch): Promise<void> {
  const blob = await (await authedGet(downloadsPath(id, name), doFetch)).blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export interface DownloadsViewProps {
  id: string;
  files: readonly BrowserDownload[];
  /** Saves one file; a failure shows as an error line. */
  onSave?: (name: string) => void;
  error?: string | null;
}

/** The files the page downloaded: name, size, time, and a link that saves each one. */
export function DownloadsView({ id, files, onSave, error }: DownloadsViewProps) {
  return (
    <div className="absolute right-0 top-full z-10 mt-1 flex max-h-72 w-80 flex-col gap-1 overflow-auto rounded-lg border border-white/20 bg-neutral-900 p-2 text-xs text-white">
      {error && <p role="alert" className="text-tone-danger-fg">{error}</p>}
      <ul aria-label={SAY().list} className="flex flex-col gap-1">
        {files.map((f) => (
          <li key={f.name} className="flex items-center justify-between gap-2">
            {/* The route needs the dashboard token, so the click fetches and saves; the href is for the right-click copy of the address only. */}
            <a href={downloadsPath(id, f.name)} download={f.name} className="min-w-0 truncate underline" onClick={(e) => { e.preventDefault(); onSave?.(f.name); }}>{f.name}</a>
            <span className="shrink-0 text-white/70">{sizeText(f.size)} · {SAY().time(f.mtime)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export interface DownloadsButtonProps {
  feed: BrowserFeed | null;
  id: string;
  /** Only the owner holding the browser sees the downloads. */
  enabled: boolean;
  /** Tests pass a fake list fetch. */
  load?: (id: string) => Promise<BrowserDownload[]>;
  save?: (id: string, name: string) => Promise<void>;
}

/** "Downloads (n)" in the toolbar: hidden at 0; opens the list of files. */
export function DownloadsButton({ feed, id, enabled, load = fetchDownloadList, save = saveDownload }: DownloadsButtonProps) {
  const [count, setCount] = useState(0);
  const [files, setFiles] = useState<BrowserDownload[]>([]);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const refresh = () => load(id).then((l) => { setFiles(l); setCount(l.length); setError(null); }, (err: Error) => setError(err.message));
  useEffect(() => {
    setCount(0); setFiles([]); setOpen(false); setError(null);
    if (!enabled) return;
    void refresh();
    const off = feed?.on("downloads", (d) => { if (d.id === id) setCount(d.count); });
    return () => off?.();
  }, [feed, id, enabled]);
  if (!enabled || (count === 0 && !error)) return null;
  return (
    <div className="relative">
      <Button size="sm" variant="outline" aria-expanded={open} className="bg-transparent text-white hover:bg-white/10" onClick={() => { const next = !open; setOpen(next); if (next) void refresh(); }}>
        <Download aria-hidden />{SAY().button(count)}
      </Button>
      {open && <DownloadsView id={id} files={files} error={error} onSave={(name) => save(id, name).then(() => setError(null), (err: Error) => setError(err.message))} />}
    </div>
  );
}
