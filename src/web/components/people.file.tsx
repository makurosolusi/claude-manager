import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Download, File as FileIcon, FileArchive, FileAudio, FileText, FileVideo, ImageOff, TriangleAlert, type LucideIcon } from "lucide-react";
import type { FileView } from "../../people/people.types.ts";
import { Lightbox } from "@/components/chat.lightbox.tsx";
import { IconButton } from "@/components/ui/icon.button.tsx";
import { cn } from "@/lib/cn.ts";
import { COULDNT } from "@/lib/error.copy.ts";
import { PEOPLE_SAY } from "@/lib/people.say.ts";
import { shown } from "@/lib/inbox.thread.view.ts";
import { fitInto, pictureType, thumbView, type Size } from "@/lib/people.picture.ts";
import type { ShownMessage } from "@/lib/people.text.ts";
import { canOpen, fileText } from "@/lib/people.words.ts";
import { whyFailed } from "@/lib/workspace.files.ts";

/** Fetches a file's bytes by id. */
export type GetFile = (id: string) => Promise<Blob>;

/** Hands bytes to the browser's own download. Typed as plain bytes, so no browser opens them as a page. */
export function saveAs(bytes: Blob, name: string): void {
  const url = URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name, hidden: true });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000); // the browser reads it after the click returns
}
export const saveFile = async (get: GetFile, file: FileView): Promise<void> => saveAs(await get(file.id), file.name);

const KINDS: readonly [RegExp, LucideIcon][] = [
  [/\.(zip|rar|7z|t?gz|tar|bz2|xz)$/i, FileArchive], [/\.(mp4|mov|mkv|webm|avi)$/i, FileVideo], [/\.(mp3|m4a|wav|ogg|flac|aac)$/i, FileAudio],
  [/\.(pdf|docx?|txt|md|rtf|odt|pages|csv|xlsx?|numbers|pptx?|key)$/i, FileText],
];
const iconOf = (name: string): LucideIcon => KINDS.find(([re]) => re.test(name))?.[1] ?? FileIcon;

/** A file name cut in its middle: the ending, which says what it is, always shows. */
export function FileName({ name, className }: { name: string; className?: string }) {
  const full = shown(name).replace(/\s+/g, " ");
  const tail = /.{0,6}\.[^.\s]{1,10}$/u.exec(full)?.[0] ?? "";
  return (
    <span title={full} className={cn("flex min-w-0", className)}>
      <span className="truncate whitespace-pre">{full.slice(0, full.length - tail.length)}</span><span className="shrink-0 whitespace-pre">{tail}</span>
    </span>
  );
}

function Progress({ part, label }: { part: number; label: string }) {
  const pct = Math.round(Math.min(1, Math.max(0, part)) * 100);
  return <span role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} className="block h-1 overflow-hidden rounded-full bg-foreground/15"><span className="block h-full rounded-full bg-brand motion-safe:transition-[width]" style={{ width: `${pct}%` }} /></span>;
}

/** How far a file is, 0 to 1; null when it does not move. */
function partOf(m: ShownMessage): number | null {
  if (m.local) return m.local.progress;
  return m.file?.state === "moving" && m.file.size > 0 ? m.file.moved / m.file.size : null;
}

export interface FileProps { message: ShownMessage & { file: FileView }; name: string; now: number; get: GetFile }

/** Icon, name, size and what is happening. Nothing opens by itself: the button saves it. */
export function PeopleFile({ message, name, now, get }: FileProps) {
  const { file, mine } = message;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const Icon = iconOf(file.name);
  const part = partOf(message);
  const save = async () => {
    setBusy(true);
    setError(null);
    try { await saveFile(get, file); } catch (e) { setError(COULDNT()(PEOPLE_SAY().downloadIt, whyFailed(e))); } finally { setBusy(false); }
  };
  return (
    <div className="flex w-68 max-w-full flex-col gap-1.5 rounded-md bg-foreground/5 p-2">
      <div className="flex items-center gap-2.5">
        <span aria-hidden className="flex size-10 shrink-0 items-center justify-center rounded-md bg-background text-muted-foreground"><Icon className="size-5" /></span>
        <div className="min-w-0 flex-1">
          <FileName name={file.name} className="text-sm font-medium" />
          <p className="text-xs text-muted-foreground">{fileText(file, mine, name, now)}</p>
        </div>
        {!message.local && canOpen(file, mine) && <IconButton side="top" label={PEOPLE_SAY().downloadName(shown(file.name))} disabled={busy} onClick={() => void save()}><Download aria-hidden className="size-4" /></IconButton>}
      </div>
      {part !== null && <Progress part={part} label={PEOPLE_SAY()[mine ? "sending" : "receiving"](shown(file.name))} />}
      {file.program && !mine && <p className="flex gap-1.5 text-xs text-tone-warning-fg"><TriangleAlert aria-hidden className="mt-px size-3.5 shrink-0" />{PEOPLE_SAY().programWarning(name)}</p>}
      {error && <p role="alert" className="text-xs text-tone-danger-fg">{error}</p>}
    </div>
  );
}

