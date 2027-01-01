import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { words } from "../../lang/lang.ts";
import { AudioPlayer } from "@/components/audio.player.tsx";
import { fmtBytes } from "@/components/chat.images.tsx";
import { BlobLightbox } from "@/components/chat.lightbox.tsx";
import { PathMore } from "@/components/chat.path.tsx";
import { PictureButton } from "@/components/picture.button.tsx";
import { Stamp } from "@/components/stamp.tsx";
import { VideoPlayer } from "@/components/video.player.tsx";
import { cn } from "@/lib/cn.ts";
import { fetchServed, type FileInfo } from "@/lib/chat.paths.lookup.ts";
import { fmtInt } from "@/lib/format.ts";
import { machineMade, nameStamp, readableName, type PictureWords } from "@/lib/picture.words.ts";
import { stampOf } from "@/lib/stamp.ts";

const SAY = words(
  {
    tooLarge: (size: string) => `Too large to preview (${size}). Open it from its path.`, loading: "Loading preview…", failed: (why: string) => `No preview: ${why}`, of: (file: string) => `Preview of ${file}`,
    picture: "Picture", recording: "Recording", video: "Video", document: "Document", nth: (kind: string, at: number, all: number) => `${kind} ${at} of ${all}`,
  },
  {
    tooLarge: (size) => `Terlalu besar untuk preview (${size}). Buka dari path-nya.`, loading: "Memuat preview…", failed: (why) => `Tidak ada preview: ${why}`, of: (file) => `Preview ${file}`,
    picture: "Gambar", recording: "Rekaman", video: "Video", document: "Dokumen", nth: (kind, at, all) => `${kind} ${fmtInt(at)} dari ${fmtInt(all)}`,
  },
);

/** What a card says above its file. `full` is the same in one string, for the viewer and screen readers. */
export interface Heading { title: string; explain?: string; at?: string; full: string }

/** The reply's words for a file, else what kind of thing it is (with when it was taken); never a machine-made name. */
export function headingOf(info: FileInfo, said?: PictureWords): Heading {
  const media = info.preview === "image" || info.preview === "video" || info.preview === "audio";
  if (said?.title) return { title: said.title, explain: said.explain, full: said.explain ? `${said.title} — ${said.explain}` : said.title };
  if (!media) {
    const title = machineMade(info.real) ? SAY().document : readableName(info.real);
    return { title, full: title };
  }
  const kind = info.preview === "image" ? SAY().picture : info.preview === "video" ? SAY().video : SAY().recording;
  const title = said?.of ? SAY().nth(kind, ...said.of) : kind;
  const at = nameStamp(info.real);
  return { title, at, full: at ? `${title} · ${stampOf(at, Date.now())!.when}` : title };
}

const MB = 1024 * 1024;
/** Largest file of the kinds loaded whole for a preview; a bigger one says so and leaves it to Open. */
export const PREVIEW_MAX_BYTES = { image: 20 * MB, pdf: 25 * MB } as const;
/** A text preview reads this many bytes from the start of the file (a Range request) and shows the first lines. */
export const TEXT_PREVIEW_BYTES = 16 * 1024;
export const TEXT_PREVIEW_LINES = 12;

/** The first `max` lines of `text`, and whether more followed (in the text read, or in the file beyond what was read). */
export function firstLines(text: string, max: number, more: boolean): { text: string; cut: boolean } {
  const lines = text.split("\n");
  const cut = more || lines.length > max;
  return { text: lines.slice(0, max).join("\n").replace(/\s+$/, ""), cut };
}

/** Video and sound play while they load (lib/media.link.ts), so nothing is fetched for them here and any size will do. */
const streams = (kind: FileInfo["preview"]): kind is "video" | "audio" => kind === "video" || kind === "audio";

/** True when the file is too big for its kind's preview. */
export const tooBig = (info: FileInfo): boolean => info.preview !== null && info.preview !== "text" && info.preview !== "markdown" && !streams(info.preview) && info.size > PREVIEW_MAX_BYTES[info.preview];

/** A picture this much taller than wide (a screenshot of a phone or a whole page) shows its top, cut off. */
const TALL_RATIO = 1.3;

type Loaded = { kind: "url"; url: string; blob: Blob } | { kind: "text"; text: string; cut: boolean } | { kind: "error"; why: string } | null;

