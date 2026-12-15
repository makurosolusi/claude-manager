import { useEffect, useState } from "react";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";
import { getJson } from "@/lib/api.client.ts";
import type { BrowserDownload } from "@/lib/browser.view.ts";
import type { BrowserFeed } from "@/lib/use.browser.feed.ts";

const KB = 1024;

/** The route of the list, or (with a name) of one file. */
export const downloadsPath = (id: string, name?: string): string =>
  `/api/browser/sessions/${encodeURIComponent(id)}/downloads${name === undefined ? "" : `/${encodeURIComponent(name)}`}`;

/** A size in plain units: "12 B", "3.4 KB", "1.2 MB". */
export function sizeText(bytes: number): string {
  if (bytes < KB) return `${bytes} B`;
  if (bytes < KB * KB) return `${(bytes / KB).toFixed(1)} KB`;
  return `${(bytes / KB / KB).toFixed(1)} MB`;
}

export interface DownloadsViewProps {
  id: string;
  files: readonly BrowserDownload[];
}

/** The files the page downloaded: name, size, time, and a link that saves each one. */
export function DownloadsView({ id, files }: DownloadsViewProps) {
  return (
    <ul aria-label="Downloaded files" className="absolute right-0 top-full z-10 mt-1 flex max-h-72 w-80 flex-col gap-1 overflow-auto rounded-lg border border-white/20 bg-neutral-900 p-2 text-xs text-white">
      {files.map((f) => (
        <li key={f.name} className="flex items-center justify-between gap-2">
          <a href={downloadsPath(id, f.name)} download={f.name} className="min-w-0 truncate underline">{f.name}</a>
          <span className="shrink-0 text-white/70">{sizeText(f.size)} · {new Date(f.mtime).toLocaleTimeString()}</span>
        </li>
      ))}
    </ul>
  );
}

export interface DownloadsButtonProps {
  feed: BrowserFeed | null;
  id: string;
  /** Only the owner holding the browser sees the downloads. */
  enabled: boolean;
  /** Tests pass a fake list fetch. */
  load?: (id: string) => Promise<BrowserDownload[]>;
}

const loadList = (id: string) => getJson<BrowserDownload[]>(downloadsPath(id));

/** "Downloads (n)" in the toolbar: hidden at 0; opens the list of files. */
export function DownloadsButton({ feed, id, enabled, load = loadList }: DownloadsButtonProps) {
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
        <Download aria-hidden />Downloads ({count})
      </Button>
      {open && error && <p role="alert" className="absolute right-0 top-full z-10 mt-1 w-64 rounded border border-white/20 bg-neutral-900 p-2 text-xs text-tone-danger-fg">{error}</p>}
      {open && !error && <DownloadsView id={id} files={files} />}
    </div>
  );
}
