import { useEffect, useRef, useState } from "react";
import { words } from "../../lang/lang.ts";
import { fmtBytes } from "@/components/chat.images.tsx";
import { fetchServed, type FileInfo } from "@/lib/chat.paths.lookup.ts";

const SAY = words(
  { tooLarge: (size: string) => `Too large to preview (${size}). Open it from its path.`, loading: "Loading preview…", failed: (why: string) => `No preview: ${why}`, of: (file: string) => `Preview of ${file}` },
  { tooLarge: (size) => `Terlalu besar untuk pratinjau (${size}). Buka dari path-nya.`, loading: "Memuat pratinjau…", failed: (why) => `Tidak ada pratinjau: ${why}`, of: (file) => `Pratinjau ${file}` },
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

type Loaded = { kind: "url"; url: string } | { kind: "text"; text: string; cut: boolean } | { kind: "error"; why: string } | null;

/** True once the element has scrolled near the screen (or at once where there is no IntersectionObserver). */
function useNearScreen<T extends Element>(): [React.RefObject<T | null>, boolean] {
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
      else setLoaded({ kind: "url", url: (url = URL.createObjectURL(blob)) });
    }, (err: unknown) => { if (live) setLoaded({ kind: "error", why: (err as Error).message }); });
    return () => { live = false; if (url) URL.revokeObjectURL(url); };
  }, [info, enabled]);
  return loaded;
}

const name = (info: FileInfo) => info.real.split(/[\\/]/).pop() ?? info.real;
const NOTE = "px-3 py-6 text-center text-xs text-muted-foreground";

function Body({ info, loaded }: { info: FileInfo; loaded: Loaded }) {
  if (tooBig(info)) return <p className={NOTE}>{SAY().tooLarge(fmtBytes(info.size))}</p>;
  if (!loaded) return <p className={NOTE} aria-busy="true">{SAY().loading}</p>;
  if (loaded.kind === "error") return <p role="alert" className={NOTE}>{SAY().failed(loaded.why)}</p>;
  if (loaded.kind === "text") {
    return (
      <pre className="max-h-64 overflow-auto px-3 py-2 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words">{loaded.text}{loaded.cut ? "\n…" : ""}</pre>
    );
  }
  const n = name(info);
  switch (info.preview) {
    case "image": return <img src={loaded.url} alt={n} className="max-h-60 max-w-full object-contain" />;
    case "pdf": return <iframe src={loaded.url} title={n} className="h-64 w-full" />;
    case "audio": return <audio controls preload="metadata" src={loaded.url} aria-label={n} className="w-full" />;
    default: return <video controls preload="metadata" src={loaded.url} aria-label={n} className="max-h-72 w-full" />;
  }
}

/** One file's preview: a card that loads when it scrolls near (pdf in a viewer, audio and video with controls, text as its first lines, images). */
export function PathPreview({ info }: { info: FileInfo }) {
  const [ref, near] = useNearScreen<HTMLElement>();
  const loaded = useLoaded(info, near);
  return (
    <figure ref={ref} aria-label={SAY().of(name(info))}className="max-w-full overflow-hidden rounded-md border bg-muted/30 whitespace-normal sm:max-w-xl">
      <figcaption className="flex items-center justify-between gap-2 border-b px-3 py-1 text-xs text-muted-foreground">
        <span className="truncate font-mono" title={info.real}>{name(info)}</span><span className="shrink-0">{fmtBytes(info.size)}</span>
      </figcaption>
      <Body info={info} loaded={loaded} />
    </figure>
  );
}

/** The previews under a message (the caller keeps it to a few). */
export function PathPreviews({ infos }: { infos: readonly FileInfo[] }) {
  if (!infos.length) return null;
  return <div className="mt-2 flex flex-col gap-2">{infos.map((i) => <PathPreview key={i.real} info={i} />)}</div>;
}