/** True once the element has scrolled near the screen (or at once where there is no IntersectionObserver). */
export function useNearScreen<T extends Element>(): [React.RefObject<T | null>, boolean] {
  const ref = useRef<T>(null);
  const [near, setNear] = useState(typeof IntersectionObserver === "undefined");
  useEffect(() => {
    const el = ref.current;
    if (near || !el) return;
    const io = new IntersectionObserver((rows) => { if (rows.some((r) => r.isIntersecting)) { setNear(true); io.disconnect(); } }, { rootMargin: "200px" });
    io.observe(el);
    return () => io.disconnect();
  }, [near]);
  return [ref, near];
}

/** Loads the file once `enabled`: a blob address for a picture or pdf (revoked on unmount), the first lines for text. */
function useLoaded(info: FileInfo, enabled: boolean): Loaded {
  const [loaded, setLoaded] = useState<Loaded>(null);
  useEffect(() => {
    if (!enabled || !info.preview || streams(info.preview) || tooBig(info)) return;
    let live = true;
    let url: string | null = null;
    const text = info.preview === "text" || info.preview === "markdown";
    fetchServed(info.real, text ? TEXT_PREVIEW_BYTES : undefined).then(async (blob) => {
      if (!live) return;
      if (text) setLoaded({ kind: "text", ...firstLines(await blob.text(), TEXT_PREVIEW_LINES, info.size > TEXT_PREVIEW_BYTES) });
      else setLoaded({ kind: "url", url: (url = URL.createObjectURL(blob)), blob });
    }, (err: unknown) => { if (live) setLoaded({ kind: "error", why: (err as Error).message }); });
    return () => { live = false; if (url) URL.revokeObjectURL(url); };
  }, [info, enabled]);
  return loaded;
}

const name = (info: FileInfo) => info.real.split(/[\\/]/).pop() ?? info.real;
const NOTE = "px-3 py-6 text-center text-xs text-muted-foreground";

/** One height for a picture's box, loading or loaded, so nothing below it jumps; a shared row sets it lower. */
export const PICTURE_H ="h-[var(--picture-h,16rem)]";

/** Several pictures: one above the other on a phone, else one row to compare at a glance: two columns, three where the
 * row has room. The row's room decides (a narrow panel on a wide window), so its width is set, not taken from its
 * content. One picture stays as it is. */
export const pictureRoom = (count: number) => (count < 2 ? "contents" : "@container w-xl max-w-full");
export const pictureRow =(count: number) => count < 2 ? "contents"
  : cn("grid grid-cols-1 gap-2 [--picture-h:13rem] sm:grid-cols-2 sm:[--picture-h:7.5rem] sm:@md:[--picture-h:11rem]", count > 2 && "sm:@md:grid-cols-3");

/** The picture in its box: whole and never stretched, except a tall one, which shows its top across the card. */
function Picture({ url, name, onOpen }: { url: string; name: string; onOpen?: () => void }) {
  const [tallWidth, setTallWidth] = useState<number | null>(null);
  const img = (
    <img src={url} alt={name} style={tallWidth === null ? undefined : { width: tallWidth }}
      onLoad={(e) => { const i = e.currentTarget; setTallWidth(i.naturalHeight > i.naturalWidth * TALL_RATIO && i.naturalHeight > i.parentElement!.clientHeight ? i.naturalWidth : null); }}
      className={tallWidth === null ? "max-h-full max-w-full object-contain" : "h-full max-w-full object-cover object-top"} />
  );
  return onOpen ? <PictureButton name={name} onOpen={onOpen} className={cn(PICTURE_H, "w-full")}>{img}</PictureButton> : <div className={cn(PICTURE_H, "flex items-center justify-center")}>{img}</div>;
}

function Body({ info, loaded, label, title, onOpen }: { info: FileInfo; loaded: Loaded; label: string; title: string; onOpen?: () => void }) {
  if (tooBig(info)) return <p className={NOTE}>{SAY().tooLarge(fmtBytes(info.size))}</p>;
  // No still is known here: a wide frame of its own, so nothing jumps when the first picture comes.
  if (info.preview === "video") return <div className="p-2"><VideoPlayer file={info.real} name={label} className="aspect-video max-h-72 w-full rounded-md bg-foreground/[0.04]" /></div>;
  if (info.preview === "audio") return <div className="p-2"><AudioPlayer tracks={[{ file: info.real }]} name={label} saveAs={machineMade(info.real) ? title : readableName(info.real)} /></div>;
  const note = info.preview === "image" ? cn(NOTE, PICTURE_H, "flex items-center justify-center") : NOTE;
  if (!loaded) return <p className={note} aria-busy="true">{SAY().loading}</p>;
  if (loaded.kind === "error") return <p role="alert" className={note}>{SAY().failed(loaded.why)}</p>;
  if (loaded.kind === "text") {
    return (
      <pre className="max-h-64 overflow-auto px-3 py-2 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words">{loaded.text}{loaded.cut ? "\n…" : ""}</pre>
    );
  }
  return info.preview === "image" ? <Picture url={loaded.url} name={label} onOpen={onOpen} /> : <iframe src={loaded.url} title={label} className="h-64 w-full" />;
}