/** Blobs of pictures as addresses, only when their first bytes are really a picture; freed when the row goes. */
export function usePicture(id: string | null, get: GetFile): { src: string | null; error: string | null } {
  const [state, setState] = useState<{ src: string | null; error: string | null }>({ src: null, error: null });
  useEffect(() => {
    if (!id) return;
    let alive = true;
    let url: string | null = null;
    const load = async () => {
      const blob = await get(id);
      const type = pictureType(new Uint8Array(await blob.slice(0, 16).arrayBuffer()));
      if (!alive) return;
      if (!type) return setState({ src: null, error: PEOPLE_SAY().cantShow });
      url = URL.createObjectURL(new Blob([blob], { type }));
      setState({ src: url, error: null });
    };
    load().catch((e: unknown) => { if (alive) setState({ src: null, error: COULDNT()(PEOPLE_SAY().showIt, whyFailed(e)) }); });
    return () => { alive = false; if (url) URL.revokeObjectURL(url); };
  }, [id, get]);
  return state;
}

/** True once the element came near the visible part of its scroller; stays true. */
export function useNear<E extends Element>() {
  const ref = useRef<E>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    if (near || !ref.current) return;
    if (typeof IntersectionObserver !== "function") { setNear(true); return; }
    const io = new IntersectionObserver((e) => { if (e.some((x) => x.isIntersecting)) setNear(true); }, { root: ref.current.closest("[role=log]"), rootMargin: "400px 0px" });
    io.observe(ref.current);
    return () => io.disconnect();
  }, [near]);
  return { ref, near };
}

/** The bubble's picture box, known before the picture is, so nothing jumps while it loads. */
const BOX_EDGE = 300;
const NO_SHAPE: Size = { width: 4, height: 3 };
export function pictureBox(size: Size | null): { width: number; aspectRatio: string } {
  const { width, height } = size && size.width > 0 && size.height > 0 ? size : NO_SHAPE;
  // A phone's whole screen fits; longer or wider pictures are cropped here and whole in the viewer.
  const ratio = Math.min(2.2, Math.max(0.45, width / height));
  return { width: fitInto({ width: 1000 * ratio, height: 1000 }, BOX_EDGE).width, aspectRatio: String(ratio) };
}

/** A picture in a bubble: the preview at once, the picture when near; a click shows it large. */
export function PeoplePicture({ message, name, now, get, over }: FileProps & { /** Lies on the picture's lower edge: the time, when no text is under it. */ over?: ReactNode }) {
  const { file, mine, local } = message;
  const { ref, near } = useNear<HTMLButtonElement>();
  const ready = !local && canOpen(file, mine);
  const { src, error } = usePicture(ready && near ? file.id : null, get);
  const thumb = useMemo(() => thumbView(file.thumb), [file.thumb]);
  const [large, setLarge] = useState(false);
  const part = partOf(message);
  const full = src ?? local?.url ?? null;
  const show = full ?? thumb?.src ?? null;
  const said = ready ? null : local ? null : fileText(file, mine, name, now);
  return (
    <div className="flex max-w-full flex-col gap-1">
      <button ref={ref} type="button" disabled={!full} onClick={() => setLarge(true)} aria-label={PEOPLE_SAY().showLarge(shown(file.name))} style={pictureBox(file.shape ?? thumb?.size ?? null)}
        className={cn("focus-ring relative block max-w-full overflow-hidden rounded-md bg-foreground/10", full && "cursor-zoom-in")}>
        {show ? <img src={show} alt="" draggable={false} className={cn("absolute inset-0 size-full object-cover", !full && "blur-xs")} /> : (error || !ready) && <span className="absolute inset-0 flex items-center justify-center text-muted-foreground"><ImageOff aria-hidden className="size-6" /></span>}
        {over && <><span aria-hidden className="absolute inset-x-0 bottom-0 h-12 bg-linear-to-t from-black/50 to-transparent" />{over}</>}
      </button>
      {part !== null && <Progress part={part} label={PEOPLE_SAY()[mine ? "sending" : "receiving"](shown(file.name))} />}
      {(said || error) && <p className={cn("max-w-72 px-1 text-xs", error ? "text-tone-danger-fg" : "text-muted-foreground")}>{error ?? said}</p>}
      {large && full && <PictureViewer id={file.id} src={full} name={shown(file.name)} size={file.size} onClose={() => setLarge(false)} />}
    </div>
  );
}

/** The large view with zoom and download, in a modal dialog so Esc closes it and not the panel under it. */
function PictureViewer({ id, src, name, size, onClose }: { id: string; src: string; name: string; size: number; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  // Before the viewer's own effect puts the focus on Close; closing gives it back to the picture.
  useLayoutEffect(() => { const d = ref.current; d?.showModal(); return () => d?.close(); }, []);
  return (
    <dialog ref={ref} aria-label={name} data-drive="private" onCancel={(e) => { e.preventDefault(); onClose(); }} className="m-0 h-dvh max-h-none w-screen max-w-none bg-black p-0 open:flex">
      <Lightbox embedded share={false} start={0} onClose={onClose} images={[{ key: id, mime: "", label: name, size, src }]} />
    </dialog>
  );
}
