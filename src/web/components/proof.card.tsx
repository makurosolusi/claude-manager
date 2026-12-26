import { useEffect, useMemo, useState } from "react";
import { Play } from "lucide-react";
import { words } from "../../lang/lang.ts";
import { ImagePlaceholder, loadFailed } from "@/components/chat.images.tsx";
import { BlobLightbox } from "@/components/chat.lightbox.tsx";
import { PICTURE_H, pictureRoom, pictureRow, useNearScreen } from "@/components/chat.preview.tsx";
import { PictureButton } from "@/components/picture.button.tsx";
import { Stamp } from "@/components/stamp.tsx";
import { authedFetch, serveUrl } from "@/lib/chat.paths.lookup.ts";
import { cn } from "@/lib/cn.ts";
import { fmtClock } from "@/lib/mic.record.ts";
import { stampOf } from "@/lib/stamp.ts";
import type { Proof, ProofFile } from "../../proofs/proofs.types.ts";

const SAY = words(
  { proof: "Proof of the work", before: "Before", after: "After", yours: "Your picture", part: "After · part of the screen", video: "Video", play: "Play", noBefore: "No earlier picture", loading: "Loading…", gone: "This file is no longer on this computer.", allGone: "The pictures are no longer on this computer.", pictureGone: "The picture is no longer on this computer.", videoGone: "The video is no longer on this computer.", failed: (why: string) => `Could not load this: ${why}`, retry: "Try again" },
  { proof: "Bukti pekerjaan", before: "Sebelum", after: "Sesudah", yours: "Gambar Anda", part: "Sesudah · bagian layar", video: "Video", play: "Putar", noBefore: "Tidak ada gambar sebelumnya", loading: "Memuat…", gone: "File ini sudah tidak ada di komputer ini.", allGone: "Gambarnya sudah tidak ada di komputer ini.", pictureGone: "Gambarnya sudah tidak ada di komputer ini.", videoGone: "Videonya sudah tidak ada di komputer ini.", failed: (why) => `Belum bisa dimuat: ${why}`, retry: "Coba lagi" },
);

const iso = (at: number) => new Date(at).toISOString();
/** A side's name for the viewer and screen readers: the word and the time, never a file name. */
const named = (label: string, at: number) => `${label} · ${stampOf(iso(at), Date.now())!.when}`;

/** Above a picture or video: what it is, then when it was taken, on its own line so a narrow side never cuts it. */
function Label({ label, at }: { label: string; at: number }) {
  return (
    <p className="flex min-w-0 flex-col text-xs">
      <span title={label} className="truncate font-medium text-foreground">{label}</span>
      <Stamp at={iso(at)} />
    </p>
  );
}

/** Said in place of the boxes once the files are gone. */
const GoneLine = ({ children }: { children: string }) => <p role="status" className="text-xs text-muted-foreground">{children}</p>;

type Loaded = { state: "loading" } | { state: "ready"; url: string; blob: Blob } | { state: "gone" } | { state: "failed"; why: string };

/** The file as a blob address (the serve route needs the page token), revoked on unmount; `retry` asks again. */
function useProofFile(file: string | undefined): [Loaded, () => void] {
  const [loaded, setLoaded] = useState<Loaded>({ state: "loading" });
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (!file) return;
    let live = true;
    let url: string | null = null;
    setLoaded({ state: "loading" });
    (async () => {
      const res = await authedFetch(serveUrl(file));
      if (res.status === 404) return live && setLoaded({ state: "gone" });
      if (!res.ok) throw new Error(`error ${res.status}`);
      const blob = await res.blob();
      if (live) setLoaded({ state: "ready", url: (url = URL.createObjectURL(blob)), blob });
    })().catch((err: unknown) => { if (live) setLoaded({ state: "failed", why: (err as Error).message }); });
    return () => { live = false; if (url) URL.revokeObjectURL(url); };
  }, [file, round]);
  return [loaded, () => setRound((n) => n + 1)];
}

/** A picture this much taller than wide (a phone's screen) gets the phone's frame. */
const TALL_RATIO = 1.2;
/** The widest frame: a flatter strip would be too low to see. */
const WIDEST = 3;

