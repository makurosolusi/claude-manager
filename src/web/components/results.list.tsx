// The Results rows: what the manager showed him, each with its title, its kind (a picture: its thumbnail) and when.
import { useEffect, useState } from "react";
import { FileSpreadsheet, FileText, FileType, Film, Globe, Image as ImageIcon, Music, type LucideIcon } from "lucide-react";
import { Lightbox } from "@/components/chat.lightbox.tsx";
import { PathMenu } from "@/components/chat.path.tsx";
import { tooBig } from "@/components/chat.preview.tsx";
import { useExpandedLayer } from "@/components/dock.expand.tsx";
import { Pager, usePager } from "@/components/pager.tsx";
import { SHOW_MORE_PANEL, SHOW_MORE_WIDGET, ShowMore, useShowMore } from "@/components/show.more.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { PathContext } from "@/lib/chat.paths.context.ts";
import { fetchServed, type FileInfo } from "@/lib/chat.paths.lookup.ts";
import { fmtTime } from "@/lib/format.ts";
import type { ShownResult } from "@/lib/results.shown.ts";
import { words } from "../../lang/lang.ts";

const SAY = words({ list: "Shown to you" }, { list: "Yang ditunjukkan ke Anda" });

const ICONS: [RegExp, LucideIcon][] = [
  [/\.(?:png|jpe?g|gif|webp|avif|svg)$/i, ImageIcon], [/\.html?$/i, Globe], [/\.(?:csv|tsv|xlsx?)$/i, FileSpreadsheet],
  [/\.(?:pdf|docx?|pptx?)$/i, FileType], [/\.(?:mp4|webm)$/i, Film], [/\.(?:mp3|wav)$/i, Music],
];
const iconOf = (path: string): LucideIcon => ICONS.find(([re]) => re.test(path))?.[1] ?? FileText;

const ROW = `flex min-h-10 w-full min-w-0 items-center gap-2 rounded-sm text-left text-sm hover:bg-accent max-sm:min-h-11 ${FOCUS}`;

/** A picture's own bytes as an address, through the checked serve route; null until then, or when it cannot be shown. */
function usePicture(info: FileInfo): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (info.preview !== "image" || tooBig(info)) return;
    let live = true;
    let made: string | null = null;
    fetchServed(info.real).then((blob) => { if (live) setUrl((made = URL.createObjectURL(blob))); },
      (err: unknown) => console.warn(`results: could not load a picture: ${(err as Error).message}`));
    return () => { live = false; if (made) URL.revokeObjectURL(made); setUrl(null); };
  }, [info.real, info.size]);
  return url;
}

interface RowProps { r: ShownResult; root: string | undefined; onOpenFile?: (path: string) => void; onView: (r: ShownResult, src: string) => void }

/** A project file opens beside the chat, a picture in the viewer, anything else offers what the chat offers for its path. */
function Row({ r, root, onOpenFile, onView }: RowProps) {
  const layer = useExpandedLayer();
  const src = usePicture(r.info);
  const Icon = iconOf(r.info.real);
  const inPanel = !!onOpenFile && r.info.rel !== null && r.info.project === root;
  const inside = (
    <>
      {src ? <img src={src} alt="" className="size-9 shrink-0 rounded-md bg-muted object-cover" />
        : <span className="flex w-9 shrink-0 justify-center"><Icon aria-hidden className="size-4 text-muted-foreground" /></span>}
      <span className="min-w-0 flex-1">
        <span className="block truncate">{r.title}</span>
        {r.at !== undefined && <span className="block truncate text-xs text-muted-foreground">{fmtTime(new Date(r.at).toISOString())}</span>}
      </span>
    </>
  );
  const open = inPanel ? () => { layer?.close(); onOpenFile(r.info.rel!); } : src ? () => onView(r, src) : null;
  return (
    <li className="min-w-0" title={r.info.real}>
      {open ? <button type="button" onClick={open} className={ROW}>{inside}</button>
        : (
          <Popover label={r.title} trigger={(t) => <button type="button" {...t} className={ROW}>{inside}</button>}>
            <PathContext.Provider value={{ root, onOpenFile }}><PathMenu info={r.info} label={r.title} line={null} /></PathContext.Provider>
          </Popover>
        )}
    </li>
  );
}

export function ShownList({ results, root, onOpenFile }: { results: readonly ShownResult[]; root: string | undefined; onOpenFile?: (path: string) => void }) {
  const layer = useExpandedLayer();
  const grown = useShowMore(results, { initial: SHOW_MORE_PANEL });
  const paged = usePager(results, SHOW_MORE_WIDGET);
  const [viewed, setViewed] = useState<{ r: ShownResult; src: string } | null>(null);
  const viewer = viewed && <Lightbox images={[{ id: viewed.r.info.real, key: viewed.r.info.real, src: viewed.src, noOriginal: true, mime: "image/*", label: viewed.r.title, size: viewed.r.info.size }]} start={0} onClose={() => setViewed(null)} embedded={layer !== null} />;
  // The large view is the one modal layer: the viewer takes the list's place in it.
  if (layer && viewer) return viewer;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <ul aria-label={SAY().list} className="flex min-w-0 flex-col">
        {(layer ? grown.visible : paged.visible).map((r) => <Row key={r.info.real} r={r} root={root} onOpenFile={onOpenFile} onView={(row, src) => setViewed({ r: row, src })} />)}
      </ul>
      {layer ? <ShowMore left={grown.left} onMore={grown.more} /> : <Pager {...paged.pager} label={SAY().list} />}
      {viewer}
    </div>
  );
}
