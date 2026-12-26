import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { words } from "../../lang/lang.ts";
import { fmtBytes } from "@/components/chat.images.tsx";
import { BlobLightbox } from "@/components/chat.lightbox.tsx";
import { PathCaption } from "@/components/chat.path.tsx";
import { PictureButton } from "@/components/picture.button.tsx";
import { cn } from "@/lib/cn.ts";
import { fetchServed, type FileInfo } from "@/lib/chat.paths.lookup.ts";

const SAY = words(
  { tooLarge: (size: string) => `Too large to preview (${size}). Open it from its path.`, loading: "Loading preview…", failed: (why: string) => `No preview: ${why}`, of: (file: string) => `Preview of ${file}` },
  { tooLarge: (size) => `Terlalu besar untuk preview (${size}). Buka dari path-nya.`, loading: "Memuat preview…", failed: (why) => `Tidak ada preview: ${why}`, of: (file) => `Preview ${file}` },
);

const MB = 1024 * 1024;
/** Largest file each kind loads for a preview; a bigger one says so and leaves it to Open. */
export const PREVIEW_MAX_BYTES = { image: 20 * MB, pdf: 25 * MB, audio: 50 * MB, video: 100 * MB } as const;
/** A text preview reads this many bytes from the start of the file (a Range request) and shows the first lines. */
export const TEXT_PREVIEW_BYTES = 16 * 1024;
export const TEXT_PREVIEW_LINES = 12;

/** The first `max` lines of `text`, and whether more followed (in the text read, or in the file beyond what was read). */
export function firstLines(text: string, max: number, more: boolean): { text: string; cut: boolean } {
  const lines = text.split("\n");
  const cut = more || lines.length > max;
  return { text: lines.slice(0, max).join("\n").replace(/\s+$/, ""), cut };
}

/** True when the file is too big for its kind's preview. */
export const tooBig = (info: FileInfo): boolean => info.preview !== null && info.preview !== "text" && info.preview !== "markdown" && info.size > PREVIEW_MAX_BYTES[info.preview];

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

/** Loads the file once `enabled`: a blob address for media (revoked on unmount), the first lines for text. */
function useLoaded(info: FileInfo, enabled: boolean): Loaded {
  const [loaded, setLoaded] = useState<Loaded>(null);
  useEffect(() => {
    if (!enabled || !info.preview || tooBig(info)) return;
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

function Body({ info, loaded, onOpen }: { info: FileInfo; loaded: Loaded; onOpen?: () => void }) {
  if (tooBig(info)) return <p className={NOTE}>{SAY().tooLarge(fmtBytes(info.size))}</p>;
  const note = info.preview === "image" ? cn(NOTE, PICTURE_H, "flex items-center justify-center") : NOTE;
  if (!loaded) return <p className={note} aria-busy="true">{SAY().loading}</p>;
  if (loaded.kind === "error") return <p role="alert" className={note}>{SAY().failed(loaded.why)}</p>;
  if (loaded.kind === "text") {
    return (
      <pre className="max-h-64 overflow-auto px-3 py-2 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words">{loaded.text}{loaded.cut ? "\n…" : ""}</pre>
    );
  }
  const n = name(info);
  switch (info.preview) {
    case "image": return <Picture url={loaded.url} name={n} onOpen={onOpen} />;
    case "pdf": return <iframe src={loaded.url} title={n} className="h-64 w-full" />;
    case "audio": return <audio controls preload="metadata" src={loaded.url} aria-label={n} className="w-full" />;
    default: return <video controls preload="metadata" src={loaded.url} aria-label={n} className="max-h-72 w-full" />;
  }
}

/** One file's preview: a card that loads when it scrolls near (pdf in a viewer, audio and video with controls, text as its first lines, images). */
export function PathPreview({ info, load = false, onPicture, onOpen, plainName = false }: {
  info: FileInfo;
  /** The name is text only (the card is already inside the path's own popover). */
  plainName?: boolean;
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
  return (
    <figure ref={ref} aria-label={SAY().of(name(info))}className="max-w-full overflow-hidden rounded-md bg-foreground/[0.04] whitespace-normal sm:max-w-xl">
      <figcaption className="flex items-center justify-between gap-2 border-b px-3 py-1 text-xs text-muted-foreground">
        {plainName ? <span className="truncate font-mono" title={info.real}>{name(info)}</span> : <PathCaption info={info} onOpen={onOpen} />}<span className="shrink-0">{fmtBytes(info.size)}</span>
      </figcaption>
      <Body info={info} loaded={loaded} onOpen={onOpen} />
    </figure>
  );
}

/** The previews under a message (the caller keeps it to a few). Its pictures open in one viewer that steps through them. */
export function PathPreviews({ infos }: { infos: readonly FileInfo[] }) {
  const [open, setOpen] = useState<string | null>(null);
  const [blobs, setBlobs] = useState<ReadonlyMap<string, Blob>>(new Map());
  const keep = useCallback((real: string, blob: Blob) => setBlobs((m) => (m.get(real) === blob ? m : new Map(m).set(real, blob))), []);
  // The caller makes a new list on every render; the viewer's pictures change only with the files themselves.
  const files = infos.map((i) => i.real).join("\n");
  const pictures = useMemo(() => infos.flatMap((i) => { const blob = blobs.get(i.real); return blob ? [{ key: i.real, blob, label: name(i), size: i.size }] : []; }), [files, blobs]);
  if (!infos.length) return null;
  const images = infos.filter((i) => i.preview === "image");
  const card = (i: FileInfo) => <PathPreview key={i.real} info={i} load={open !== null && i.preview === "image"} onPicture={keep} onOpen={i.preview === "image" ? () => setOpen(i.real) : undefined} />;
  return (
    <div className="mt-2 flex flex-col gap-2">
      {/* All pictures sit where the first one is; the wrapper is there for one too, so a second never remounts it. */}
      {infos.map((i) => i.preview !== "image" ? card(i) : i === images[0] ? <div key="pictures" className={pictureRoom(images.length)}><div className={pictureRow(images.length)}>{images.map(card)}</div></div> : null)}
      {open !== null && <BlobLightbox pictures={pictures} start={open} onClose={() => setOpen(null)} />}
    </div>
  );
}