/** One file's preview: a card that loads when it scrolls near (pdf in a viewer, audio and video with their players, text as its first lines, images). */
export function PathPreview({ info, said, load = false, onPicture, onOpen, menu = true }: {
  info: FileInfo;
  /** The reply's words for this file. */
  said?: PictureWords;
  /** Off where the card is already inside the path's own popover, which holds the menu. */
  menu?: boolean;
  /** Load now, near the screen or not (the viewer wants it). */
  load?: boolean;
  /** A picture's bytes, once loaded. */
  onPicture?: (real: string, blob: Blob) => void;
  /** Set to make a picture open in the viewer. */
  onOpen?: () => void;
}) {
  const [ref, near] = useNearScreen<HTMLElement>();
  const loaded = useLoaded(info, near || load);
  useEffect(() => { if (info.preview === "image" && loaded?.kind === "url") onPicture?.(info.real, loaded.blob); }, [loaded]);
  const head = headingOf(info, said);
  return (
    <figure ref={ref} data-preview={menu ? info.real : undefined} aria-label={SAY().of(head.full)} className="max-w-full overflow-hidden rounded-md bg-foreground/[0.04] whitespace-normal sm:max-w-xl">
      {/* One line of title and two of explanation at most; a row of pictures gives every head that height (--head-h). */}
      <figcaption className="flex min-h-[var(--head-h,0px)] items-start justify-between gap-2 border-b px-3 py-1 text-xs">
        <div className="min-w-0 flex-1 break-words">
          <p className="truncate leading-4 font-medium text-foreground" title={head.title}>{head.title}</p>
          {head.explain ? <p className="line-clamp-2 leading-4 text-muted-foreground" title={head.explain}>{head.explain}</p> : head.at && <p className="leading-4"><Stamp at={head.at} /></p>}
        </div>
        {menu && <PathMore info={info} />}
      </figcaption>
      <Body key={info.real} info={info} loaded={loaded} label={head.full} title={head.title} onOpen={onOpen} />
    </figure>
  );
}

/** The previews under a message (the caller keeps it to a few). Its pictures open in one viewer that steps through them. */
export function PathPreviews({ infos, words: said }: { infos: readonly FileInfo[]; words?: ReadonlyMap<string, PictureWords> }) {
  const [open, setOpen] = useState<string | null>(null);
  const [blobs, setBlobs] = useState<ReadonlyMap<string, Blob>>(new Map());
  const keep = useCallback((real: string, blob: Blob) => setBlobs((m) => (m.get(real) === blob ? m : new Map(m).set(real, blob))), []);
  // The caller makes a new list on every render; the viewer's pictures change only with the files themselves.
  const files = infos.map((i) => i.real).join("\n");
  const labels = infos.map((i) => headingOf(i, said?.get(i.real)).full);
  const pictures = useMemo(() => infos.flatMap((i, n) => { const blob = blobs.get(i.real); return blob ? [{ key: i.real, blob, label: labels[n]!, file: name(i), size: i.size }] : []; }), [files, blobs, labels.join("\n")]);
  if (!infos.length) return null;
  const images = infos.filter((i) => i.preview === "image");
  // One head height for the whole row: room for an explanation only when a picture has one, else for the time when one shows it.
  const rowHeads = images.length > 1 ? images.map((i) => headingOf(i, said?.get(i.real))) : [];
  const headRoom = rowHeads.some((h) => h.explain) ? "[--head-h:3.5625rem]" : rowHeads.some((h) => h.at) && "[--head-h:2.5625rem]";
  const card = (i: FileInfo) => <PathPreview key={i.real} info={i} said={said?.get(i.real)} load={open !== null && i.preview === "image"} onPicture={keep} onOpen={i.preview === "image" ? () => setOpen(i.real) : undefined} />;
  return (
    <div className="mt-2 flex flex-col gap-2">
      {/* All pictures sit where the first one is; the wrapper is there for one too, so a second never remounts it. */}
      {infos.map((i) => i.preview !== "image" ? card(i) : i === images[0] ? <div key="pictures" className={pictureRoom(images.length)}><div className={cn(pictureRow(images.length), headRoom)}>{images.map(card)}</div></div> : null)}
      {open !== null && <BlobLightbox pictures={pictures} start={open} onClose={() => setOpen(null)} />}
    </div>
  );
}