/** One shape, loading or loaded, so nothing below jumps. `tall` is unset on a proof that does not say its size. */
interface Frame { className: string; style?: React.CSSProperties; tall?: boolean }

/** The frame follows the stored size; `--picture-h`, where a compact place sets it, caps the height. */
function frameOf({ width, height }: Pick<Proof, "width" | "height">): Frame {
  if (!width || !height) return { className: cn(PICTURE_H, "w-full rounded-md bg-foreground/[0.04]") };
  const tall = height > width * TALL_RATIO;
  return { tall, className: "max-h-[var(--picture-h,40rem)] w-full rounded-md bg-foreground/[0.04]", style: { aspectRatio: tall ? "9 / 16" : String(Math.min(width / height, WIDEST)) } };
}

const NOTE = "flex items-center justify-center gap-2 px-2 text-center text-xs text-muted-foreground";

function Missing({ loaded, name, retry }: { loaded: Exclude<Loaded, { state: "ready" }>; name: string; retry: () => void }) {
  if (loaded.state === "loading") return <p aria-busy="true" className={cn("size-full", NOTE)}>{SAY().loading}</p>;
  if (loaded.state === "gone") return <ImagePlaceholder label={name} why={SAY().gone} className="size-full" />;
  return (
    <div role="alert" className={cn("size-full", NOTE, "flex-col")}>
      <span>{SAY().failed(loaded.why)}</span>
      <button type="button" onClick={retry} className="h-7 rounded-md border bg-background px-3 text-foreground outline-hidden hover:bg-accent focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:h-11">{SAY().retry}</button>
    </div>
  );
}

/** One side: its label and time, then the whole picture. */
function Side({ label, at, frame, loaded, retry, onOpen }: { label: string; at: number; frame: Frame; loaded: Loaded; retry: () => void; onOpen: () => void }) {
  const [broken, setBroken] = useState(false);
  const name = named(label, at);
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Label label={label} at={at} />
      <div className={frame.className} style={frame.style}>
        {loaded.state !== "ready" ? <Missing loaded={loaded} name={name} retry={retry} />
          : broken ? <ImagePlaceholder label={name} why={loadFailed()} className="size-full" />
          : <PictureButton name={name} onOpen={onOpen} pinned className="size-full"><img src={loaded.url} alt={name} onError={() => setBroken(true)} className="absolute inset-0 size-full object-contain" /></PictureButton>}
      </div>
    </div>
  );
}

function Pictures({ before, after, beforeFrom, part, near, frame }: Pick<Proof, "before" | "after" | "beforeFrom" | "part"> & { near: boolean; frame: Frame }) {
  const wasLabel = beforeFrom === "owner" ? SAY().yours : SAY().before;
  const nowLabel = part ? SAY().part : SAY().after;
  const [was, retryWas] = useProofFile(near ? before?.file : undefined);
  const [now, retryNow] = useProofFile(near ? after.file : undefined);
  const [open, setOpen] = useState<string | null>(null);
  const wasBlob = was.state === "ready" ? was.blob : null;
  const nowBlob = now.state === "ready" ? now.blob : null;
  const pictures = useMemo(() => [
    ...(before && wasBlob ? [{ key: before.file, blob: wasBlob, label: named(wasLabel, before.at) }] : []),
    ...(nowBlob ? [{ key: after.file, blob: nowBlob, label: named(nowLabel, after.at) }] : []),
  ], [before?.file, after.file, wasBlob, nowBlob, wasLabel, nowLabel]);
  if (now.state === "gone" && (!before || was.state === "gone")) return <GoneLine>{before ? SAY().allGone : SAY().pictureGone}</GoneLine>;
  return (
    <>
      {/* Two phone screens fit side by side on a phone; wider pictures need the width there. */}
      <div className={!before ? "contents" : frame.tall === undefined ? pictureRow(2) : cn("grid gap-2", frame.tall ? "grid-cols-2" : "grid-cols-1 sm:grid-cols-2")}>
        {before && <Side label={wasLabel} at={before.at} frame={frame} loaded={was} retry={retryWas} onOpen={() => setOpen(before.file)} />}
        <Side label={nowLabel} at={after.at} frame={frame} loaded={now} retry={retryNow} onOpen={() => setOpen(after.file)} />
      </div>
      {!before && <p className="text-xs text-muted-foreground">{SAY().noBefore}</p>}
      {open !== null && <BlobLightbox pictures={pictures} start={open} onClose={() => setOpen(null)} />}
    </>
  );
}

/** A video is only downloaded once asked for; until then its still (or a quiet surface without one) carries a play button. */
function Video({ after, poster, ms, near, frame }: { after: ProofFile; poster?: string; ms?: number; near: boolean; frame: Frame }) {
  const [asked, setAsked] = useState(false);
  const [still] = useProofFile(near ? poster : undefined);
  const [loaded, retry] = useProofFile(asked ? after.file : undefined);
  const name = named(SAY().video, after.at);
  const stillUrl = still.state === "ready" ? still.url : undefined;
  const [vanished, setVanished] = useState(false);
  // A still that is gone usually means the video is too: one byte of it answers that without a download.
  useEffect(() => {
    if (still.state !== "gone") return;
    let live = true;
    authedFetch(serveUrl(after.file), { headers: { Range: "bytes=0-0" } }).then(
      (res) => { if (live && res.status === 404) setVanished(true); },
      (err: unknown) => console.warn(`proof: could not check ${after.file}: ${(err as Error).message}`),
    );
    return () => { live = false; };
  }, [still.state, after.file]);
  if (vanished || loaded.state === "gone") return <GoneLine>{SAY().videoGone}</GoneLine>;
  return (
    <div className="flex flex-col gap-1">
      <Label label={SAY().video} at={after.at} />
      <div className={frame.className} style={frame.style}>
      {!asked ? (
        <button type="button" aria-label={`${SAY().play} ${name}`} onClick={() => setAsked(true)} className="group relative flex size-full cursor-pointer items-center justify-center overflow-hidden rounded-md outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring">
          {stillUrl && <img src={stillUrl} alt="" className="absolute inset-0 size-full object-contain" />}
          <span aria-hidden className="relative inline-flex size-12 items-center justify-center rounded-full border bg-background text-foreground shadow-lg group-hover:bg-accent"><Play className="ml-0.5 size-5 fill-current" /></span>
          {ms !== undefined && <span className="absolute right-2 bottom-2 rounded-md bg-background px-1.5 text-xs text-foreground tabular-nums">{fmtClock(ms)}</span>}
        </button>
      ) : loaded.state !== "ready" ? <Missing loaded={loaded} name={name} retry={retry} />
        // A gif is a moving picture, which a video element cannot play.
        : after.file.endsWith(".gif") ? <img src={loaded.url} alt={name} className="size-full object-contain" />
        : <video controls autoPlay autoFocus playsInline poster={stillUrl} src={loaded.url} aria-label={name} className="size-full" />}
      </div>
    </div>
  );
}

/** A shared proof as one card: before and after side by side, one above the other on a phone (a tap opens the viewer), a
 * single picture, or a video. Its pictures load when it scrolls near, a video when played. */
export function ProofCard({ proof }: { proof: Proof }) {
  const [ref, near] = useNearScreen<HTMLElement>();
  const frame = frameOf(proof);
  // Phone screens need no more width than it takes to read them.
  const room = frame.tall ? cn("w-full", proof.before ? "max-w-lg" : "max-w-60") : proof.before ? pictureRoom(2) : "w-full sm:max-w-sm";
  return (
    <figure ref={ref} aria-label={SAY().proof} className={cn("flex min-w-0 flex-col gap-2 rounded-xl bg-foreground/[0.04] p-2", room)}>
      {proof.kind === "video" ? <Video after={proof.after} poster={proof.poster} ms={proof.ms} near={near} frame={frame} /> : <Pictures before={proof.before} after={proof.after} beforeFrom={proof.beforeFrom} part={proof.part} near={near} frame={frame} />}
      <figcaption className="text-sm break-words">{proof.caption}</figcaption>
    </figure>
  );
}
